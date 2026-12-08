// Slugs: the lower-case, dash-joined names pages and modules are found by.
import { SLUG_PATTERN } from './consts.ts';

/**
 * Whether a text is a slug, as `slugOf` would make one.
 *
 * @param text - What a caller gave as a slug.
 * @returns True for lower-case letters and digits in words joined by single dashes.
 */
export function isSlug(text: string): boolean {
  return SLUG_PATTERN.test(text);
}

/** The combining accents NFKD splits off letters, dropped so "Ünïcode" slugs as "unicode". */
const COMBINING_ACCENTS = /[\u0300-\u036f]/g;

/**
 * Cuts a slug to a length, without leaving a dash at its end.
 *
 * @param slug - The slug.
 * @param maxChars - The longest it may be.
 * @returns The slug, cut.
 */
function cutSlug(slug: string, maxChars: number): string {
  return slug.slice(0, maxChars).replace(/-+$/, '');
}

/**
 * Makes a slug from a title or name. The packages migration backfills module slugs the same way, in SQL.
 *
 * @param text - The title or name.
 * @param fallback - The slug when nothing is left of the text.
 * @param [maxChars] - The longest the slug may be. Default: no limit.
 * @returns Lower-case words joined by dashes, or the fallback.
 */
export function slugOf(text: string, fallback: string, maxChars = Number.POSITIVE_INFINITY): string {
  const slug = cutSlug(
    text
      .normalize('NFKD')
      .replace(COMBINING_ACCENTS, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, ''),
    maxChars,
  );
  return slug === '' ? fallback : slug;
}

/**
 * Finds a slug not yet taken, by adding `-2`, `-3`… to the base, cutting the base so the result stays in length.
 *
 * @param base - The slug wanted.
 * @param taken - The slugs already in use.
 * @param [maxChars] - The longest the slug may be. Default: no limit.
 * @returns The base, or the base with the first free suffix.
 */
export function freeSlug(base: string, taken: ReadonlySet<string>, maxChars = Number.POSITIVE_INFINITY): string {
  let slug = base;
  for (let suffix = 2; taken.has(slug); suffix++) {
    const tail = `-${suffix}`;
    slug = `${cutSlug(base, maxChars - tail.length)}${tail}`;
  }
  return slug;
}
