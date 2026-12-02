// Dumps the PGlite database Symphony 2 and older kept in DATA_DIR/pg, to load into Postgres (README, "Upgrading").
// Usage: node scripts/dump-pglite.ts data/pg > symphony.sql
import { existsSync } from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { pgDump } from '@electric-sql/pglite-tools/pg_dump';

const [folder = ''] = process.argv.slice(2);
const isDatabase = existsSync(path.join(folder, 'PG_VERSION'));
if (isDatabase === false) {
  console.error(`No PGlite database at "${folder}". Usage: node scripts/dump-pglite.ts <DATA_DIR>/pg > symphony.sql`);
  process.exit(1);
}
const client = await PGlite.create(folder);
const dump = await pgDump({ pg: client });
process.stdout.write(await dump.text());
await client.close();
