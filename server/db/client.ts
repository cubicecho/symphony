// The Postgres Symphony keeps upstreams, modules, pages, graphs and concepts in.
import { fileURLToPath } from 'node:url';
import { connectionOptions } from '@cubicecho/server-kit/db';
import type { PgAsyncDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { POOL_DEFAULTS } from '../core/defaults.ts';

/** Where the generated migrations are, committed beside the server. */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../drizzle', import.meta.url));

/** A Drizzle client: what the stores take. Tests pass one over PGlite. */
export type Database = PgAsyncDatabase<PgQueryResultHKT>;

/** An open database, with what its driver needs to set it up and let it go. */
export interface OpenedDatabase {
  db: Database;
  /** Applies the committed migrations. */
  migrate(): Promise<void>;
  /** Closes it at shutdown, after the server has drained. */
  close(): Promise<void>;
}

/**
 * Opens Postgres. Nothing connects until the first query.
 *
 * @param url - A postgres:// URL.
 * @param isProduction - Whether to force TLS to a host that is not private.
 * @returns The opened database.
 */
export function openDatabase(url: string, isProduction: boolean): OpenedDatabase {
  const db = drizzle({ connection: { url, ...connectionOptions(url, isProduction) } });
  return {
    db,
    migrate: async () => {
      await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
    },
    close: () => db.$client.end({ timeout: POOL_DEFAULTS.closeTimeoutSeconds }),
  };
}
