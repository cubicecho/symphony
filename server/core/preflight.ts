// Runs before anything else at boot, and exits with a sentence when the configuration can't work.
import { existsSync } from 'node:fs';
import path from 'node:path';

import { errorMessage } from '@cubicecho/server-kit/graphql';
import { databaseUrl, dbConnectTimeoutMs, lanAdvertise, POSTGRES_URL, port, subscriptionSettings } from './config.ts';

const MAX_PORT = 65_535;
/** Present when Symphony 2 kept its data in PGlite here. */
const LEGACY_PGLITE_MARKER = path.join(process.env.DATA_DIR || 'data', 'pg', 'PG_VERSION');

/**
 * Finds what is wrong with the environment.
 *
 * @returns One sentence per problem.
 */
function problems(): string[] {
  const found: string[] = [];
  try {
    const value = port();
    const isValid = value > 0 && value <= MAX_PORT;
    if (isValid === false) {
      found.push(`PORT must be between 1 and ${MAX_PORT}.`);
    }
    dbConnectTimeoutMs();
  } catch (error) {
    found.push(errorMessage(error));
  }
  try {
    lanAdvertise();
  } catch (error) {
    found.push(`LAN_ADVERTISE: ${errorMessage(error)}`);
  }
  try {
    subscriptionSettings();
  } catch (error) {
    found.push(errorMessage(error));
  }
  const url = databaseUrl();
  const isPostgres = POSTGRES_URL.test(url);
  if (isPostgres === false) {
    found.push('DATABASE_URL must be a postgres:// URL. Copy .env.example to .env, then run `npm run db:up`.');
    const hasPgliteData = existsSync(LEGACY_PGLITE_MARKER);
    if (hasPgliteData) {
      found.push('This instance has data from the built-in database of Symphony 2. See "Upgrading" in the README.');
    }
  }
  return found;
}

const found = problems();
if (found.length > 0) {
  for (const problem of found) {
    console.error(`[config] ${problem}`);
  }
  process.exit(1);
}
