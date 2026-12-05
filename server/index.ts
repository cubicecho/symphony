// Boot only. Preflight is the first import: it exits with a sentence when the configuration is unusable.
import './core/preflight.ts';
import { DatabaseBootError, prepareDatabase } from '@cubicecho/server-kit/db';
import { createLanAdvertiser } from '@cubicecho/server-kit/discovery';
import { stopOnSignals } from '@cubicecho/server-kit/http';
import {
  databaseUrl,
  dbConnectTimeoutMs,
  host,
  isProduction,
  lanAdvertise,
  mcpKey,
  port,
  version,
} from './core/config.ts';
import { openDatabase } from './db/client.ts';
import { lanAnnouncement } from './discovery/endpoints.ts';
import { createApp, WEB_DIST } from './http/app.ts';
import { MIN_SECRET_KEY_CHARS, SECRET_KEY_ENV, secretBoxOf } from './upstreams/secret-box.ts';

const opened = openDatabase(databaseUrl(), isProduction());
// Before migrating, so a server that is too old is refused with nothing changed.
try {
  await prepareDatabase(opened.db, {
    url: databaseUrl(),
    isProduction: isProduction(),
    connectTimeoutMs: dbConnectTimeoutMs(),
  });
} catch (error) {
  if (error instanceof DatabaseBootError) {
    console.error(`[db] ${error.message}`);
    process.exit(1);
  }
  throw error;
}
await opened.migrate();

const key = mcpKey();
const { app, gateways, streams, lanUpstreams, mcp } = createApp({
  db: opened.db,
  mcpKey: key,
  dist: WEB_DIST,
});
// Off unless LAN_ADVERTISE=true. Announces /graphql and /mcp; a client that finds /mcp asks it what it is with
// server/discover.
const advertiser = createLanAdvertiser({
  isWanted: lanAdvertise,
  options: () => lanAnnouncement({ port: port() }),
  log: (message) => console.log(`[discovery] ${message}`),
});
const server = app.listen(port(), host(), () => {
  console.log(`[server] symphony ${version()} ready at http://${host()}:${port()}`);
  if (key === '') {
    console.warn('[mcp] SYMPHONY_MCP_KEY is not set, so /mcp refuses every call. Set it in .env to let agents in.');
  }
  if (secretBoxOf(process.env) === null) {
    console.warn(
      `[upstreams] ${SECRET_KEY_ENV} is unset (or under ${MIN_SECRET_KEY_CHARS} characters), so no secret header can be stored or sent.`,
    );
  }
  // After listen, so a client that finds the announcement can already reach the server.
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
    await mcp.close();
    await gateways.dispose();
    await opened.close();
  },
});
