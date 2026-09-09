import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { defaultLocale, isLocale, type Locale } from "@/i18n/config";
import { getCurrentUser } from "@/lib/auth/session";
import { hasPermission } from "@/lib/auth/permissions";
import { getEvent } from "@/lib/markets/admin-events";
import { EventEditor } from "@/components/admin/EventEditor";
import { CALENDAR_COUNTRIES } from "@/lib/markets/economic-events";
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
    title: "Edit calendar event — CoinJecko Finance Hub",
    description: "Calendar administration.",
    noIndex: true,
  });
}

export default async function EditEventPage({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  const { locale, id } = await params;
  const safeLocale: Locale = isLocale(locale) ? locale : defaultLocale;

  const user = await getCurrentUser();
  if (!user || !user.isActive) redirect(`/${safeLocale}/admin`);

  const allowed = hasPermission(user.role, "market_data.manage");
  const event = allowed ? await getEvent(id) : null;

  return (
    <div className="mx-auto max-w-4xl px-4 py-10">
      <Link
        href={`/${safeLocale}/admin/economy`}
        className="text-sm text-ink-muted hover:text-brand"
      >
        ← Economic calendar
      </Link>

      {!allowed ? (
        <>
          <h1 className="mt-3 text-2xl font-semibold">Edit calendar event</h1>
          <p className="mt-6 rounded-lg border border-dashed border-border bg-surface p-4 text-sm text-ink-muted">
            Managing the calendar needs the
            <span className="font-latin"> market_data.manage </span>
            permission, which your role does not hold.
          </p>
        </>
      ) : event === null ? (
        <>
          <h1 className="mt-3 text-2xl font-semibold">Event unavailable</h1>
          <p className="mt-6 rounded-lg border border-dashed border-border bg-surface p-4 text-sm text-ink-muted">
            This event does not exist, or the market-data backend is not
            reachable. Nothing is shown rather than an empty form that
            would overwrite it.
          </p>
        </>
      ) : (
        <>
          <h1 className="mt-3 text-2xl font-semibold">{event.title}</h1>
          <EventEditor
            locale={safeLocale}
            event={event}
            isPast={event.isPast}
            countries={CALENDAR_COUNTRIES}
          />
        </>
      )}
    </div>
  );
}
