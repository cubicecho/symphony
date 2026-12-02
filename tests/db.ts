// One in-memory database per test file: opened and migrated in beforeAll, closed in afterAll.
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
