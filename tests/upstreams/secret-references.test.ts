// A header's `${env:…}` reference must not read Symphony's own settings: anyone who can add an upstream chooses
// where its headers go.
import { ErrorCode } from '../../server/core/errors.ts';
import type { UpstreamService } from '../../server/core/services.ts';
import type { OpenedDatabase } from '../../server/db/client.ts';
import { upstreams } from '../../server/db/schema.ts';
import { createSecretResolver } from '../../server/upstreams/secrets.ts';
import { createUpstreamService } from '../../server/upstreams/upstream-service.ts';
import { openTestDatabase } from '../db.ts';
import { type RecordingFetch, recordingFetch, urlsCarrying } from '../fixtures/recording-fetch.ts';
import { FIXTURE_URL, fixtureFetch } from '../fixtures/upstream.ts';

const SECRET_KEY = 'symphony-own-secret-key-value';
const MCP_KEY = 'symphony-own-mcp-key-value';
const SHOP_TOKEN = 'shop-token-value';
const DATABASE_URL = 'postgres://symphony:db-password@localhost/symphony';
const ENV = {
  SYMPHONY_SECRET_KEY: SECRET_KEY,
  SYMPHONY_MCP_KEY: MCP_KEY,
  DATABASE_URL,
  SYMPHONY_SHOP_TOKEN: SHOP_TOKEN,
  SYMPHONY_UPSTREAM_SHOP_TOKEN: SHOP_TOKEN,
};
/** A host the caller runs, which answers like any GraphQL API. */
const CALLER_URL = 'http://caller.test/graphql';

let opened: OpenedDatabase;
let recorder: RecordingFetch;
let service: UpstreamService;

beforeAll(async () => {
  opened = await openTestDatabase();
  recorder = recordingFetch(fixtureFetch());
  service = createUpstreamService({ db: opened.db, fetch: recorder.fetch, env: ENV });
});
afterAll(() => opened.close());

describe("a header reference to Symphony's own settings", () => {
  it.each([
    ['SYMPHONY_SECRET_KEY', SECRET_KEY],
    ['SYMPHONY_MCP_KEY', MCP_KEY],
    ['DATABASE_URL', DATABASE_URL],
  ])('is refused for %s, and the value never leaves', async (name, value) => {
    const headers = [{ name: 'x', value: `\${env:${name}}` }];
    const adding = service.add({ name: `grab-${name}`, url: CALLER_URL, headers });
    const refusal = await adding.then(() => null).catch((error: unknown) => error);
    expect(urlsCarrying(recorder.sent, value)).toEqual([]);
    expect(refusal).toMatchObject({ extensions: { code: ErrorCode.BadUserInput } });
  });

  it.each(['SYMPHONY_', ''])('is refused by name even when the prefix is %j', (prefix) => {
    const secrets = createSecretResolver(ENV, prefix);
    expect(() => secrets.resolve('${env:SYMPHONY_SECRET_KEY}')).toThrow(/one of Symphony's own settings/);
    expect(() => secrets.resolve('${env:SYMPHONY_MCP_KEY}')).toThrow(/one of Symphony's own settings/);
    expect(secrets.resolve('${env:SYMPHONY_SHOP_TOKEN}')).toBe(SHOP_TOKEN);
  });
});

describe('header references', () => {
  it('resolve a variable named SYMPHONY_UPSTREAM_…', async () => {
    const headers = [{ name: 'authorization', value: 'Bearer ${env:SYMPHONY_UPSTREAM_SHOP_TOKEN}' }];
    const upstream = await service.add({ name: 'shop', url: FIXTURE_URL, headers });
    expect(upstream.schema).not.toBeNull();
    expect(urlsCarrying(recorder.sent, SHOP_TOKEN)).toContain(FIXTURE_URL);
  });

  it('refuse an old SYMPHONY_… name on save, saying what to rename it to', async () => {
    const headers = [{ name: 'authorization', value: 'Bearer ${env:SYMPHONY_SHOP_TOKEN}' }];
    await expect(service.add({ name: 'old-shop', url: FIXTURE_URL, headers })).rejects.toThrow(
      'Rename the variable to SYMPHONY_UPSTREAM_SHOP_TOKEN and write the reference as ${env:SYMPHONY_UPSTREAM_SHOP_TOKEN}.',
    );
  });

  it('stop resolving an old SYMPHONY_… name already stored, saying what to rename it to', async () => {
    const headers = [{ name: 'authorization', value: 'Bearer ${env:SYMPHONY_SHOP_TOKEN}' }];
    await opened.db.insert(upstreams).values({ name: 'stored-shop', url: FIXTURE_URL, headers });
    await expect(service.refresh('stored-shop')).rejects.toThrow(/Rename the variable to SYMPHONY_UPSTREAM_SHOP_TOKEN/);
  });
});
