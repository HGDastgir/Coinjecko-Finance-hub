/**
 * Slug derivation.
 *
 * Every slug column in the schema carries `check (slug ~ '^[a-z0-9-]+$')`,
 * so a URL cannot simply be whatever was typed into the box. The editor
 * therefore accepts *any* text — any language, punctuation, capitals,
 * spaces — and this module turns it into something the column will hold.
 * The constraint is still the boundary; what changed is that the machine
 * does the work of satisfying it instead of refusing the input.
 *
 * Nothing here is a security control: the pattern is narrow enough that
 * the output is always URL-safe, but the database check remains the
 * thing that actually guarantees it.
 */

export const MAX_SLUG_LENGTH = 120;

const SLUG_PATTERN = /^[a-z0-9-]+$/;

/**
 * Any text → `[a-z0-9-]+`, or `""` when nothing in the input survives.
 *
 * NFKD splits an accented letter into a base plus a combining mark, so
 * stripping the marks folds `é` to `e` rather than dropping the letter.
 * Scripts with no Latin decomposition — Urdu, Arabic, Chinese — fold to
 * `""` by design: transliterating them would need a per-language
 * dictionary, and a machine-mangled romanisation reads worse in a URL
 * than a slug derived from somewhere else. resolveSlug() covers that.
 */
export function slugify(value: string): string {
  return value
    .normalize("NFKD")
    // \p{M} rather than a literal U+0300–U+036F range: the range is
    // invisible in a source file, and this also catches marks outside
    // it. Requires the u flag.
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    // Apostrophes join rather than split: "today's" → "todays", not
    // "today-s".
    .replace(/['‘’ʼ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/g, "");
}

export function isValidSlug(value: string): boolean {
  return value.length <= MAX_SLUG_LENGTH && SLUG_PATTERN.test(value);
}

/**
 * A last-resort slug, reached only when nothing the editor typed
 * contains a single Latin character — an Urdu-only piece with no
 * English translation to borrow from. Readable enough to recognise in a
 * list, random enough not to collide with the next one.
 */
export function mintSlug(prefix: string): string {
  const stamp = new Date().toISOString().slice(0, 10);
  const suffix = crypto.randomUUID().slice(0, 6);
  return slugify(`${prefix}-${stamp}-${suffix}`) || `post-${suffix}`;
}

/**
 * First candidate that yields a usable slug wins; the caller supplies
 * the precedence order. `fallbackPrefix` is only used when every
 * candidate folds to nothing.
 */
export function resolveSlug(
  candidates: readonly string[],
  fallbackPrefix: string,
): string {
  for (const candidate of candidates) {
    const slug = slugify(candidate);
    if (slug) return slug;
  }
  return mintSlug(fallbackPrefix);
}
