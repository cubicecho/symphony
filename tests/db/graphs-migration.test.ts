// The migration that gave concepts a graph keeps what was stored: it all moves into one graph holding its upstreams.
import { cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/** The committed migrations. */
const MIGRATIONS = fileURLToPath(new URL('../../drizzle', import.meta.url));
/** What the migration under test is called; everything before it is applied first, then rows, then the rest. */
const MIGRATION_SUFFIX = '_graphs';

let earlier = '';

/**
 * Migrates up to the graphs migration, writes rows, then migrates the rest.
 *
 * @param write - Writes the rows.
 * @returns The migrated database, and its close.
 */
async function migrateOver(write: (db: ReturnType<typeof drizzle>) => Promise<void>) {
  const client = new PGlite();
  const db = drizzle({ client });
  await migrate(db, { migrationsFolder: earlier });
  await write(db);
  await migrate(db, { migrationsFolder: MIGRATIONS });
  return { db, close: () => client.close() };
}

beforeAll(async () => {
  earlier = await mkdtemp(path.join(tmpdir(), 'symphony-migrations-'));
  const all = await readdir(MIGRATIONS);
  const migration = all.find((name) => name.endsWith(MIGRATION_SUFFIX)) ?? '';
  await Promise.all(
    all
      .filter((name) => name < migration)
      .map((name) => cp(path.join(MIGRATIONS, name), path.join(earlier, name), { recursive: true })),
  );
});
afterAll(() => rm(earlier, { recursive: true, force: true }));

describe('the graphs migration', () => {
  it('moves concepts, proposals and their sources’ overrides into one graph, and leaves the rest', async () => {
    const { db, close } = await migrateOver(async (before) => {
      await before.execute(sql`
        insert into upstreams (name, url) values
          ('main', 'http://a.test'), ('billing', 'http://b.test'), ('clock', 'http://c.test')
      `);
      await before.execute(sql`
        insert into concepts (name, definition) values
          ('Team', '{"members":[{"upstream":"main"},{"upstream":"gone"}]}'), ('Odd', '{"members":"none"}')
      `);
      await before.execute(sql`
        insert into concept_proposals (name, definition, source) values ('Bill', '{"members":[{"upstream":"billing"}]}', 'user')
      `);
      await before.execute(sql`
        insert into wiring_overrides (source, override) values
          ('main', '{"upstream":"main"}'), ('symphony_concepts', '{"upstream":"symphony_concepts"}'),
          ('clock', '{"upstream":"clock"}')
      `);
    });
    // "main" is an upstream here, so the graph takes its other name.
    const graphs = await db.execute(sql`select name from graphs`);
    expect(graphs.rows).toEqual([{ name: 'main-concepts' }]);
    const members = await db.execute(sql`
      select u.name from graph_upstreams gu join upstreams u on u.id = gu.upstream_id order by u.name
    `);
    expect(members.rows).toEqual([{ name: 'billing' }, { name: 'main' }]);
    const homeless = await db.execute(sql`
      select name from concepts where graph_id <> (select id from graphs)
      union select name from concept_proposals where graph_id <> (select id from graphs)
    `);
    expect(homeless.rows).toEqual([]);
    const overrides = await db.execute(
      sql`select source, graph_id is not null as in_graph from wiring_overrides order by source`,
    );
    expect(overrides.rows).toEqual([
      { source: 'clock', in_graph: false },
      { source: 'main', in_graph: true },
      { source: 'symphony_concepts', in_graph: true },
    ]);
    await close();
  });

  it('makes no graph where there are no concepts', async () => {
    const { db, close } = await migrateOver(async (before) => {
      await before.execute(sql`insert into upstreams (name, url) values ('clock', 'http://c.test')`);
      await before.execute(
        sql`insert into wiring_overrides (source, override) values ('clock', '{"upstream":"clock"}')`,
      );
    });
    const graphs = await db.execute(sql`select name from graphs`);
    expect(graphs.rows).toEqual([]);
    const overrides = await db.execute(sql`select source, graph_id from wiring_overrides`);
    expect(overrides.rows).toEqual([{ source: 'clock', graph_id: null }]);
    await close();
  });
});
