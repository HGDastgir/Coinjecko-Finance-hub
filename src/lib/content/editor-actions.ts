"use server";

import { revalidatePath } from "next/cache";
import {
  revalidateArticleSurfaces,
  revalidateEveryPage,
} from "@/lib/content/revalidate";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { requireUser, AuthorizationError } from "@/lib/auth/session";
import { hasPermission } from "@/lib/auth/permissions";
import { canEdit, checkTransition } from "@/lib/content/workflow";
import {
  getEditableArticle,
  getEditableVideo,
  type EditableArticle,
} from "@/lib/content/admin-content";
import { resolveSlug } from "@/lib/content/slug";
import { isArticleType } from "@/lib/content/article-types";
import { resolveVideoSource } from "@/lib/content/video-embed";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { writeAuditEvent } from "@/lib/audit";
import { defaultLocale, isLocale, locales, type Locale } from "@/i18n/config";
import { logger } from "@/lib/logger";

/**
 * Create/update actions for articles and videos.
 *
 * A Server Action is a public POST endpoint, so every field is
 * re-validated here and every authorisation decision is re-made from
 * the session — the form is treated as attacker-controlled input. The
 * database (RLS + the workflow trigger in migration 0004) remains the
 * enforcement boundary; these checks exist to fail early with a message
 * a human can act on.
 *
 * The form carries an INTENT: "draft" saves, "publish" saves and then
 * makes the piece public in one action. Publishing is still not a free
 * pass — the intent is run through the same checkTransition() table the
 * workflow buttons use, requires content.publish, and the database
 * trigger from migration 0004 enforces the identical rules underneath.
 * The button is a shortcut through the workflow, never around it.
 */

export interface SaveResult {
  ok: boolean;
  message: string;
}

function readString(form: FormData, key: string, max: number): string {
  const value = form.get(key);
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function readBoolean(form: FormData, key: string): boolean {
  return form.get(key) === "on" || form.get(key) === "true";
}

function localeFrom(form: FormData): Locale {
  const value = form.get("locale");
  return typeof value === "string" && isLocale(value) ? value : defaultLocale;
}

/**
 * An image reference we are willing to persist: a bucket-relative
 * storage path, or an absolute https URL. Rejecting anything else here
 * means a hostile `javascript:` or `data:` value never reaches the
 * column in the first place — resolveImageSrc() refuses it again at
 * render time, so this is defence in depth rather than the only gate.
 */
function isStorableImageRef(value: string): boolean {
  if (/^https:\/\//i.test(value)) return true;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) return false;
  if (value.startsWith("//")) return false;
  return /^[A-Za-z0-9._\-/]+$/.test(value) && !value.includes("..");
}

/**
 * Postgres unique_violation, surfaced as something an editor can fix.
 *
 * `taken` names the URL that clashed. Worth the extra argument now that
 * slugs are usually derived rather than typed: being told "that slug is
 * taken" about a slug you never entered is a puzzle, not a message.
 */
function describeDbError(message: string, taken?: string): string {
  if (message.includes("duplicate key") || message.includes("23505")) {
    return taken
      ? `The URL /${taken} is already used by another piece in the same language. Type a different slug.`
      : "That slug is already used by another article in the same language.";
  }
  return "The database refused the change.";
}

interface TranslationInput {
  locale: Locale;
  slug: string;
  title: string;
  excerpt: string;
  body: string;
  seoTitle: string;
  seoDescription: string;
}

/**
 * Collect the per-locale fields. A locale is only written when it has a
 * title; anything half-filled is an error rather than a silently
 * dropped translation.
 *
 * The slug box accepts anything — a headline with spaces and capitals,
 * an em dash, Urdu — and what reaches the column is whatever
 * resolveSlug() can make of it. That is the whole reason a slug is no
 * longer something an editor can get wrong.
 */
function collectTranslations(
  form: FormData,
  existing: EditableArticle | null,
): { ok: true; rows: TranslationInput[] } | { ok: false; message: string } {
  const rows: TranslationInput[] = [];

  for (const locale of locales) {
    const title = readString(form, `${locale}_title`, 300);
    const slug = readString(form, `${locale}_slug`, 300);
    const excerpt = readString(form, `${locale}_excerpt`, 600);
    const body = readString(form, `${locale}_body`, 60_000);

    const hasAny = title || slug || excerpt || body;
    if (!hasAny) continue;

    if (!title) {
      return {
        ok: false,
        message: `The ${locale.toUpperCase()} translation needs a title.`,
      };
    }

    /**
     * Precedence, first usable wins:
     *
     *  1. what was typed in the slug box — a deliberate URL always wins;
     *  2. the title — the ordinary case, where the box was left empty;
     *  3. the slug already stored, so clearing the box on an Urdu-only
     *     piece does not move a URL that is already published;
     *  4. a sibling translation's slug plus the locale, which is how an
     *     Urdu headline ends up at `…-ur` rather than at gibberish;
     *  5. a minted one. Only reachable with no Latin text anywhere.
     */
    const sibling = rows[0]?.slug;
    const resolvedSlug = resolveSlug(
      [
        slug,
        title,
        existing?.translations[locale]?.slug ?? "",
        sibling ? `${sibling}-${locale}` : "",
      ],
      locale,
    );

    rows.push({
      locale,
      slug: resolvedSlug,
      title,
      excerpt,
      body,
      seoTitle: readString(form, `${locale}_seo_title`, 200),
      seoDescription: readString(form, `${locale}_seo_description`, 400),
    });
  }

  if (rows.length === 0) {
    return { ok: false, message: "Add at least one language before saving." };
  }
  return { ok: true, rows };
}

export async function saveArticle(
  _prevState: SaveResult | null,
  formData: FormData,
): Promise<SaveResult> {
  const uiLocale = localeFrom(formData);
  const idInput = formData.get("articleId");
  const articleId = typeof idInput === "string" && idInput ? idInput : null;

  let user;
  try {
    user = await requireUser();
  } catch (err) {
    if (err instanceof AuthorizationError) {
      return { ok: false, message: "Sign-in required." };
    }
    throw err;
  }

  const articleType = formData.get("articleType");
  if (!isArticleType(articleType)) {
    return { ok: false, message: "Unknown article type." };
  }

  const isSponsored = readBoolean(formData, "isSponsored");
  const sponsorName = readString(formData, "sponsorName", 200);

  // A storage path, or an absolute https URL for artwork hosted
  // elsewhere. Anything else is refused rather than stored and then
  // silently dropped by resolveImageSrc() at render time.
  const heroImagePath = readString(formData, "heroImagePath", 500);
  if (heroImagePath && !isStorableImageRef(heroImagePath)) {
    return {
      ok: false,
      message:
        "The hero image must be an uploaded path or an https:// URL.",
    };
  }
  // Mirrors the sponsored_needs_sponsor check constraint in 0002.
  if (isSponsored && !sponsorName) {
    return {
      ok: false,
      message: "Sponsored content must name its sponsor.",
    };
  }

  // Loaded before the fields are read, because slug derivation needs to
  // know what is already stored: an edit that leaves the slug box empty
  // must not move a URL that readers and search engines already have.
  let existing: EditableArticle | null = null;
  if (articleId) {
    existing = await getEditableArticle(articleId);
    if (!existing) {
      return { ok: false, message: "Article not found, or not visible to you." };
    }
    if (!canEdit(user.role, existing.createdBy === user.id)) {
      logger.warn("content.edit_denied", {
        userId: user.id,
        articleId,
        role: user.role,
      });
      return { ok: false, message: "You have no edit rights on this article." };
    }
  }

  const collected = collectTranslations(formData, existing);
  if (!collected.ok) return { ok: false, message: collected.message };

  // Which submit button was pressed. Anything other than an explicit
  // publish is treated as a draft save — the safe default.
  const wantsPublish = formData.get("intent") === "publish";
  if (wantsPublish && !hasPermission(user.role, "content.publish")) {
    return { ok: false, message: "Your role cannot publish." };
  }

  const supabase = await createSupabaseServerClient();
  let targetId = articleId;
  let published = false;

  if (articleId && existing) {
    // Already-published pieces stay published across an edit; the
    // transition table has no published → published move, so asking
    // for one would be refused.
    const shouldTransition = wantsPublish && existing.status !== "published";
    if (shouldTransition) {
      const verdict = checkTransition(
        user.role,
        existing.status,
        "published",
        existing.createdBy === user.id,
      );
      if (!verdict.allowed) {
        return { ok: false, message: verdict.reason };
      }
    }

    const { error } = await supabase
      .from("articles")
      .update({
        article_type: articleType,
        is_sponsored: isSponsored,
        sponsor_name: isSponsored ? sponsorName : null,
        hero_image_path: heroImagePath || null,
        // published_at is filled by the 0004 trigger, never by us.
        ...(shouldTransition ? { status: "published" } : {}),
      })
      .eq("id", articleId);

    if (error) {
      logger.error("content.update_failed", {
        articleId,
        dbError: error.message,
      });
      return { ok: false, message: describeDbError(error.message) };
    }
    published = wantsPublish || existing.status === "published";
  } else {
    if (!hasPermission(user.role, "content.create")) {
      return { ok: false, message: "Your role cannot create articles." };
    }

    // Inserts skip the workflow trigger, so the 0004 insert policy is
    // what gates a born-public row — it requires content.publish, the
    // same permission checked above. published_at must be set here
    // because the check constraint sees no trigger on INSERT.
    const { data, error } = await supabase
      .from("articles")
      .insert({
        article_type: articleType,
        status: wantsPublish ? "published" : "draft",
        published_at: wantsPublish ? new Date().toISOString() : null,
        hero_image_path: heroImagePath || null,
        created_by: user.id,
        is_sponsored: isSponsored,
        sponsor_name: isSponsored ? sponsorName : null,
      })
      .select("id")
      .single();

    if (error || !data) {
      logger.error("content.create_failed", { dbError: error?.message });
      return {
        ok: false,
        message: error ? describeDbError(error.message) : "Could not create the article.",
      };
    }
    targetId = (data as { id: string }).id;
    published = wantsPublish;
  }

  if (!targetId) return { ok: false, message: "Could not resolve the article." };
  const savedId: string = targetId;

  const { error: translationError } = await supabase
    .from("article_translations")
    .upsert(
      collected.rows.map((row) => ({
        article_id: savedId,
        locale: row.locale,
        slug: row.slug,
        title: row.title,
        excerpt: row.excerpt || null,
        body: row.body,
        seo_title: row.seoTitle || null,
        seo_description: row.seoDescription || null,
      })),
      { onConflict: "article_id,locale" },
    );

  if (translationError) {
    logger.error("content.translation_save_failed", {
      articleId: savedId,
      dbError: translationError.message,
    });
    return {
      ok: false,
      message: describeDbError(
        translationError.message,
        collected.rows.map((r) => r.slug).join(" or /"),
      ),
    };
  }

  const requestHeaders = await headers();
  await writeAuditEvent({
    actorId: user.id,
    action: wantsPublish
      ? "content.published"
      : articleId
        ? "content.updated"
        : "content.created",
    entity: "articles",
    entityId: savedId,
    metadata: {
      articleType,
      published,
      locales: collected.rows.map((r) => r.locale),
    },
    ip: requestHeaders.get("x-forwarded-for") ?? undefined,
    userAgent: requestHeaders.get("user-agent") ?? undefined,
  });

  revalidatePath(`/${uiLocale}/admin`);
  revalidateArticleSurfaces(
    Object.fromEntries(collected.rows.map((r) => [r.locale, r.slug])),
  );
  // Breaking news is rendered by the layout, so it is present in the
  // cached HTML of every page — not only the ones that list articles.
  if (articleType === "breaking_news") revalidateEveryPage();

  /**
   * Where a newly created article leaves you depends on what you asked
   * for. Publishing means "that one is finished", so land on an empty
   * form ready for the next piece, with a banner pointing back at what
   * just went live. Saving a draft means the opposite — still writing
   * it — so open the piece for more work.
   */
  if (!articleId) {
    redirect(
      wantsPublish
        ? `/${uiLocale}/admin/articles/new?published=${savedId}`
        : `/${uiLocale}/admin/articles/${savedId}`,
    );
  }

  // The slug is usually derived now, so the editor has no other way to
  // find out what URL they just created. Say it.
  const urls = collected.rows
    .map((row) => `/${row.locale}/blog/${row.slug}`)
    .join("  ");

  return {
    ok: true,
    message: published
      ? `Saved and published — live on the blog within two minutes. ${urls}`
      : `Saved as a draft. ${urls}`,
  };
}

// ------------------------------------------------------------
// Videos
// ------------------------------------------------------------

/**
 * The object key shape buildVideoStoragePath() produces:
 * YYYY-MM/<uuid>.<ext>. Accepting only this means a form cannot point
 * a record at an arbitrary object or escape the bucket.
 */
const UPLOAD_KEY =
  /^\d{4}-\d{2}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]{2,5}$/;

const VIDEO_PROVIDERS = ["youtube", "self_hosted", "upload"] as const;

export async function saveVideo(
  _prevState: SaveResult | null,
  formData: FormData,
): Promise<SaveResult> {
  const uiLocale = localeFrom(formData);
  const idInput = formData.get("videoId");
  const videoId = typeof idInput === "string" && idInput ? idInput : null;

  let user;
  try {
    user = await requireUser();
  } catch (err) {
    if (err instanceof AuthorizationError) {
      return { ok: false, message: "Sign-in required." };
    }
    throw err;
  }

  if (!hasPermission(user.role, "media.manage_video")) {
    return { ok: false, message: "Your role cannot manage videos." };
  }

  const title = readString(formData, "title", 300);
  const slugInput = readString(formData, "slug", 300);
  const description = readString(formData, "description", 2000);
  const providerInput = readString(formData, "provider", 40);
  const providerRef = readString(formData, "providerRef", 300);
  const durationInput = readString(formData, "durationSeconds", 12);
  const isShort = readBoolean(formData, "isShort");
  const publish = readBoolean(formData, "publish");

  const contentLocaleInput = formData.get("contentLocale");
  const contentLocale: Locale =
    typeof contentLocaleInput === "string" && isLocale(contentLocaleInput)
      ? contentLocaleInput
      : "en";

  if (!title) return { ok: false, message: "A video needs a title." };

  // Loaded here rather than further down because the slug derivation
  // below needs whatever is already stored: editing an episode with an
  // Urdu title must not move its published URL.
  const existing = videoId ? await getEditableVideo(videoId) : null;
  if (videoId && !existing) {
    return { ok: false, message: "Video not found, or not visible to you." };
  }
  // 0002's WITH CHECK ties writes to the row's creator; say so plainly
  // rather than letting the database return an opaque failure.
  if (existing && existing.createdBy !== user.id) {
    return {
      ok: false,
      message: "Only the person who added this video can edit it.",
    };
  }

  // Same contract as articles: type anything, get a usable URL. The
  // title is the fallback, so leaving the box empty is a valid way to
  // fill it.
  const slug = resolveSlug(
    [slugInput, title, existing?.slug ?? ""],
    contentLocale,
  );

  const provider = (VIDEO_PROVIDERS as readonly string[]).includes(providerInput)
    ? providerInput
    : "";
  if (providerInput && !provider) {
    return { ok: false, message: "Unknown video provider." };
  }
  // The public page refuses to render a reference it cannot validate,
  // so reject it at the point of entry instead of saving something
  // that will silently never play. 'upload' carries no reference — its
  // source is the storage key, checked below.
  if (
    provider &&
    provider !== "upload" &&
    !resolveVideoSource(provider, providerRef)
  ) {
    return {
      ok: false,
      message:
        provider === "youtube"
          ? "That does not look like a YouTube video id (letters, numbers, - and _ only)."
          : "A self-hosted reference must be a path on this site, e.g. /media/episode-1.mp4.",
    };
  }

  /**
   * Upload metadata. The storage key is only accepted in the shape the
   * server itself generates when issuing an upload ticket — an editor
   * cannot point a record at an arbitrary object by editing the form,
   * and cannot reach outside the bucket.
   *
   * An empty key while editing means "keep the file already attached",
   * which is what lets someone fix a title without re-uploading the video.
   */
  const uploadedPath = readString(formData, "storagePath", 400);
  if (uploadedPath && !UPLOAD_KEY.test(uploadedPath)) {
    return { ok: false, message: "That upload reference is not valid." };
  }

  const posterPath = readString(formData, "posterPath", 500);
  if (posterPath && !isStorableImageRef(posterPath)) {
    return {
      ok: false,
      message: "The poster must be an uploaded path or an https:// URL.",
    };
  }

  const uploadedName = readString(formData, "originalFilename", 300);
  const uploadedMime = readString(formData, "mimeType", 100);
  const uploadedSizeRaw = readString(formData, "fileSizeBytes", 20);
  const uploadedSize = uploadedSizeRaw ? Number(uploadedSizeRaw) : null;
  if (
    uploadedSize !== null &&
    (!Number.isInteger(uploadedSize) || uploadedSize <= 0)
  ) {
    return { ok: false, message: "The reported file size is not valid." };
  }

  let durationSeconds: number | null = null;
  if (durationInput) {
    const parsed = Number(durationInput);
    if (!Number.isInteger(parsed) || parsed < 0) {
      return { ok: false, message: "Duration must be a whole number of seconds." };
    }
    durationSeconds = parsed;
  }

  const supabase = await createSupabaseServerClient();

  const row = {
    title,
    slug,
    locale: contentLocale,
    description: description || null,
    provider: provider || null,
    provider_ref: providerRef || null,
    is_short: isShort,
    duration_s: durationSeconds,
    poster_path: posterPath || null,
    status: publish ? "published" : "draft",
    // videos have no workflow trigger, so the timestamp is set here.
    published_at: publish ? new Date().toISOString() : null,
  };

  /**
   * Only written when a new file was actually uploaded in this
   * submission. Spread separately so an ordinary edit leaves the
   * existing object and its metadata untouched rather than nulling
   * them — a save must never orphan the file it is describing.
   */
  const uploadColumns = uploadedPath
    ? {
        storage_path: uploadedPath,
        original_filename: uploadedName || null,
        file_size_bytes: uploadedSize,
        mime_type: uploadedMime || null,
        uploaded_at: new Date().toISOString(),
      }
    : {};

  let targetId = videoId;

  if (videoId && existing) {
    // An upload-sourced record must end up with a file, whether it
    // was attached now or already present.
    if (provider === "upload" && !uploadedPath && !existing.storagePath) {
      return { ok: false, message: "Choose a video file before saving." };
    }

    const { error } = await supabase
      .from("videos")
      .update({
        ...row,
        ...uploadColumns,
        published_at: publish
          ? (existing.publishedAt ?? row.published_at)
          : null,
      })
      .eq("id", videoId);

    if (error) {
      logger.error("media.update_failed", { videoId, dbError: error.message });
      return { ok: false, message: describeDbError(error.message, slug) };
    }
  } else {
    if (provider === "upload" && !uploadedPath) {
      return { ok: false, message: "Choose a video file before saving." };
    }

    const { data, error } = await supabase
      .from("videos")
      .insert({ ...row, ...uploadColumns, created_by: user.id })
      .select("id")
      .single();

    if (error || !data) {
      logger.error("media.create_failed", { dbError: error?.message });
      return {
        ok: false,
        message: error
          ? describeDbError(error.message, slug)
          : "Could not create the video.",
      };
    }
    targetId = (data as { id: string }).id;
  }

  const requestHeaders = await headers();
  await writeAuditEvent({
    actorId: user.id,
    action: publish
      ? "content.published"
      : videoId
        ? "content.updated"
        : "content.created",
    entity: "videos",
    entityId: targetId ?? undefined,
    metadata: { slug, locale: contentLocale, provider: provider || null },
    ip: requestHeaders.get("x-forwarded-for") ?? undefined,
    userAgent: requestHeaders.get("user-agent") ?? undefined,
  });

  revalidatePath(`/${uiLocale}/admin/videos`);
  revalidatePath(`/${contentLocale}/vlogs`);
  revalidatePath(`/${contentLocale}/vlogs/${slug}`);

  if (!videoId) {
    redirect(`/${uiLocale}/admin/videos`);
  }

  return {
    ok: true,
    message: `${publish ? "Saved and published." : "Saved as draft."} /${contentLocale}/vlogs/${slug}`,
  };
}
