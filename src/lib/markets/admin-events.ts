import "server-only";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { logger } from "@/lib/logger";
import type { Importance } from "@/lib/markets/economic-events";

/**
 * Staff reads for the economic calendar.
 *
 * Uses the RLS-bound session client, not the service-role one: the
 * "economic_events: manage with market_data.manage" policy from
 * migration 0003 is what decides whether these writes are allowed, so
 * a role without the permission is refused by the database rather than
 * by a check in this file.
 *
 * Unlike getUpcomingEvents(), this returns PAST events too. The public
 * page only wants what is still ahead; this screen is where someone
 * fills in the actual figure after a release has landed, which is
 * impossible if yesterday's rows disappear.
 *
 * `null` means the backend could not be reached — distinct from an
 * empty list, which means the calendar is simply empty. The screens
 * say different things for each, because "not connected" and "nothing
 * scheduled" call for different actions.
 */

export interface AdminEvent {
  id: string;
  country: string;
  title: string;
  importance: Importance;
  eventTime: string;
  actual: string | null;
  forecast: string | null;
  previous: string | null;
  /**
   * Whether the event has already happened, decided here rather than
   * in a component. Reading the clock during render is impure — the
   * value could change between two renders of the same data — so the
   * comparison belongs next to the query that fetched the row.
   */
  isPast: boolean;
}

const SELECT =
  "id, country, title, importance, event_time, actual, forecast, previous";

interface Row {
  id: string;
  country: string;
  title: string;
  importance: string;
  event_time: string;
  actual: string | null;
  forecast: string | null;
  previous: string | null;
}

function isImportance(value: string): value is Importance {
  return value === "low" || value === "medium" || value === "high";
}

function toAdminEvent(row: Row, now: number): AdminEvent {
  return {
    id: row.id,
    country: row.country,
    title: row.title,
    // The column has a check constraint, so anything else means the
    // row predates it; grade it down rather than crash the screen.
    importance: isImportance(row.importance) ? row.importance : "low",
    eventTime: row.event_time,
    actual: row.actual,
    forecast: row.forecast,
    previous: row.previous,
    isPast: new Date(row.event_time).getTime() < now,
  };
}

/**
 * Soonest first among what is still ahead, then the recent past.
 * Postgres cannot express that ordering in one clause without a
 * computed column, and two small queries are cheaper to read than a
 * view — the calendar is tens of rows, not thousands.
 */
export async function listEvents(): Promise<AdminEvent[] | null> {
  try {
    const supabase = await createSupabaseServerClient();
    const now = Date.now();
    const nowIso = new Date(now).toISOString();

    const [upcoming, past] = await Promise.all([
      supabase
        .from("economic_events")
        .select(SELECT)
        .gte("event_time", nowIso)
        .order("event_time", { ascending: true })
        .limit(200),
      supabase
        .from("economic_events")
        .select(SELECT)
        .lt("event_time", nowIso)
        .order("event_time", { ascending: false })
        .limit(50),
    ]);

    if (upcoming.error || past.error) {
      logger.warn("economic_events.admin_list_failed", {
        dbError: (upcoming.error ?? past.error)?.message,
      });
      return null;
    }

    return [
      ...(upcoming.data as Row[]).map((row) => toAdminEvent(row, now)),
      ...(past.data as Row[]).map((row) => toAdminEvent(row, now)),
    ];
  } catch (err) {
    logger.warn("economic_events.admin_list_failed", {
      reason: err instanceof Error ? err.message : "unknown",
    });
    return null;
  }
}

export async function getEvent(id: string): Promise<AdminEvent | null> {
  try {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase
      .from("economic_events")
      .select(SELECT)
      .eq("id", id)
      .maybeSingle();

    if (error || !data) {
      if (error) {
        logger.warn("economic_events.admin_read_failed", {
          dbError: error.message,
        });
      }
      return null;
    }
    return toAdminEvent(data as Row, Date.now());
  } catch (err) {
    logger.warn("economic_events.admin_read_failed", {
      reason: err instanceof Error ? err.message : "unknown",
    });
    return null;
  }
}
