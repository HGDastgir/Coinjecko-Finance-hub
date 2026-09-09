import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { defaultLocale, isLocale, type Locale } from "@/i18n/config";
import { getCurrentUser } from "@/lib/auth/session";
import { hasPermission } from "@/lib/auth/permissions";
import { listEvents } from "@/lib/markets/admin-events";
import { CALENDAR_COUNTRIES } from "@/lib/markets/economic-events";
import { EventRowActions } from "@/components/admin/EventRowActions";
import { buildPageMetadata } from "@/lib/seo/metadata";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const safeLocale: Locale = isLocale(locale) ? locale : defaultLocale;
  return buildPageMetadata({
    locale: safeLocale,
    path: "/admin/economy",
    title: "Economic calendar — CoinJecko Finance Hub",
    description: "Calendar administration.",
    noIndex: true,
  });
}

const COUNTRY_NAMES = new Map(
  CALENDAR_COUNTRIES.map((c) => [c.code, c.nameEn]),
);

function formatWhen(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return `${new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
    hour12: false,
  }).format(parsed)} UTC`;
}

export default async function AdminEconomyPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const safeLocale: Locale = isLocale(locale) ? locale : defaultLocale;

  const user = await getCurrentUser();
  if (!user || !user.isActive) redirect(`/${safeLocale}/admin`);

  const allowed = hasPermission(user.role, "market_data.manage");
  const events = allowed ? await listEvents() : null;

  return (
    <div className="mx-auto max-w-4xl px-4 py-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Economic calendar</h1>
        {allowed ? (
          <Link
            href={`/${safeLocale}/admin/economy/new`}
            className="rounded-md bg-brand px-3 py-2 text-sm font-semibold text-brand-contrast hover:bg-brand-strong"
          >
            Add event
          </Link>
        ) : null}
      </div>

      <p className="mt-2 text-sm text-ink-muted">
        Dated releases and decisions shown on the public Economy page.
        There is no licensed calendar feed connected, so this list is the
        calendar — what you add here is what readers see, in both
        languages.
      </p>

      {!allowed ? (
        <p className="mt-6 rounded-lg border border-dashed border-border bg-surface p-4 text-sm text-ink-muted">
          Managing the calendar needs the
          <span className="font-latin"> market_data.manage </span>
          permission, which your role does not hold.
        </p>
      ) : events === null ? (
        <p className="mt-6 rounded-lg border border-dashed border-border bg-surface p-4 text-sm text-ink-muted">
          The market-data backend is not reachable, so no events can be
          listed. Check Supabase, and that
          <span className="font-latin"> supabase/migrations/0003 </span>
          has been applied.
        </p>
      ) : events.length === 0 ? (
        <p className="mt-6 rounded-lg border border-dashed border-border bg-surface p-4 text-sm text-ink-muted">
          Nothing on the calendar yet. Add the next SBP decision, CPI
          release or FOMC meeting and it appears on the Economy page
          within minutes.
        </p>
      ) : (
        <ul className="mt-6 space-y-3">
          {events.map((event) => {
            return (
              <li
                key={event.id}
                className={`rounded-lg border bg-surface p-4 ${
                  event.isPast ? "border-border opacity-80" : "border-brand/40"
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="font-medium">{event.title}</h2>
                    <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-ink-muted">
                      <span>
                        {COUNTRY_NAMES.get(event.country) ?? event.country}
                      </span>
                      <span className="font-latin">
                        {formatWhen(event.eventTime)}
                      </span>
                    </p>
                    {/* Only the figures that exist. A row of dashes
                        would imply we hold numbers we do not. */}
                    {event.previous || event.forecast || event.actual ? (
                      <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 font-latin text-xs text-ink-muted">
                        {event.previous ? (
                          <span>prev {event.previous}</span>
                        ) : null}
                        {event.forecast ? (
                          <span>fcst {event.forecast}</span>
                        ) : null}
                        {event.actual ? (
                          <span className="text-ink">
                            actual {event.actual}
                          </span>
                        ) : null}
                      </p>
                    ) : null}
                    {event.isPast && !event.actual ? (
                      <p className="mt-1 text-xs text-accent">
                        This has happened and carries no actual figure yet.
                      </p>
                    ) : null}
                  </div>

                  <div className="flex flex-col items-end gap-2">
                    <span
                      className={`rounded-full border border-border px-2 py-0.5 text-xs font-semibold ${
                        event.importance === "high"
                          ? "text-down"
                          : event.importance === "medium"
                            ? "text-accent"
                            : "text-ink-muted"
                      }`}
                    >
                      {event.importance}
                    </span>
                    <Link
                      href={`/${safeLocale}/admin/economy/${event.id}`}
                      className="rounded-md border border-border px-2.5 py-1 text-xs font-medium hover:bg-surface-raised"
                    >
                      Edit
                    </Link>
                    <EventRowActions
                      locale={safeLocale}
                      eventId={event.id}
                      title={event.title}
                    />
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
