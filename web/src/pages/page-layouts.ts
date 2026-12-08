// The two ways a page lays out its items, and what each one changes.
import type { PageLayout, SavePageInput } from '../__generated__/graphql.ts';

/** A page's items side by side in a grid, each at its own width. */
export const PAGE_LAYOUT_GRID = 'GRID' satisfies PageLayout;
/** A page's items one at a time, a tab each, full width. */
export const PAGE_LAYOUT_TABS = 'TABS' satisfies PageLayout;

/**
 * Whether a page draws its items as tabs, where each is full width and has no width of its own to set.
 *
 * @param page - The page.
 * @returns True for a tabs page.
 */
export function isTabsPage(page: { layout: PageLayout }): boolean {
  return page.layout === PAGE_LAYOUT_TABS;
}

/**
 * What to save to lay a page out another way: its slug and title as they are, and the layout chosen.
 *
 * @param page - The page.
 * @param choice - The chosen menu row's value: `GRID` or `TABS`.
 * @returns The `savePage` input.
 */
export function layoutSaveOf(page: { slug: string; title: string }, choice: string): SavePageInput {
  const layout = choice === PAGE_LAYOUT_TABS ? PAGE_LAYOUT_TABS : PAGE_LAYOUT_GRID;
  return { slug: page.slug, title: page.title, layout };
}
