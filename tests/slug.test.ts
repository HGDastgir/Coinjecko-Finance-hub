import { test } from "node:test";
import assert from "node:assert/strict";
import {
  slugify,
  isValidSlug,
  mintSlug,
  resolveSlug,
  MAX_SLUG_LENGTH,
} from "@/lib/content/slug";

/**
 * The editor accepts any text in a slug box; the database accepts only
 * `^[a-z0-9-]+$`. These tests are the seam between those two facts, so
 * the property that matters most is the last one: whatever goes in, the
 * thing that comes out is storable.
 */

test("slugify lowercases and hyphenates ordinary prose", () => {
  assert.equal(slugify("Bitcoin Hits $100,000"), "bitcoin-hits-100-000");
  assert.equal(slugify("KSE-100 closes up 2.4%"), "kse-100-closes-up-2-4");
});

test("slugify folds accents to their base letter", () => {
  assert.equal(slugify("Café de la Bourse"), "cafe-de-la-bourse");
  assert.equal(slugify("Zürich Öffnungszeiten"), "zurich-offnungszeiten");
});

test("slugify keeps apostrophised words in one piece", () => {
  assert.equal(slugify("Today's market"), "todays-market");
  assert.equal(slugify("Today’s market"), "todays-market");
});

test("slugify trims the hyphens punctuation leaves at the edges", () => {
  assert.equal(slugify("  — Gold, again! —  "), "gold-again");
  assert.equal(slugify("///"), "");
});

test("slugify truncates without leaving a trailing hyphen", () => {
  const slug = slugify("a ".repeat(200));
  assert.ok(slug.length <= MAX_SLUG_LENGTH);
  assert.ok(!slug.endsWith("-"));
  assert.ok(isValidSlug(slug));
});

test("slugify yields nothing for scripts with no Latin decomposition", () => {
  // Not a defect: resolveSlug() is what covers this case. Asserting it
  // so a future 'improvement' that romanises Urdu has to be deliberate.
  assert.equal(slugify("سونے کی قیمت"), "");
  assert.equal(slugify("黄金价格"), "");
});

test("mintSlug produces a storable slug and does not repeat itself", () => {
  const a = mintSlug("ur");
  const b = mintSlug("ur");
  assert.ok(isValidSlug(a), a);
  assert.notEqual(a, b);
  assert.ok(a.startsWith("ur-"));
});

test("resolveSlug takes the first candidate that survives", () => {
  assert.equal(
    resolveSlug(["My URL", "Some Title", "stored-slug"], "en"),
    "my-url",
  );
  assert.equal(resolveSlug(["", "Some Title", "stored-slug"], "en"), "some-title");
  assert.equal(resolveSlug(["", "سونا", "stored-slug"], "ur"), "stored-slug");
});

test("resolveSlug mints one only when every candidate folds away", () => {
  const slug = resolveSlug(["", "سونے کی قیمت", ""], "ur");
  assert.ok(isValidSlug(slug), slug);
  assert.ok(slug.startsWith("ur-"));
});

test("anything at all folds to something the column will accept", () => {
  const hostile = [
    "../../etc/passwd",
    "<script>alert(1)</script>",
    "a?b=c&d=e#f",
    "%2e%2e%2f",
    "  \t\n  ",
    "🚀🚀🚀",
    "سونا",
    "-".repeat(500),
  ];
  for (const input of hostile) {
    const slug = resolveSlug([input, ""], "en");
    assert.ok(isValidSlug(slug), `${input} produced ${slug}`);
  }
});
