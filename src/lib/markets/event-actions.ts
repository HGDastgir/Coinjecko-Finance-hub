"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { requireUser, AuthorizationError } from "@/lib/auth/session";
import { hasPermission } from "@/lib/auth/permissions";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { writeAuditEvent } from "@/lib/audit";
import { CALENDAR_COUNTRIES } from "@/lib/markets/economic-events";
import { defaultLocale, isLocale, locales, type Locale } from "@/i18n/config";
import { logger } from "@/lib/logger";

/**
 * Create/update/delete for the economic calendar.
 *
 * A Server Action is a public POST endpoint, so every field is
 * re-validated here and the permission is re-read from the session.
 * The RLS policy on economic_events is the actual enforcement
 * boundary; these checks exist to fail early with a message a person
 * can act on.
 *
 * The honest-data rule applies with particular force on this screen.
 * Every field here is a claim about a scheduled event, and a wrong
 * date is worse than no date — so `actual` is accepted only for an
 * event that has already happened, and the form says why when it
 * refuses. Nothing is ever auto-filled or estimated.
 */

export interface EventSaveResult {
  ok: boolean;
  message: string;
}

const IMPORTANCE = ["low", "medium", "high"] as const;
const COUNTRY_CODES = new Set(CALENDAR_COUNTRIES.map((c) => c.code));

function readString(form: FormData, key: string, max: number): string {
  const value = form.get(key);
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function localeFrom(form: FormData): Locale {
  const value = form.get("locale");
  return typeof value === "string" && isLocale(value) ? value : defaultLocale;
}

/** Every surface that renders the calendar, in both languages. */
function revalidateCalendar(uiLocale: Locale): void {
  revalidatePath(`/${uiLocale}/admin/economy`);
  for (const l of locales) revalidatePath(`/${l}/economy`);
}

export async function saveEconomicEvent(
  _prev: EventSaveResult | null,
  formData: FormData,
): Promise<EventSaveResult> {
  const uiLocale = localeFrom(formData);
  const idInput = formData.get("eventId");
  const eventId = typeof idInput === "string" && idInput ? idInput : null;

  let user;
  try {
    user = await requireUser();
  } catch (err) {
    if (err instanceof AuthorizationError) {
      return { ok: false, message: "Sign-in required." };
    }
    throw err;
  }

  if (!hasPermission(user.role, "market_data.manage")) {
    return { ok: false, message: "Your role cannot manage the calendar." };
  }

  const country = readString(formData, "country", 8);
  const title = readString(formData, "title", 300);
  const importanceInput = readString(formData, "importance", 10);
  const eventTimeInput = readString(formData, "eventTime", 40);
  const actual = readString(formData, "actual", 100);
  const forecast = readString(formData, "forecast", 100);
  const previous = readString(formData, "previous", 100);

  if (!title) return { ok: false, message: "The event needs a title." };
  if (!COUNTRY_CODES.has(country)) {
    return { ok: false, message: "Choose a country from the list." };
  }
  if (!(IMPORTANCE as readonly string[]).includes(importanceInput)) {
    return { ok: false, message: "Choose an importance level." };
  }
  if (!eventTimeInput) {
    return { ok: false, message: "The event needs a date and time." };
  }

  /**
   * The form sends `datetime-local`, which has no zone. Reading it as
   * UTC is a decision, not an oversight: the calendar spans nine
   * countries, so an editor's own timezone is the wrong frame and the
   * public page already prints every time as UTC. The form label says
   * UTC so the two agree.
   */
  const eventTime = new Date(`${eventTimeInput}:00Z`);
  if (Number.isNaN(eventTime.getTime())) {
    return { ok: false, message: "That date and time could not be read." };
  }

  // An "actual" figure for something that has not happened is either a
  // forecast in the wrong box or an invented number. Refuse both.
  if (actual && eventTime.getTime() > Date.now()) {
    return {
      ok: false,
      message:
        "An actual figure cannot be recorded before the event happens — put the expected number in Forecast instead.",
    };
  }

  const supabase = await createSupabaseServerClient();
  const row = {
    country,
    title,
    importance: importanceInput,
    event_time: eventTime.toISOString(),
    actual: actual || null,
    forecast: forecast || null,
    previous: previous || null,
  };

  let targetId = eventId;

  if (eventId) {
    const { error } = await supabase
      .from("economic_events")
      .update(row)
      .eq("id", eventId);
    if (error) {
      logger.error("economic_events.update_failed", {
        eventId,
        dbError: error.message,
      });
      return { ok: false, message: "The database refused the change." };
    }
  } else {
    const { data, error } = await supabase
      .from("economic_events")
      .insert(row)
      .select("id")
      .single();
    if (error || !data) {
      logger.error("economic_events.create_failed", {
        dbError: error?.message,
      });
      return { ok: false, message: "The database refused the new event." };
    }
    targetId = (data as { id: string }).id;
  }

  const requestHeaders = await headers();
  await writeAuditEvent({
    actorId: user.id,
    action: eventId ? "content.updated" : "content.created",
    entity: "economic_events",
    entityId: targetId ?? undefined,
    metadata: { country, title, eventTime: row.event_time },
    ip: requestHeaders.get("x-forwarded-for") ?? undefined,
    userAgent: requestHeaders.get("user-agent") ?? undefined,
  });

  revalidateCalendar(uiLocale);

  // A new event lands back on an empty form so a run of them can be
  // entered without a round trip through the list, matching how
  // publishing an article behaves. The id, not a constant flag: the
  // page keys the form on this to force a remount, and a value that
  // repeated would stop clearing the form from the second save on.
  if (!eventId) redirect(`/${uiLocale}/admin/economy/new?saved=${targetId}`);

  return { ok: true, message: "Saved. Live on the calendar within minutes." };
}

export async function deleteEconomicEvent(
  formData: FormData,
): Promise<void> {
  const uiLocale = localeFrom(formData);
  const idInput = formData.get("eventId");
  const eventId = typeof idInput === "string" && idInput ? idInput : null;
  if (!eventId) return;

  let user;
  try {
    user = await requireUser();
  } catch {
    return;
  }
  if (!hasPermission(user.role, "market_data.manage")) return;

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase
    .from("economic_events")
    .delete()
    .eq("id", eventId);

  if (error) {
    logger.error("economic_events.delete_failed", {
      eventId,
      dbError: error.message,
    });
    return;
  }

  const requestHeaders = await headers();
  await writeAuditEvent({
    actorId: user.id,
    action: "content.deleted",
    entity: "economic_events",
    entityId: eventId,
    ip: requestHeaders.get("x-forwarded-for") ?? undefined,
    userAgent: requestHeaders.get("user-agent") ?? undefined,
  });

  revalidateCalendar(uiLocale);
}
