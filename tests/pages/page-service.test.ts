import { HOME_SLUG, PageLayout, type PageService } from '../../server/core/services.ts';
import type { OpenedDatabase } from '../../server/db/client.ts';
import { modules, moduleUpstreams, upstreams } from '../../server/db/schema.ts';
import { createPageService } from '../../server/pages/page-service.ts';
import { openTestDatabase } from '../db.ts';

let opened: OpenedDatabase;
let pages: PageService;
let moduleId = '';

beforeAll(async () => {
  opened = await openTestDatabase();
  pages = createPageService({ db: opened.db });
  const [upstream] = await opened.db
    .insert(upstreams)
    .values({ name: 'shop', url: 'http://x.test/graphql' })
    .returning();
  const [module] = await opened.db
    .insert(modules)
    .values({ slug: 'orders', name: 'Orders', source: 'x', status: 'READY' })
    .returning();
  moduleId = module?.id ?? '';
  await opened.db
    .insert(moduleUpstreams)
    .values({ moduleId, upstreamId: upstream?.id ?? '', position: 0, alias: 'shop' });
});
afterAll(() => opened.close());

describe('pages', () => {
  it('always has Home first', async () => {
    await pages.add('Zebra');
    const all = await pages.list();
    expect(all[0]?.slug).toBe(HOME_SLUG);
    expect(all.map((page) => page.slug)).toContain('zebra');
  });

  it('makes unique slugs', async () => {
    const page = await pages.add('Zebra');
    expect(page.slug).toBe('zebra-2');
  });

  it('places, resizes, moves and removes items', async () => {
    await pages.addItem({ pageSlug: HOME_SLUG, moduleId });
    const page = await pages.addItem({ pageSlug: HOME_SLUG, moduleId, columnSpan: 1 });
    const [first, second] = page.items;
    expect(first?.columnSpan).toBe(2);
    const moved = await pages.moveItem(second?.id ?? '', -1);
    expect(moved.items.map((item) => item.id)).toEqual([second?.id, first?.id]);
    const resized = await pages.updateItem({ id: first?.id ?? '', columnSpan: 4, fullWidth: true });
    expect(resized.items[1]).toMatchObject({ columnSpan: 4, fullWidth: true });
    await expect(pages.updateItem({ id: first?.id ?? '', columnSpan: 99, fullWidth: false })).rejects.toThrow(
      /columns wide/,
    );
    const removed = await pages.removeItem(second?.id ?? '');
    expect(removed.items).toHaveLength(1);
  });

  it('saves a page by slug: a repeat save retitles it instead of adding another', async () => {
    const added = await pages.save({ slug: 'sales', title: 'Sales' });
    expect(added).toMatchObject({ slug: 'sales', title: 'Sales', items: [] });
    const retitled = await pages.save({ slug: 'sales', title: 'Sales overview' });
    expect(retitled).toMatchObject({ slug: 'sales', title: 'Sales overview' });
    const all = await pages.list();
    expect(all.filter((page) => page.slug.startsWith('sales'))).toHaveLength(1);
  });

  it('retitles Home by its slug, and saves without a slug as add does', async () => {
    expect(await pages.save({ slug: HOME_SLUG, title: 'Start' })).toMatchObject({ slug: HOME_SLUG, title: 'Start' });
    expect((await pages.save({ title: 'Sales' })).slug).toBe('sales-2');
  });

  it('adds pages as grids, Home included', async () => {
    expect((await pages.add('Layouts')).layout).toBe(PageLayout.Grid);
    expect((await pages.find(HOME_SLUG))?.layout).toBe(PageLayout.Grid);
  });

  it('sets a layout when saved with one, and keeps it when saved without', async () => {
    const added = await pages.save({ slug: 'tabbed', title: 'Tabbed', layout: PageLayout.Tabs });
    expect(added.layout).toBe(PageLayout.Tabs);
    const retitled = await pages.save({ slug: 'tabbed', title: 'Still tabbed' });
    expect(retitled).toMatchObject({ title: 'Still tabbed', layout: PageLayout.Tabs });
    const regridded = await pages.save({ slug: 'tabbed', title: 'Still tabbed', layout: PageLayout.Grid });
    expect(regridded.layout).toBe(PageLayout.Grid);
    expect((await pages.save({ title: 'New tabs', layout: PageLayout.Tabs })).layout).toBe(PageLayout.Tabs);
    expect((await pages.save({ slug: 'plain', title: 'Plain' })).layout).toBe(PageLayout.Grid);
  });

  it('refuses a slug that is not one', async () => {
    await expect(pages.save({ slug: 'Not A Slug', title: 'X' })).rejects.toThrow(/slug/);
    await expect(pages.save({ slug: 'trailing-', title: 'X' })).rejects.toThrow(/slug/);
  });

  it('places a module by its slug', async () => {
    const page = await pages.addItem({ pageSlug: 'sales', moduleId: 'orders' });
    expect(page.items.map((item) => item.moduleId)).toEqual([moduleId]);
    await expect(pages.addItem({ pageSlug: 'sales', moduleId: 'nope' })).rejects.toThrow(/no module nope/);
  });

  it("won't delete Home", async () => {
    await expect(pages.remove(HOME_SLUG)).rejects.toThrow(/Home/);
    expect(await pages.remove('zebra')).toBe(true);
  });
});
