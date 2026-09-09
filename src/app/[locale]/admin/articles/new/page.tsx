import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { defaultLocale, isLocale, locales, type Locale } from "@/i18n/config";
import { getCurrentUser } from "@/lib/auth/session";
import { hasPermission } from "@/lib/auth/permissions";
import { getEditableArticle } from "@/lib/content/admin-content";
import { ArticleEditor } from "@/components/admin/ArticleEditor";
import { buildPageMetadata } from "@/lib/seo/metadata";

export const dynamic = "force-dynamic";

/**
 * Publishing lands back here with `?published=<id>` so the next piece
 * can be typed into a genuinely empty form rather than the filled-in
 * one left over from the last save. The id is read back from the
 * database rather than trusted: what gets rendered is the stored row,
 * so a hand-edited query string can only ever name an article the
 * signed-in user is already allowed to see.
 */
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const safeLocale: Locale = isLocale(locale) ? locale : defaultLocale;
  return buildPageMetadata({
    locale: safeLocale,
    path: "/admin/articles/new",
    title: "New article — CoinJecko Finance Hub",
    description: "Editorial administration.",
    noIndex: true,
  });
}

export default async function NewArticlePage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ published?: string }>;
}) {
  const { locale } = await params;
  const safeLocale: Locale = isLocale(locale) ? locale : defaultLocale;

  const user = await getCurrentUser();
  if (!user || !user.isActive) redirect(`/${safeLocale}/admin`);

  const { published } = await searchParams;
  const justPublished =
    published && UUID.test(published)
      ? await getEditableArticle(published)
      : null;
  const publishedLinks = justPublished
    ? locales.flatMap((l) => {
        const slug = justPublished.translations[l]?.slug;
        return slug ? [{ locale: l, href: `/${l}/blog/${slug}` }] : [];
      })
    : [];

  return (
    <div className="mx-auto max-w-4xl px-4 py-10">
      <Link
        href={`/${safeLocale}/admin`}
        className="text-sm text-ink-muted hover:text-brand"
      >
        ← Admin
      </Link>
      <h1 className="mt-3 text-2xl font-semibold">New article</h1>

      {justPublished ? (
        <div
          role="status"
          className="mt-4 rounded-lg border border-up/40 bg-up/10 p-4 text-sm"
        >
          <p className="font-medium text-up">
            Published:{" "}
            {justPublished.translations.en?.title ??
              justPublished.translations.ur?.title ??
              "Untitled"}
          </p>
          <p className="mt-1 text-ink-muted">
            Live on the blog within two minutes. The form below is blank
            and ready for the next one.
          </p>
          <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
            {publishedLinks.map(({ locale: l, href }) => (
              <a
                key={l}
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="font-latin text-ink-muted underline hover:text-brand"
              >
                {href} ↗
              </a>
            ))}
            <Link
              href={`/${safeLocale}/admin/articles/${justPublished.id}`}
              className="underline hover:text-brand"
            >
              Edit it again
            </Link>
          </p>
        </div>
      ) : null}

      {!hasPermission(user.role, "content.create") ? (
        <p className="mt-6 rounded-lg border border-dashed border-border bg-surface p-4 text-sm text-ink-muted">
          Your role cannot create articles.
        </p>
      ) : (
        <>
          <p className="mt-2 text-sm text-ink-muted">
            Write it, then either save a draft or publish straight away —
            the same workflow rules apply to both.
          </p>
          {/* The key is what actually empties the form. Publishing
              redirects from /new to /new?published=<id> — the same
              route, so React would otherwise reconcile the existing
              component and leave every uncontrolled input holding what
              was typed. Changing the key forces a remount, which resets
              the inputs, the hero-image state and the last save's
              message in one go.

              Keyed on the raw parameter rather than the row we read
              back: if that read ever returns null — RLS, a backend
              hiccup — the banner is the right thing to lose, and the
              empty form is not. */}
          <ArticleEditor
            key={published ?? "blank"}
            locale={safeLocale}
            article={null}
            canPublish={hasPermission(user.role, "content.publish")}
          />
        </>
      )}
    </div>
  );
}
