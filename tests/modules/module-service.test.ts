// The module service over several upstreams: their order is kept, each document is checked against its own
// upstream under the alias the module calls it by, and a re-check of any one of them reaches every module that lists
// it. A save finds the module it updates by id or by slug.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MODULE_DEFAULTS } from '../../server/core/defaults.ts';
import { ErrorCode } from '../../server/core/errors.ts';
import {
  type ModuleRecord,
  type ModuleService,
  ModuleStatus,
  type Upstream,
  type UpstreamService,
} from '../../server/core/services.ts';
import type { OpenedDatabase } from '../../server/db/client.ts';
import { RUNTIME_IMPORTS } from '../../server/modules/allowlist.ts';
import { createModuleService } from '../../server/modules/module-service.ts';
import { openTestDatabase } from '../db.ts';
import { cachedUpstream, MEMO_SDL, MEMO_SDL_WITHOUT_RETITLE } from '../fixtures/memo-upstream.ts';
import { FIXTURE_SDL } from '../fixtures/upstream.ts';

/** A module reading the shop by default and retitling a memo through `gql.from`. */
const SOURCE = `import { gql, useMutation, useQuery } from 'symphony';

const ORDERS = gql\`query Orders { orders(first: 1) { id } }\`;
const RETITLE = gql.from('memos')\`mutation Retitle { retitleMemo(id: "m1", title: "x") { id } }\`;

export default function Both() {
  useQuery(ORDERS);
  useMutation(RETITLE);
  return null;
}
`;

/** The upstreams' ids: UUIDs, as the column holds. */
const SHOP_ID = '5a1f0c2d-6b3e-4c7f-8a90-b1c2d3e4f5a6';
const MEMOS_ID = '6b2a1d3e-7c4f-4d80-9ba1-c2d3e4f5a6b7';

/**
 * Builds a cached upstream with a UUID.
 *
 * @param id - Its id.
 * @param name - Its name.
 * @param sdl - Its schema.
 * @returns The upstream.
 */
function upstreamOf(id: string, name: string, sdl: string): Upstream {
  return { ...cachedUpstream(name, sdl), id };
}

/**
 * Reads a module's upstream ids.
 *
 * @param module - The module, or null.
 * @returns Its upstreams' ids, in order; undefined for no module.
 */
function idsOf(module: ModuleRecord | null): string[] | undefined {
  return module?.upstreams.map((upstream) => upstream.upstreamId);
}

let opened: OpenedDatabase;
let modules: ModuleService;
const known = new Map<string, Upstream>();

beforeAll(async () => {
  opened = await openTestDatabase();
  for (const upstream of [upstreamOf(SHOP_ID, 'shop', FIXTURE_SDL), upstreamOf(MEMOS_ID, 'memos', MEMO_SDL)]) {
    known.set(upstream.id, upstream);
  }
  const find = async (idOrName: string) =>
    [...known.values()].find((upstream) => upstream.id === idOrName || upstream.name === idOrName) ?? null;
  const upstreams: Pick<UpstreamService, 'find'> = { find };
  modules = createModuleService({
    db: opened.db,
    upstreams: upstreams as UpstreamService,
    allowedImports: async () => new Set(RUNTIME_IMPORTS),
  });
});
afterAll(() => opened.close());

describe('modules over several upstreams', () => {
  let moduleId = '';

  it('keeps the upstreams in the order given and checks each document against its own', async () => {
    const saved = await modules.save({ name: 'Both', upstreams: ['shop', 'memos'], source: SOURCE });
    expect(saved.compile.errors).toEqual([]);
    expect(idsOf(saved.module)).toEqual([SHOP_ID, MEMOS_ID]);
    expect(saved.module.slug).toBe('both');
    moduleId = saved.module.id;
    expect(idsOf(await modules.find(moduleId))).toEqual([SHOP_ID, MEMOS_ID]);
    expect((await modules.find(moduleId))?.upstreams.map((upstream) => upstream.alias)).toEqual(['shop', 'memos']);
  });

  it('fails a module whose default is the wrong upstream for its plain documents', async () => {
    const swapped = await modules.check(['memos', 'shop'], SOURCE.replace("gql.from('memos')", "gql.from('shop')"));
    expect(swapped.ok).toBe(false);
    expect(swapped.errors.map((error) => error.message).join('\n')).toMatch(/orders/);
  });

  it('replaces the list on a resave', async () => {
    const plain = SOURCE.replace(/const RETITLE[^\n]*\n/, '').replace('  useMutation(RETITLE);\n', '');
    const saved = await modules.save({ id: moduleId, name: 'Both', upstreams: ['shop'], source: plain });
    expect(idsOf(saved.module)).toEqual([SHOP_ID]);
    const back = await modules.save({ id: moduleId, name: 'Both', upstreams: ['shop', 'memos'], source: SOURCE });
    expect(idsOf(back.module)).toEqual([SHOP_ID, MEMOS_ID]);
    expect((await modules.list()).map(idsOf)).toEqual([[SHOP_ID, MEMOS_ID]]);
  });

  it('re-checks a module through an upstream it lists second', async () => {
    known.set(MEMOS_ID, upstreamOf(MEMOS_ID, 'memos', MEMO_SDL_WITHOUT_RETITLE));
    expect(await modules.recheck('memos')).toBe(1);
    const failing = await modules.find(moduleId);
    expect(failing?.status).toBe(ModuleStatus.Failed);
    expect(failing?.errors[0]?.message).toMatch(/retitleMemo/);
    known.set(MEMOS_ID, upstreamOf(MEMOS_ID, 'memos', MEMO_SDL));
    expect(await modules.recheck('shop')).toBe(1);
    expect((await modules.find(moduleId))?.status).toBe(ModuleStatus.Ready);
  });

  it('refuses no upstreams, one listed twice, and an unknown one', async () => {
    const attempts = [
      { upstreams: [], code: ErrorCode.BadUserInput },
      { upstreams: ['shop', SHOP_ID], code: ErrorCode.BadUserInput },
      { upstreams: ['shop', 'nowhere'], code: ErrorCode.NotFound },
    ];
    for (const { upstreams, code } of attempts) {
      await expect(modules.save({ name: 'Bad', upstreams, source: SOURCE })).rejects.toMatchObject({
        extensions: { code },
      });
    }
  });
});

describe('upstream aliases', () => {
  /** The module's source, calling the memos upstream `notes`. */
  const ALIASED = SOURCE.replace("gql.from('memos')", "gql.from('notes')");
  const withNotes = ['shop', { upstream: 'memos', alias: 'notes' }];

  it("resolves gql.from against the module's aliases, not the upstreams' names", async () => {
    const saved = await modules.save({ name: 'Aliased', upstreams: withNotes, source: ALIASED });
    expect(saved.compile.errors).toEqual([]);
    expect(saved.module.upstreams).toEqual([
      { upstreamId: SHOP_ID, alias: 'shop' },
      { upstreamId: MEMOS_ID, alias: 'notes' },
    ]);
    const byName = await modules.check(withNotes, SOURCE);
    expect(byName.ok).toBe(false);
    expect(byName.errors[0]?.message).toMatch(/gql\.from\('memos'\).*"shop", "notes"/);
  });

  it('refuses an alias given twice, or one that is not written as a name', async () => {
    const attempts = [
      ['shop', { upstream: 'memos', alias: 'shop' }],
      ['shop', { upstream: 'memos', alias: '-notes' }],
    ];
    for (const upstreams of attempts) {
      await expect(modules.check(upstreams, ALIASED)).rejects.toMatchObject({
        extensions: { code: ErrorCode.BadUserInput },
      });
    }
  });

  it('keeps compiling a module under its stored aliases after an upstream is renamed', async () => {
    const renamed = { ...upstreamOf(MEMOS_ID, 'renamed memos', MEMO_SDL) };
    known.set(MEMOS_ID, renamed);
    try {
      expect(await modules.recheck('renamed memos')).toBe(0);
      const statuses = (await modules.list()).map((module) => module.status);
      expect(statuses.every((status) => status === ModuleStatus.Ready)).toBe(true);
    } finally {
      known.set(MEMOS_ID, upstreamOf(MEMOS_ID, 'memos', MEMO_SDL));
    }
  });
});

describe('module slugs', () => {
  const plain = SOURCE.replace(/const RETITLE[^\n]*\n/, '').replace('  useMutation(RETITLE);\n', '');

  it('makes a module with the slug given, and updates it when the slug is given again', async () => {
    const made = await modules.save({ slug: 'shop-orders', name: 'Orders', upstreams: ['shop'], source: plain });
    expect(made.module.slug).toBe('shop-orders');
    const updated = await modules.save({ slug: 'shop-orders', name: 'Orders 2', upstreams: ['shop'], source: plain });
    expect(updated.module.id).toBe(made.module.id);
    expect(updated.module.version).toBe(made.module.version + 1);
    expect(updated.module.name).toBe('Orders 2');
    const byId = await modules.save({
      id: made.module.id,
      slug: 'shop-orders',
      name: 'Orders',
      upstreams: ['shop'],
      source: plain,
    });
    expect(byId.module.version).toBe(updated.module.version + 1);
  });

  it("refuses a badly written slug, and one that is not the id's", async () => {
    const [orders] = (await modules.list()).filter((module) => module.slug === 'shop-orders');
    const attempts = [
      { slug: 'Shop Orders' },
      { slug: 'shop--orders' },
      { slug: 'x'.repeat(MODULE_DEFAULTS.maxSlugChars + 1) },
      { id: orders?.id, slug: 'both' },
    ];
    for (const attempt of attempts) {
      await expect(
        modules.save({ ...attempt, name: 'Orders', upstreams: ['shop'], source: plain }),
      ).rejects.toMatchObject({ extensions: { code: ErrorCode.BadUserInput } });
    }
  });
});
