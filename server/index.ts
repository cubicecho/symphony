// Boot only. Preflight is the first import: it exits with a sentence when the configuration is unusable.
import './core/preflight.ts';
import { hostname } from 'node:os';
import { createAdvertiser } from '@cubicecho/mcp-discovery/mdns';
import { errorMessage } from '@cubicecho/server-kit/graphql';
import { sql } from 'drizzle-orm';
import { databaseUrl, dataDir, dbConnectTimeoutMs, host, lanAdvertise, mcpKey, port, version } from './core/config.ts';
import { openDatabase } from './db/client.ts';
import { waitForDatabase } from './db/wait.ts';
import { createApp, WEB_DIST } from './http/app.ts';
import { stopOnSignals } from './http/shutdown.ts';

const opened = openDatabase({ databaseUrl: databaseUrl(), dataDir: dataDir() });
if (opened.isPostgres) {
  try {
    await waitForDatabase(opened.db, { connectTimeoutMs: dbConnectTimeoutMs() });
  } catch (error) {
    console.error(`[db] cannot reach Postgres at ${opened.location}: ${errorMessage(error)}`);
    process.exit(1);
  }
}
await opened.migrate();
console.log(`[db] ${opened.isPostgres ? 'Postgres' : 'PGlite'} at ${opened.location}`);

const key = mcpKey();
const { app, gateways, streams, lanUpstreams } = createApp({
  db: opened.db,
  mcpKey: key,
  checkDatabase: () => opened.db.execute(sql`select 1`),
  dist: WEB_DIST,
});
// Off unless LAN_ADVERTISE=true. The catalog and the card are served either way.
const advertiser = createAdvertiser({
  isWanted: lanAdvertise,
  options: () => ({ name: `Symphony on ${hostname()}`, port: port() }),
  log: (message) => console.log(`[discovery] ${message}`),
});
const server = app.listen(port(), host(), () => {
  console.log(`[server] symphony ${version()} ready at http://${host()}:${port()}`);
  if (key === '') {
    console.warn('[mcp] SYMPHONY_MCP_KEY is not set, so /mcp refuses every call. Set it in .env to let agents in.');
  }
  // After listen, so a router that finds the announcement can already read the catalog.
  void advertiser.sync();
  // Off unless LAN_DISCOVER=true. It shares the mDNS socket with the announcement above.
  void lanUpstreams.start();
});
// The first compositions run in the background; each graph, and the unified API, answers 503 until its own succeeds.
gateways.start();
// Open subscription streams keep their connections until the drain deadline, then close both sides.
stopOnSignals(server, {
  // First, so the goodbye goes out while the server can still answer.
  before: async () => {
    await advertiser.close();
    await lanUpstreams.stop();
  },
  cutOff: () => streams.closeAll(),
  after: async () => {
    await gateways.dispose();
    await opened.close();
  },
});
