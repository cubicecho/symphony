// Slugs: the lower-case, dash-joined names pages and modules are found by.

/**
 * Makes a slug from a title or name.
 *
 * @param text - The title or name.
 * @param fallback - The slug when nothing is left of the text.
 * @returns Lower-case words joined by dashes, or the fallback.
 */
export function slugOf(text: string, fallback: string): string {
  const slug = text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug === '' ? fallback : slug;
}

/**
 * Finds a slug not yet taken, by adding `-2`, `-3`… to the base.
 *
 * @param base - The slug wanted.
 * @param taken - The slugs already in use.
 * @returns The base, or the base with the first free suffix.
 */
export function freeSlug(base: string, taken: ReadonlySet<string>): string {
  let slug = base;
  for (let suffix = 2; taken.has(slug); suffix++) {
    slug = `${base}-${suffix}`;
  }
  return slug;
}
