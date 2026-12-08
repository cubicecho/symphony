// Packages end to end on PGlite: the demo package planned, installed, installed again, edited, updated, removed,
// and exported from one database and installed into another. The upstreams are the in-process fixtures.
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEventFeed } from '../../server/core/events.ts';
import {
  type GraphEvent,
  type PackageService,
  PageLayout,
  type SourcesChange,
  type UpstreamService,
} from '../../server/core/services.ts';
import type { Database, OpenedDatabase } from '../../server/db/client.ts';
import {
  concepts,
  graphs,
  items,
  modules,
  moduleUpstreams,
  packages,
  pages,
  wiringOverrides,
} from '../../server/db/schema.ts';
import { createConceptService } from '../../server/gateway/concept-service.ts';
import { createWiringService } from '../../server/gateway/wiring-service.ts';
import { RUNTIME_IMPORTS } from '../../server/modules/allowlist.ts';
import { applyPlan } from '../../server/packages/apply.ts';
import { createPackageFetcher, type PackageFetcher } from '../../server/packages/fetch.ts';
import { MANIFEST_FILE, type ManifestWiring } from '../../server/packages/manifest.ts';
import { createPackageService } from '../../server/packages/package-service.ts';
import { PackageAction, PackageBindingSource, type PackagePlan, readOwned } from '../../server/packages/plan.ts';
import { createUpstreamService } from '../../server/upstreams/upstream-service.ts';
import { openTestDatabase } from '../db.ts';
import { createConceptUpstreams } from '../fixtures/concept-upstreams.ts';
import { DEMO_DIR } from '../fixtures/demo-package.ts';
import { createTestScopes } from '../fixtures/graphs.ts';
import { FIXTURE_URL, fixtureFetch } from '../fixtures/upstream.ts';

/** The demo's slots bound to this instance's upstreams, which have names of their own. */
const BINDINGS = { directory: 'dir-api', billing: 'billing-api' };

/** One test database with the three fixture upstreams added, and the wiring following its graphs. */
interface Instance {
  opened: OpenedDatabase;
  upstreams: UpstreamService;
  graphEvents: GraphEvent[];
  conceptChanges: SourcesChange[];
  service: (fetcher?: PackageFetcher) => PackageService;
}

/**
 * Opens a database, adds the fixture upstreams (introspecting each), and builds package services over it.
 *
 * @returns The instance.
 */
async function openInstance(): Promise<Instance> {
  const opened = await openTestDatabase();
  const teams = createConceptUpstreams();
  const shop = fixtureFetch();
  const route: typeof fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return url.hostname === new URL(FIXTURE_URL).hostname ? shop(input, init) : teams.fetch(input, init);
  };
  const upstreams = createUpstreamService({ db: opened.db, fetch: route });
  await upstreams.add({ name: 'shop', url: FIXTURE_URL, headers: [] });
  await upstreams.add({ name: 'dir-api', url: 'http://directory.test/graphql', headers: [] });
  await upstreams.add({ name: 'billing-api', url: 'http://billing.test/graphql', headers: [] });
  const graphEvents: GraphEvent[] = [];
  const conceptChanges: SourcesChange[] = [];
  const graphFeed = createEventFeed<GraphEvent>('[test]');
  graphFeed.subscribe((event) => {
    graphEvents.push(event);
  });
  const changes = createEventFeed<SourcesChange>('[test]');
  changes.subscribe((change) => {
    conceptChanges.push(change);
  });
  const { graphs: graphService, scopes } = createTestScopes(opened.db, upstreams);
  const conceptService = createConceptService({ db: opened.db, scopes, graphs: graphService });
  createWiringService({ db: opened.db, concepts: conceptService, scopes, graphEvents: graphFeed });
  const service = (fetcher: PackageFetcher = createPackageFetcher({ allowLocal: true })) =>
    createPackageService({
      db: opened.db,
      upstreams,
      fetcher,
      allowedImports: async () => new Set(RUNTIME_IMPORTS),
      graphEvents: graphFeed,
      changes,
    });
  return { opened, upstreams, graphEvents, conceptChanges, service };
}

/**
 * Counts the rows a package made, and every module and page.
 *
 * @param db - The database.
 * @returns The counts.
 */
async function counts(db: Database) {
  return {
    packages: (await db.select().from(packages)).length,
    graphs: (await db.select().from(graphs)).length,
    concepts: (await db.select().from(concepts)).length,
    modules: (await db.select().from(modules)).length,
    pages: (await db.select().from(pages)).length,
    items: (await db.select().from(items)).length,
  };
}

/**
 * Lists a plan's actions, by kind and key.
 *
 * @param plan - The plan.
 * @returns `<kind>:<key>` to its action, removals included.
 */
function actions(plan: PackagePlan): Record<string, string> {
  return Object.fromEntries([
    ...plan.graphs.map((one) => [`graph:${one.key}`, one.action]),
    ...plan.concepts.map((one) => [`concept:${one.key}`, one.action]),
    ...plan.wiring.map((one) => [`wiring:${one.key}`, one.action]),
    ...plan.modules.map((one) => [`module:${one.key}`, one.action]),
    ...plan.pages.map((one) => [`page:${one.key}`, one.action]),
    ...plan.removals.map((one) => [`${one.kind}:${one.key}`, PackageAction.Delete]),
  ]);
}

const SOURCE = `file:${DEMO_DIR}`;

let a: Instance;
let workDir = '';

beforeAll(async () => {
  a = await openInstance();
  workDir = await mkdtemp(join(tmpdir(), 'symphony-package-'));
});
afterAll(async () => {
  await a.opened.close();
  await rm(workDir, { recursive: true, force: true });
});

describe('planning', () => {
  it('reports a slot it cannot bind', async () => {
    const plan = await a.service().plan({ source: SOURCE });
    const directory = plan.slots.find((slot) => slot.key === 'directory');
    expect(directory?.upstream).toBeNull();
    expect(plan.problems).toContainEqual(expect.stringMatching(/Slot "directory": It is not bound/));
    // The shop slot binds itself to the upstream its suggestion names.
    expect(plan.slots.find((slot) => slot.key === 'shop')?.upstream?.name).toBe('shop');
  });

  it('says how each slot was bound: asked for, guessed from its suggestion, or not at all', async () => {
    const plan = await a.service().plan({ source: SOURCE, bindings: { directory: 'dir-api' } });
    const sources = Object.fromEntries(plan.slots.map((slot) => [slot.key, slot.bindingSource]));
    expect(sources).toEqual({
      shop: PackageBindingSource.Suggested,
      directory: PackageBindingSource.Given,
      billing: PackageBindingSource.None,
    });
  });

  it('reports the required coordinates a bound upstream lacks', async () => {
    const plan = await a.service().plan({ source: SOURCE, bindings: { ...BINDINGS, shop: 'dir-api' } });
    const shop = plan.slots.find((slot) => slot.key === 'shop');
    expect(shop?.missing).toEqual(['Query.orders', 'Mutation.shipOrder']);
    expect(plan.problems).toContainEqual(expect.stringMatching(/Slot "shop": "dir-api" has no Query\.orders/));
  });

  it('plans every entity as new, with its modules compiled against the bound schemas', async () => {
    const plan = await a.service().plan({ source: SOURCE, bindings: BINDINGS });
    expect(plan.problems).toEqual([]);
    expect(actions(plan)).toEqual({
      'graph:teams': PackageAction.Create,
      'concept:team': PackageAction.Create,
      'module:orders': PackageAction.Create,
      'module:team-card': PackageAction.Create,
      'page:main': PackageAction.Create,
    });
    expect(plan.modules.map((module) => [module.key, module.compile.errors])).toEqual([
      ['orders', []],
      ['team-card', []],
    ]);
    expect(await counts(a.opened.db)).toMatchObject({ packages: 0, graphs: 0, modules: 0 });
  });

  it('fails the compile of a module whose document does not fit its bound upstream', async () => {
    const plan = await a.service().plan({ source: SOURCE, bindings: { directory: 'billing-api', billing: 'dir-api' } });
    const card = plan.modules.find((module) => module.key === 'team-card');
    expect(card?.compile.ok).toBe(false);
  });
});

describe('installing', () => {
  it('writes nothing when a write fails part-way', async () => {
    const plan = await a.service().plan({ source: SOURCE, bindings: BINDINGS });
    // The page is written last; an item placing a module the plan doesn't have fails its insert.
    const broken = {
      ...plan,
      pages: plan.pages.map((page) => ({
        ...page,
        items: [{ moduleKey: 'missing', columnSpan: 1, fullWidth: false }],
      })),
    };
    const before = await counts(a.opened.db);
    await expect(applyPlan(a.opened.db, broken, await readOwned(a.opened.db, null))).rejects.toThrow();
    expect(await counts(a.opened.db)).toEqual(before);
  });

  it('writes the graph, concept, modules and page, bound to the upstreams chosen', async () => {
    const { package: installed } = await a.service().install({ source: SOURCE, bindings: BINDINGS });
    expect(installed.name).toBe('demo');
    expect(Object.keys(installed.bindings).sort()).toEqual(['billing', 'directory', 'shop']);
    const db = a.opened.db;
    const [graph] = await db.select().from(graphs).where(eq(graphs.packageId, installed.id));
    expect(graph?.name).toBe('demo-teams');
    const [concept] = await db.select().from(concepts);
    expect(concept?.graphId).toBe(graph?.id);
    expect(concept?.definition).toMatchObject({
      members: [
        { upstream: 'dir-api', app: 'directory' },
        { upstream: 'billing-api', app: 'billing' },
      ],
    });
    const [card] = await db.select().from(modules).where(eq(modules.slug, 'demo-team-card'));
    expect(card?.status).toBe('READY');
    const aliases = await db
      .select()
      .from(moduleUpstreams)
      .where(eq(moduleUpstreams.moduleId, card?.id ?? ''));
    expect(aliases.map((row) => row.alias).sort()).toEqual(['billing', 'directory']);
    const [pageRow] = await db.select().from(pages).where(eq(pages.slug, 'demo-main'));
    expect(pageRow?.layout).toBe(PageLayout.Grid);
    const page = await db.select().from(items).where(eq(items.pageSlug, 'demo-main'));
    expect(page.map((item) => [item.columnSpan, item.fullWidth])).toEqual([
      [2, false],
      [2, true],
    ]);
    expect(a.graphEvents.map((event) => [event.change, event.name])).toEqual([['added', 'demo-teams']]);
    expect(a.conceptChanges.map((change) => change.scope)).toEqual([graph?.id]);
  });

  it('changes nothing when installed again', async () => {
    const before = await counts(a.opened.db);
    const plan = await a.service().plan({ source: 'demo' });
    expect(plan.problems).toEqual([]);
    expect(new Set(Object.values(actions(plan)))).toEqual(new Set([PackageAction.Unchanged]));
    expect(new Set(plan.slots.map((slot) => slot.bindingSource))).toEqual(new Set([PackageBindingSource.Stored]));
    await a.service().install({ source: SOURCE });
    expect(await counts(a.opened.db)).toEqual(before);
    expect(before).toMatchObject({ packages: 1, graphs: 1, concepts: 1, modules: 2, pages: 1, items: 2 });
  });

  it('flags a module edited since it was installed', async () => {
    await a.opened.db.update(modules).set({ source: '// edited here' }).where(eq(modules.slug, 'demo-orders'));
    const plan = await a.service().plan({ source: 'demo' });
    const orders = plan.modules.find((module) => module.key === 'orders');
    expect(orders?.locallyModified).toBe(true);
    expect(orders?.action).toBe(PackageAction.Update);
  });
});

describe('updating', () => {
  it('deletes a module the new version no longer has', async () => {
    const dir = join(workDir, 'demo');
    await cp(DEMO_DIR, dir, { recursive: true });
    const manifest = JSON.parse(await readFile(join(dir, MANIFEST_FILE), 'utf-8'));
    manifest.version = '0.2.0';
    manifest.modules = manifest.modules.filter((module: { key: string }) => module.key !== 'team-card');
    manifest.pages[0].items = manifest.pages[0].items.filter((item: { module: string }) => item.module !== 'team-card');
    await writeFile(join(dir, MANIFEST_FILE), JSON.stringify(manifest));
    // The package now lives in the new directory: install from there, which updates the installed one.
    const { plan, package: updated } = await a.service().install({ source: `file:${dir}` });
    expect(actions(plan)['module:team-card']).toBe(PackageAction.Delete);
    expect(actions(plan)['module:orders']).toBe(PackageAction.Update);
    expect(updated.version).toBe('0.2.0');
    const slugs = (await a.opened.db.select().from(modules)).map((row) => row.slug);
    expect(slugs).toEqual(['demo-orders']);
    const placed = await a.opened.db.select().from(items).where(eq(items.pageSlug, 'demo-main'));
    expect(placed).toHaveLength(1);
    // The edit was overwritten with the package's source.
    expect((await a.opened.db.select().from(modules))[0]?.source).toContain('RecentOrders');
  });

  it('updates from where it was installed', async () => {
    const { plan } = await a.service().update({ name: 'demo' });
    expect(new Set(Object.values(actions(plan)))).toEqual(new Set([PackageAction.Unchanged]));
  });

  it("sets a page's layout, and puts back a layout changed here", async () => {
    const dir = join(workDir, 'demo');
    const manifest = JSON.parse(await readFile(join(dir, MANIFEST_FILE), 'utf-8'));
    manifest.pages[0].layout = PageLayout.Tabs;
    await writeFile(join(dir, MANIFEST_FILE), JSON.stringify(manifest));
    const layoutOf = async () => (await a.opened.db.select().from(pages).where(eq(pages.slug, 'demo-main')))[0]?.layout;
    const { plan } = await a.service().update({ name: 'demo' });
    expect(actions(plan)['page:main']).toBe(PackageAction.Update);
    expect(plan.pages[0]?.layout).toBe(PageLayout.Tabs);
    expect(await layoutOf()).toBe(PageLayout.Tabs);
    await a.opened.db.update(pages).set({ layout: PageLayout.Grid }).where(eq(pages.slug, 'demo-main'));
    const replan = await a.service().plan({ source: 'demo' });
    expect(actions(replan)['page:main']).toBe(PackageAction.Update);
    await a.service().update({ name: 'demo' });
    expect(await layoutOf()).toBe(PageLayout.Tabs);
  });
});

describe('exporting', () => {
  it('exports modules, a concept and a page, and installs them into a fresh database', async () => {
    const service = a.service();
    // Put the full demo back, so the export has both modules, the graph and the concept.
    await service.install({ source: SOURCE, bindings: BINDINGS });
    const [concept] = await a.opened.db.select().from(concepts);
    const asGrid = await service.export({ name: 'copy', pages: ['demo-main'] });
    expect(asGrid.manifest.pages?.[0]).not.toHaveProperty('layout');
    await a.opened.db.update(pages).set({ layout: PageLayout.Tabs }).where(eq(pages.slug, 'demo-main'));
    const exported = await service.export({ name: 'copy', pages: ['demo-main'], concepts: [concept?.id ?? ''] });
    expect(exported.manifest.pages?.[0]?.layout).toBe(PageLayout.Tabs);
    expect(Object.keys(exported.manifest.slots).sort()).toEqual(['billing', 'directory', 'shop']);
    expect(exported.manifest.slots.directory?.suggest?.name).toBe('dir-api');
    expect(exported.manifest.graphs).toEqual([
      { key: 'teams', slots: expect.arrayContaining(['billing', 'directory']) },
    ]);
    expect(exported.files.map((file) => file.path).sort()).toEqual([
      'concepts/team.json',
      'modules/orders.tsx',
      'modules/team-card.tsx',
      'symphony-package.json',
    ]);
    expect(exported.archive.length).toBeGreaterThan(0);

    const b = await openInstance();
    try {
      const fromExport: PackageFetcher = {
        fetch: async () => ({
          files: new Map(exported.files.map((file) => [file.path, file.content])),
          ref: null,
          commit: null,
        }),
      };
      const { plan } = await b.service(fromExport).install({ source: 'file:/exported', bindings: BINDINGS });
      expect(plan.problems).toEqual([]);
      const [page] = await b.opened.db.select().from(pages).where(eq(pages.slug, 'copy-main'));
      expect(page).toMatchObject({ title: 'Demo', layout: PageLayout.Tabs });
      const placed = await b.opened.db.select().from(items).where(eq(items.pageSlug, 'copy-main'));
      const names = await Promise.all(
        placed.map(
          async (item) => (await b.opened.db.select().from(modules).where(eq(modules.id, item.moduleId)))[0]?.name,
        ),
      );
      expect(names).toEqual(['Recent orders', 'Team card']);
      expect((await b.opened.db.select().from(modules)).every((row) => row.status === 'READY')).toBe(true);
      expect((await b.opened.db.select().from(concepts))[0]?.name).toBe('Team');
    } finally {
      await b.opened.close();
    }
  });
});

describe('uninstalling', () => {
  it('removes everything the package made', async () => {
    expect(await a.service().uninstall('demo')).toBe(true);
    expect(await counts(a.opened.db)).toEqual({ packages: 0, graphs: 0, concepts: 0, modules: 0, pages: 0, items: 0 });
    expect(a.graphEvents.at(-1)).toMatchObject({ change: 'removed', name: 'demo-teams' });
    expect(await a.service().uninstall('demo')).toBe(false);
  });

  it('clears the wiring overrides set for the graphs it removes', async () => {
    await a.service().install({ source: SOURCE, bindings: BINDINGS });
    const unifiedOverride = { graphId: null, source: 'demo-teams', override: { upstream: 'demo-teams' } };
    await a.opened.db.insert(wiringOverrides).values(unifiedOverride);
    expect(await a.service().uninstall('demo')).toBe(true);
    expect(await a.opened.db.select().from(wiringOverrides)).toEqual([]);
  });
});

describe('wiring', () => {
  /** The demo's directory renamed apart, and its concept subgraph's Team merge key left out. */
  const WIRING: ManifestWiring[] = [
    { graph: 'teams', source: 'directory', override: { renames: { types: { Team: 'DirectoryTeam' } } } },
    { graph: 'teams', source: 'concepts', override: { removeMergeKeys: ['Team'] } },
  ];

  /**
   * Writes the demo, with the wiring given, to a directory of its own.
   *
   * @param name - The directory's name under the work directory.
   * @param wiring - The manifest's wiring.
   * @returns Its source, `file:<dir>`.
   */
  const demoWith = async (name: string, wiring: ManifestWiring[]): Promise<string> => {
    const dir = join(workDir, name);
    await cp(DEMO_DIR, dir, { recursive: true });
    const manifest = JSON.parse(await readFile(join(dir, MANIFEST_FILE), 'utf-8'));
    manifest.wiring = wiring;
    await writeFile(join(dir, MANIFEST_FILE), JSON.stringify(manifest));
    return `file:${dir}`;
  };

  /**
   * Reads every override, with its source and owner key.
   *
   * @param db - The database.
   * @returns `[source, packageKey, override]` each, by source.
   */
  const overrides = async (db: Database) =>
    (await db.select().from(wiringOverrides).orderBy(asc(wiringOverrides.source))).map((row) => [
      row.source,
      row.packageKey,
      row.override,
    ]);

  it('installs the overrides a package carries, each source named by its bound upstream', async () => {
    const source = await demoWith('wired', WIRING);
    const before = a.conceptChanges.length;
    const { plan } = await a.service().install({ source, bindings: BINDINGS });
    expect(plan.problems).toEqual([]);
    expect(actions(plan)).toMatchObject({
      'wiring:teams/directory': PackageAction.Create,
      'wiring:teams/concepts': PackageAction.Create,
    });
    expect(plan.wiring.map((one) => one.name)).toEqual(['dir-api in demo-teams', 'symphony_concepts in demo-teams']);
    expect(await overrides(a.opened.db)).toEqual([
      ['dir-api', 'teams/directory', { upstream: 'dir-api', renames: { types: { Team: 'DirectoryTeam' } } }],
      ['symphony_concepts', 'teams/concepts', { upstream: 'symphony_concepts', removeMergeKeys: ['Team'] }],
    ]);
    const reasons = a.conceptChanges.slice(before).map((change) => change.reason);
    expect(reasons).toContain('wiring override for dir-api set by package demo');
    // Installed again, nothing changes.
    const again = await a.service().plan({ source: 'demo' });
    expect(again.wiring.map((one) => one.action)).toEqual([PackageAction.Unchanged, PackageAction.Unchanged]);
  });

  it('updates an override it changed and removes one its new version dropped', async () => {
    const changed: ManifestWiring[] = [
      { graph: 'teams', source: 'directory', override: { renames: { types: { Team: 'OrgTeam' } } } },
    ];
    const graphId = (await a.opened.db.select().from(graphs))[0]?.id;
    const before = a.conceptChanges.length;
    const { plan } = await a.service().install({ source: await demoWith('rewired', changed) });
    expect(actions(plan)).toMatchObject({
      'wiring:teams/directory': PackageAction.Update,
      'wiring:teams/concepts': PackageAction.Delete,
    });
    expect(await overrides(a.opened.db)).toEqual([
      ['dir-api', 'teams/directory', { upstream: 'dir-api', renames: { types: { Team: 'OrgTeam' } } }],
    ]);
    expect(a.conceptChanges.slice(before)).toContainEqual({
      scope: graphId,
      reason: 'wiring override for symphony_concepts cleared',
    });
  });

  it('takes over an override set by hand on a source its wiring names, and keeps one on another source', async () => {
    const [graph] = await a.opened.db.select().from(graphs);
    await a.opened.db
      .insert(wiringOverrides)
      .values({ graphId: graph?.id ?? null, source: 'symphony_concepts', override: { upstream: 'symphony_concepts' } });
    await a.opened.db
      .insert(wiringOverrides)
      .values({ graphId: graph?.id ?? null, source: 'billing-api', override: { upstream: 'billing-api' } });
    const { plan } = await a.service().install({ source: await demoWith('wired-again', WIRING) });
    expect(actions(plan)['wiring:teams/concepts']).toBe(PackageAction.Update);
    expect((await overrides(a.opened.db)).map(([source, key]) => [source, key])).toEqual([
      ['billing-api', null],
      ['dir-api', 'teams/directory'],
      ['symphony_concepts', 'teams/concepts'],
    ]);
  });

  it('exports a graph with its overrides, which install into another instance by its own upstream names', async () => {
    const [concept] = await a.opened.db.select().from(concepts);
    const exported = await a.service().export({ name: 'copy', pages: ['demo-main'], concepts: [concept?.id ?? ''] });
    expect(exported.manifest.wiring).toEqual([
      { graph: 'teams', source: 'billing', override: {} },
      { graph: 'teams', source: 'directory', override: { renames: { types: { Team: 'DirectoryTeam' } } } },
      { graph: 'teams', source: 'concepts', override: { removeMergeKeys: ['Team'] } },
    ]);
    const b = await openInstance();
    try {
      await b.upstreams.add({ name: 'people', url: 'http://directory.test/graphql', headers: [] });
      const fromExport: PackageFetcher = {
        fetch: async () => ({
          files: new Map(exported.files.map((file) => [file.path, file.content])),
          ref: null,
          commit: null,
        }),
      };
      const bindings = { directory: 'people', billing: 'billing-api' };
      const { plan } = await b.service(fromExport).install({ source: 'file:/exported', bindings });
      expect(plan.problems).toEqual([]);
      expect((await overrides(b.opened.db)).map(([source, key]) => [source, key])).toEqual([
        ['billing-api', 'teams/billing'],
        ['people', 'teams/directory'],
        ['symphony_concepts', 'teams/concepts'],
      ]);
    } finally {
      await b.opened.close();
    }
  });

  it('removes its overrides when uninstalled', async () => {
    expect(await a.service().uninstall('demo')).toBe(true);
    expect(await overrides(a.opened.db)).toEqual([]);
  });
});
