"use client";

import { deleteEconomicEvent } from "@/lib/markets/event-actions";
import type { Locale } from "@/i18n/config";

/**
 * Delete, behind a confirm.
 *
 * A form rather than a link, because it changes state: a GET link
 * would let any page on the internet delete a calendar entry with an
 * <img src>, and browsers would happily prefetch it.
 */
export function EventRowActions({
  locale,
  eventId,
  title,
}: {
  locale: Locale;
  eventId: string;
  title: string;
}) {
  return (
    <form
      action={deleteEconomicEvent}
      onSubmit={(e) => {
        if (!confirm(`Delete "${title}" from the calendar?`)) {
          e.preventDefault();
        }
      }}
    >
      <input type="hidden" name="locale" value={locale} />
      <input type="hidden" name="eventId" value={eventId} />
      <button
        type="submit"
        className="rounded-md border border-border px-2.5 py-1 text-xs font-medium text-ink-muted hover:border-down hover:text-down"
      >
        Delete
      </button>
    </form>
  );
}
