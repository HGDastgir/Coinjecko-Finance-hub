import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { defaultLocale, isLocale, type Locale } from "@/i18n/config";
import { getCurrentUser } from "@/lib/auth/session";
import { hasPermission } from "@/lib/auth/permissions";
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
    path: "/admin/economy/new",
    title: "Add calendar event — CoinJecko Finance Hub",
    description: "Calendar administration.",
    noIndex: true,
  });
}

export default async function NewEventPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ saved?: string }>;
}) {
  const { locale } = await params;
  const safeLocale: Locale = isLocale(locale) ? locale : defaultLocale;

  const user = await getCurrentUser();
  if (!user || !user.isActive) redirect(`/${safeLocale}/admin`);

  const { saved } = await searchParams;

  return (
    <div className="mx-auto max-w-4xl px-4 py-10">
      <Link
        href={`/${safeLocale}/admin/economy`}
        className="text-sm text-ink-muted hover:text-brand"
      >
        ← Economic calendar
      </Link>
      <h1 className="mt-3 text-2xl font-semibold">Add calendar event</h1>

      {!hasPermission(user.role, "market_data.manage") ? (
        <p className="mt-6 rounded-lg border border-dashed border-border bg-surface p-4 text-sm text-ink-muted">
          Managing the calendar needs the
          <span className="font-latin"> market_data.manage </span>
          permission, which your role does not hold.
        </p>
      ) : (
        <>
          {saved ? (
            <p
              role="status"
              className="mt-4 rounded-lg border border-up/40 bg-up/10 p-4 text-sm text-up"
            >
              Added to the calendar. The form below is blank and ready for
              the next one.
            </p>
          ) : null}
          <p className="mt-2 text-sm text-ink-muted">
            One dated release or decision. Add only what you can source
            from the publisher&rsquo;s own schedule — a wrong date is worse
            than no date.
          </p>
          {/* Saving redirects to ?saved=1 on this same route, which
              React would reconcile rather than remount, leaving every
              field holding the last event. The key forces the remount
              that actually clears the form. */}
          <EventEditor
            key={saved ?? "blank"}
            locale={safeLocale}
            event={null}
            isPast={false}
            countries={CALENDAR_COUNTRIES}
          />
        </>
      )}
    </div>
  );
}
