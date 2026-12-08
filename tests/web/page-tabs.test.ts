import {
  moduleSearchOf,
  openTabOf,
  TAB_SEARCH_KEY,
  withItemPath,
  withOpenTab,
} from '../../web/src/modules/module-url.ts';
import { isTabsPage, layoutSaveOf, PAGE_LAYOUT_GRID, PAGE_LAYOUT_TABS } from '../../web/src/pages/page-layouts.ts';

const ITEMS = ['a', 'b', 'c'];

describe('a tabs page open tab', () => {
  it('is the item the URL names', () => {
    expect(openTabOf(ITEMS, { tab: 'b' })).toBe('b');
  });

  it('is the first item when the URL names none, or one that is not on the page', () => {
    expect(openTabOf(ITEMS, {})).toBe('a');
    expect(openTabOf(ITEMS, { tab: 'gone' })).toBe('a');
    expect(openTabOf(ITEMS, { tab: 2 })).toBe('a');
  });

  it('changes only the tab when another is opened, so each module keeps its path', () => {
    const search = { 'm.a': '/orders/o3', 'm.b': '/x', tab: 'a', q: 'text' };
    expect(withOpenTab(search, 'b')).toEqual({ 'm.a': '/orders/o3', 'm.b': '/x', tab: 'b', q: 'text' });
  });

  it('survives the route reading the search, and a string tab only', () => {
    expect(moduleSearchOf({ tab: 'b', 'm.b': 'x' })).toEqual({ tab: 'b', 'm.b': '/x' });
    expect(moduleSearchOf({ tab: 4, q: 'text' })).toEqual({ q: 'text' });
  });

  it('comes back from an item full page', () => {
    const page = { 'm.a': '/orders/o3', [TAB_SEARCH_KEY]: 'a' };
    // The full page carries the page's search less its own path, and hands it back on the way out.
    const fullPage = moduleSearchOf(withItemPath(page, 'a', '/'));
    const back = moduleSearchOf(withItemPath(fullPage, 'a', '/orders/o3'));
    expect(openTabOf(ITEMS, back)).toBe('a');
    expect(back).toEqual(page);
  });
});

describe('page layouts', () => {
  it('has no item widths on a tabs page', () => {
    expect(isTabsPage({ layout: PAGE_LAYOUT_TABS })).toBe(true);
    expect(isTabsPage({ layout: PAGE_LAYOUT_GRID })).toBe(false);
  });

  it('saves a layout change with the page slug and title as they are', () => {
    const page = { slug: 'ops', title: 'Ops' };
    expect(layoutSaveOf(page, 'TABS')).toEqual({ slug: 'ops', title: 'Ops', layout: PAGE_LAYOUT_TABS });
    expect(layoutSaveOf(page, 'GRID')).toEqual({ slug: 'ops', title: 'Ops', layout: PAGE_LAYOUT_GRID });
  });
});
