// The packages migration gives every stored module a slug and every module upstream an alias, from what is already
// there.
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SLUG_PATTERN } from '../../server/core/consts.ts';
import { MODULE_DEFAULTS } from '../../server/core/defaults.ts';
import { slugOf } from '../../server/core/slug.ts';
import { MIGRATIONS_FOLDER } from '../../server/db/client.ts';
import { UNIFIED_UPSTREAM_ID } from '../../server/gateway/unified-names.ts';
import { migrationsBefore } from '../db.ts';

/** The migration under test: everything before it is applied first, then rows are written, then the rest. */
const MIGRATION = '20261208025905_packages';
const UPSTREAM_ID = '7b0c1d2e-3f40-4a51-8b62-9c7d8e9fa0b1';
const GRAPH_ID = '0193a000-0000-7000-8000-0000000000a1';
const MISSING_ID = '0193a000-0000-7000-8000-0000000000ff';
/** How many characters of a module's id the migration adds to a slug that is taken. */
const ID_SUFFIX_CHARS = 12;
/** A name as long as a module's name may be, so its slug is as long as a slug may be. */
const LONG_NAME = 'a'.repeat(MODULE_DEFAULTS.maxNameChars);

/** The stored modules, oldest first: the oldest of those with the same slug keeps it. */
const MODULES = [
  { id: '0193a000-0000-7000-8000-000000000001', name: 'Recent Orders' },
  { id: '0193a000-0000-7000-8000-000000000002', name: 'recent orders!' },
  { id: '0193a000-0000-7000-8000-000000000003', name: '  Recent -- Orders  ' },
  { id: '0193a000-0000-7000-8000-000000000004', name: '!!!' },
  { id: '0193a000-0000-7000-8000-000000000005', name: '' },
  { id: '0193a000-0000-7000-8000-000000000006', name: '日本語' },
  { id: '0193a000-0000-7000-8000-000000000007', name: 'Café Ünïcode' },
  { id: '0193a000-0000-7000-8000-000000000008', name: LONG_NAME },
  { id: '0193a000-0000-7000-8000-000000000009', name: `${'a'.repeat(66)}-b` },
  { id: '0193a000-0000-7000-8000-00000000000a', name: `${'a'.repeat(66)}-b!` },
  { id: '0193a000-0000-7000-8000-00000000000b', name: LONG_NAME },
] as const;

/**
 * The slug a module that lost its own to an older one is given.
 *
 * @param base - The slug it would have had.
 * @param id - The module's id.
 * @returns The base, cut so the whole stays within the longest slug, and the end of the id.
 */
function suffixed(base: string, id: string): string {
  const room = MODULE_DEFAULTS.maxSlugChars - ID_SUFFIX_CHARS - 1;
  return `${base.slice(0, room).replace(/-+$/, '')}-${id.slice(-ID_SUFFIX_CHARS)}`;
}

let client: PGlite;
let db: ReturnType<typeof drizzle>;
let earlier: Awaited<ReturnType<typeof migrationsBefore>>;

beforeAll(async () => {
  earlier = await migrationsBefore(MIGRATION);
  client = new PGlite();
  db = drizzle({ client });
  await migrate(db, { migrationsFolder: earlier.folder });

  await db.execute(sql`insert into upstreams (id, name, url) values (${UPSTREAM_ID}, 'Shop API', 'http://x.test')`);
  await db.execute(sql`insert into graphs (id, name) values (${GRAPH_ID}, 'sales')`);
  for (const [position, { id, name }] of MODULES.entries()) {
    await db.execute(sql`
      insert into modules (id, name, source, status, created_at)
      values (${id}, ${name}, 'x', 'READY', timestamptz '2026-01-01' + make_interval(secs => ${position}))
    `);
  }
  const [first, second] = MODULES;
  await db.execute(sql`
    insert into module_upstreams (module_id, upstream_id, position) values
      (${first.id}, ${UPSTREAM_ID}, 0), (${first.id}, ${GRAPH_ID}, 1),
      (${first.id}, ${UNIFIED_UPSTREAM_ID}, 2), (${first.id}, ${MISSING_ID}, 3),
      (${second.id}, ${UNIFIED_UPSTREAM_ID}, 0)
  `);

  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
});
afterAll(async () => {
  await client.close();
  await earlier.remove();
});

describe('the packages migration', () => {
  it('gives each module the slug of its name, and the end of its id when an older module has that slug', async () => {
    const stored = await db.execute<{ id: string; slug: string }>(sql`select id, slug from modules`);
    const slugs = new Map(stored.rows.map((row) => [row.id, row.slug]));
    const long = slugOf(LONG_NAME, 'module');
    const [orders, ordersBang, ordersSpaced, bangs, empty, japanese, cafe, longOne, cut, cutBang, longTwo] = MODULES;

    expect(Object.fromEntries(slugs)).toEqual({
      [orders.id]: 'recent-orders',
      [ordersBang.id]: suffixed('recent-orders', ordersBang.id),
      [ordersSpaced.id]: suffixed('recent-orders', ordersSpaced.id),
      [bangs.id]: 'module',
      [empty.id]: suffixed('module', empty.id),
      [japanese.id]: suffixed('module', japanese.id),
      [cafe.id]: 'cafe-u-ni-code',
      [longOne.id]: long,
      [cut.id]: `${'a'.repeat(66)}-b`,
      [cutBang.id]: suffixed(`${'a'.repeat(66)}-b`, cutBang.id),
      [longTwo.id]: suffixed(long, longTwo.id),
    });
  });

  it('keeps the slug of the oldest module as the app would make it', async () => {
    const stored = await db.execute<{ id: string; slug: string }>(sql`select id, slug from modules`);
    const slugs = new Map(stored.rows.map((row) => [row.id, row.slug]));
    const [orders, , , bangs, , , cafe, longOne] = MODULES;

    for (const { id, name } of [orders, bangs, cafe, longOne]) {
      expect(slugs.get(id)).toBe(slugOf(name, 'module'));
    }
  });

  it('leaves every slug unique, and one a module could be saved with', async () => {
    const stored = await db.execute<{ slug: string }>(sql`select slug from modules`);
    const slugs = stored.rows.map((row) => row.slug);

    expect(new Set(slugs).size).toBe(MODULES.length);
    for (const slug of slugs) {
      expect(slug).toMatch(SLUG_PATTERN);
      expect(slug.length).toBeLessThanOrEqual(MODULE_DEFAULTS.maxSlugChars);
    }
  });

  it('calls each module upstream by its upstream’s or graph’s name, "unified", or else its id', async () => {
    const stored = await db.execute<{ module_id: string; position: number; alias: string }>(sql`
      select module_id, position, alias from module_upstreams order by module_id, position
    `);
    const [first, second] = MODULES;

    expect(stored.rows).toEqual([
      { module_id: first.id, position: 0, alias: 'Shop API' },
      { module_id: first.id, position: 1, alias: 'sales' },
      { module_id: first.id, position: 2, alias: 'unified' },
      { module_id: first.id, position: 3, alias: MISSING_ID },
      { module_id: second.id, position: 0, alias: 'unified' },
    ]);
  });
});
