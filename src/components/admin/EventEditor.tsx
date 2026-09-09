"use client";

import { useActionState } from "react";
import {
  saveEconomicEvent,
  type EventSaveResult,
} from "@/lib/markets/event-actions";
import type { AdminEvent } from "@/lib/markets/admin-events";
import type { Locale } from "@/i18n/config";

/**
 * One dated calendar entry.
 *
 * Times are entered and displayed in UTC throughout. The calendar
 * covers nine countries, so the editor's own timezone is the wrong
 * frame of reference, and the public page already labels every time
 * UTC — a form that silently used local time would put a row on the
 * site an hour or five out from what was typed.
 */

const FIELD =
  "mt-1 w-full rounded-md border border-border bg-canvas px-3 py-2 text-sm";
const LABEL = "block text-xs font-medium text-ink-muted";

const IMPORTANCE: { value: string; label: string }[] = [
  { value: "high", label: "High — moves prices the moment it lands" },
  { value: "medium", label: "Medium — moves markets when it surprises" },
  { value: "low", label: "Low — background data" },
];

/**
 * ISO instant → the `YYYY-MM-DDTHH:mm` shape datetime-local wants,
 * read in UTC. Slicing the ISO string does exactly that, where
 * toISOString() on a local-time-constructed Date would not.
 */
function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toISOString().slice(0, 16);
}

export function EventEditor({
  locale,
  event,
  isPast,
  countries,
}: {
  locale: Locale;
  event: AdminEvent | null;
  /**
   * Passed in rather than imported: the canonical list lives in
   * economic-events.ts, which is `server-only`, and pulling it into a
   * client component would drag a Supabase client into the browser
   * bundle. The action re-validates the code against the same list.
   */
  countries: readonly { code: string; nameEn: string }[];
  /**
   * Whether the event has already happened, decided on the server.
   * Reading the clock during render is impure — it would make the hint
   * text flip on an unrelated re-render — and the server action is the
   * real gate on an early `actual` figure regardless.
   */
  isPast: boolean;
}) {
  const [state, formAction, isPending] = useActionState<
    EventSaveResult | null,
    FormData
  >(saveEconomicEvent, null);

  return (
    <form action={formAction} className="mt-6 space-y-5">
      <input type="hidden" name="locale" value={locale} />
      {event ? (
        <input type="hidden" name="eventId" value={event.id} />
      ) : null}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label className={LABEL} htmlFor="title">
            Event
          </label>
          <input
            id="title"
            name="title"
            type="text"
            required
            maxLength={300}
            defaultValue={event?.title ?? ""}
            placeholder="SBP Monetary Policy Committee decision"
            className={FIELD}
          />
        </div>

        <div>
          <label className={LABEL} htmlFor="country">
            Country
          </label>
          <select
            id="country"
            name="country"
            defaultValue={event?.country ?? "PK"}
            className={FIELD}
          >
            {countries.map((c) => (
              <option key={c.code} value={c.code}>
                {c.nameEn}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className={LABEL} htmlFor="eventTime">
            Date and time (UTC)
          </label>
          <input
            id="eventTime"
            name="eventTime"
            type="datetime-local"
            required
            defaultValue={toLocalInput(event?.eventTime ?? null)}
            className={`${FIELD} font-latin`}
          />
          <p className="mt-1 text-xs text-ink-muted">
            Entered and shown in UTC, not your local time — the calendar
            spans nine countries and the public page labels every time
            UTC.
          </p>
        </div>

        <div>
          <label className={LABEL} htmlFor="importance">
            Importance
          </label>
          <select
            id="importance"
            name="importance"
            defaultValue={event?.importance ?? "high"}
            className={FIELD}
          >
            {IMPORTANCE.map((i) => (
              <option key={i.value} value={i.value}>
                {i.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <fieldset className="rounded-lg border border-border bg-surface p-4">
        <legend className="px-1 text-sm font-semibold">Figures</legend>
        <p className="text-xs text-ink-muted">
          All optional. Leave a box empty rather than guessing — a blank
          field reads as &ldquo;not published yet&rdquo;, an invented one
          reads as fact.
        </p>

        <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <label className={LABEL} htmlFor="previous">
              Previous
            </label>
            <input
              id="previous"
              name="previous"
              type="text"
              maxLength={100}
              defaultValue={event?.previous ?? ""}
              placeholder="11.0%"
              className={`${FIELD} font-latin`}
            />
          </div>
          <div>
            <label className={LABEL} htmlFor="forecast">
              Forecast
            </label>
            <input
              id="forecast"
              name="forecast"
              type="text"
              maxLength={100}
              defaultValue={event?.forecast ?? ""}
              placeholder="10.5%"
              className={`${FIELD} font-latin`}
            />
          </div>
          <div>
            <label className={LABEL} htmlFor="actual">
              Actual
            </label>
            <input
              id="actual"
              name="actual"
              type="text"
              maxLength={100}
              defaultValue={event?.actual ?? ""}
              placeholder={isPast ? "10.7%" : "after the release"}
              className={`${FIELD} font-latin`}
            />
            <p className="mt-1 text-xs text-ink-muted">
              {isPast
                ? "This event has passed — fill this in once the number is out."
                : "Refused until the event has happened."}
            </p>
          </div>
        </div>
      </fieldset>

      <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
        <button
          type="submit"
          disabled={isPending}
          className="rounded-md bg-brand px-4 py-2 text-sm font-semibold text-brand-contrast hover:bg-brand-strong disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isPending ? "Saving…" : event ? "Save changes" : "Add to calendar"}
        </button>

        {state ? (
          <span
            role="status"
            className={`text-sm ${state.ok ? "text-up" : "text-down"}`}
          >
            {state.message}
          </span>
        ) : null}
      </div>
    </form>
  );
}
