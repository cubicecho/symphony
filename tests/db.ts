// One in-memory database per test file: opened and migrated in beforeAll, closed in afterAll.
import { cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { MIGRATIONS_FOLDER, type OpenedDatabase } from '../server/db/client.ts';

/**
 * Opens a fresh, migrated in-memory database.
 *
 * @returns The opened database; close it when the file is done.
 */
export async function openTestDatabase(): Promise<OpenedDatabase> {
  const client = new PGlite('memory://');
  const db = drizzle({ client });
  const opened: OpenedDatabase = {
    db,
    migrate: async () => {
      await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
    },
    close: () => client.close(),
  };
  await opened.migrate();
  return opened;
}

/** A copy of the migrations older than one, for a test that writes rows before that one runs. */
export interface EarlierMigrations {
  /** The folder holding the copies, to pass to `migrate`. */
  folder: string;
  /** Deletes the folder. */
  remove: () => Promise<void>;
}

/**
 * Copies the committed migrations older than one into a temporary folder.
 *
 * @param migration - The migration's folder name, such as `20261208025905_packages`.
 * @returns The folder, and its removal.
 */
export async function migrationsBefore(migration: string): Promise<EarlierMigrations> {
  const folder = await mkdtemp(path.join(tmpdir(), 'symphony-migrations-'));
  const older = (await readdir(MIGRATIONS_FOLDER)).filter((name) => name < migration);
  await Promise.all(
    older.map((name) => cp(path.join(MIGRATIONS_FOLDER, name), path.join(folder, name), { recursive: true })),
  );
  return { folder, remove: () => rm(folder, { recursive: true, force: true }) };
}
