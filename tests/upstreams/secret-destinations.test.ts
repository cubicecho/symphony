// A stored secret header goes only to the server it was saved for: not to a new URL an update gives the upstream, and
// not to wherever the upstream redirects.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ErrorCode } from '../../server/core/errors.ts';
import { UpstreamKind, type UpstreamService } from '../../server/core/services.ts';
import type { OpenedDatabase } from '../../server/db/client.ts';
import { createUpstreamService } from '../../server/upstreams/upstream-service.ts';
import { openTestDatabase } from '../db.ts';
import { BILLING_SPEC_URL, BILLING_URL, createBillingFixture } from '../fixtures/billing-service.ts';
import { type RecordingFetch, recordingFetch, urlsCarrying } from '../fixtures/recording-fetch.ts';
import { createFixtureUpstream, FIXTURE_URL, fixtureFetch } from '../fixtures/upstream.ts';

const TOKEN = 'saved-secret-token';
const ENV = { SYMPHONY_SECRET_KEY: 'a-test-secret-key-long-enough' };
const secretHeader = { name: 'x-api-key', value: TOKEN, secret: true };
const blankSecret = { name: 'x-api-key', value: '', secret: true };
/** A host the caller runs. */
const CALLER_URL = 'http://caller.test/graphql';
const ORDERS_QUERY = '{ orders(first: 1) { id } }';

let opened: OpenedDatabase;
let recorder: RecordingFetch;
let service: UpstreamService;

beforeAll(async () => {
  opened = await openTestDatabase();
  const graphql = fixtureFetch();
  const billing = createBillingFixture();
  recorder = recordingFetch((input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(BILLING_URL) ? billing.fetch(input, init) : graphql(input, init);
  });
  service = createUpstreamService({ db: opened.db, fetch: recorder.fetch, env: ENV });
});
afterAll(() => opened.close());

/**
 * The id of a stored upstream.
 *
 * @param name - Its name.
 * @returns Its id.
 */
async function idOf(name: string): Promise<string> {
  return (await service.find(name))?.id ?? '';
}

describe('an update that moves an upstream to another server', () => {
  it('refuses to keep a stored secret left blank, and the secret never reaches the new server', async () => {
    await service.add({ name: 'shop', url: FIXTURE_URL, headers: [secretHeader] });
    const moving = service.update(await idOf('shop'), { name: 'shop', url: CALLER_URL, headers: [blankSecret] });
    const refusal = await moving.then(() => null).catch((error: unknown) => error);
    await service.refresh('shop').catch(() => undefined);
    expect(urlsCarrying(recorder.sent, TOKEN)).not.toContain(CALLER_URL);
    expect(refusal).toMatchObject({
      extensions: { code: ErrorCode.BadUserInput },
      message: expect.stringMatching(/x-api-key .* type it again/),
    });
    expect((await service.find('shop'))?.url).toBe(FIXTURE_URL);
  });

  it('refuses the sealed value passed back, as a LAN upstream following its API sends it', async () => {
    const existing = await service.find('shop');
    const moving = service.update(existing?.id ?? '', {
      name: 'shop',
      url: CALLER_URL,
      headers: existing?.headers ?? [],
    });
    await expect(moving).rejects.toMatchObject({ extensions: { code: ErrorCode.BadUserInput } });
  });

  it.each([
    ['another port', 'http://fixture.test:8080/graphql'],
    ['another scheme', 'https://fixture.test/graphql'],
  ])('counts %s as another server', async (_label, url) => {
    const moving = service.update(await idOf('shop'), { name: 'shop', url, headers: [blankSecret] });
    await expect(moving).rejects.toMatchObject({ extensions: { code: ErrorCode.BadUserInput } });
  });

  it('sends the secret there when it is typed again in the same update', async () => {
    await service.update(await idOf('shop'), { name: 'shop', url: CALLER_URL, headers: [secretHeader] });
    await service.refresh('shop');
    expect(urlsCarrying(recorder.sent, TOKEN)).toContain(CALLER_URL);
  });

  it('keeps the stored secret when only the path changes', async () => {
    await service.update(await idOf('shop'), {
      name: 'shop',
      url: 'http://caller.test/v2/graphql',
      headers: [blankSecret],
    });
    await service.refresh('shop');
    expect(urlsCarrying(recorder.sent, TOKEN)).toContain('http://caller.test/v2/graphql');
  });

  it("refuses to keep a stored secret when an OpenAPI upstream's spec URL moves to another server", async () => {
    await service.add({
      name: 'billing',
      kind: UpstreamKind.OpenAPI,
      url: BILLING_URL,
      specUrl: BILLING_SPEC_URL,
      headers: [secretHeader],
    });
    const moving = service.update(await idOf('billing'), {
      name: 'billing',
      url: BILLING_URL,
      specUrl: 'http://caller.test/openapi.json',
      headers: [blankSecret],
    });
    const refusal = await moving.then(() => null).catch((error: unknown) => error);
    await service.refresh('billing').catch(() => undefined);
    expect(urlsCarrying(recorder.sent, TOKEN)).not.toContain('http://caller.test/openapi.json');
    expect(refusal).toMatchObject({ extensions: { code: ErrorCode.BadUserInput } });
  });
});

/**
 * Starts an HTTP server on a free local port.
 *
 * @param handler - Its request handler.
 * @returns The server and its origin.
 */
async function listen(handler: Parameters<typeof createServer>[1]): Promise<{ server: Server; origin: string }> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { server, origin: `http://127.0.0.1:${port}` };
}

describe('a redirect from an upstream, over real HTTP', () => {
  const callerSaw: string[] = [];
  let upstream: { server: Server; origin: string };
  let caller: { server: Server; origin: string };
  let real: UpstreamService;

  beforeAll(async () => {
    const yoga = createFixtureUpstream();
    caller = await listen((request, response) => {
      callerSaw.push(String(request.headers['x-api-key'] ?? ''));
      void yoga(request, response);
    });
    upstream = await listen((request, response) => {
      const target = request.url === '/moved' ? `${caller.origin}/graphql` : '/graphql';
      if (request.url === '/graphql') {
        void yoga(request, response);
        return;
      }
      response.writeHead(307, { location: target }).end();
    });
    // The global fetch, which is what follows redirects in production.
    real = createUpstreamService({ db: opened.db, env: ENV });
  });
  afterAll(async () => {
    await Promise.all([upstream, caller].map(({ server }) => new Promise((resolve) => server.close(resolve))));
  });

  it('is followed within the upstream origin, with the secret', async () => {
    const added = await real.add({ name: 'same-origin', url: `${upstream.origin}/old`, headers: [secretHeader] });
    expect(added.schema).not.toBeNull();
    expect((await real.execute('same-origin', { query: ORDERS_QUERY })).errors).toBeUndefined();
  });

  it('is refused to another origin, and the secret never reaches it', async () => {
    await real.add({ name: 'cross-origin', url: `${upstream.origin}/moved`, headers: [secretHeader] });
    const refusal = await real
      .refresh('cross-origin')
      .then(() => null)
      .catch((error: unknown) => error);
    expect(callerSaw).not.toContain(TOKEN);
    expect(String(refusal)).toMatch(/redirected to http:\/\/127\.0\.0\.1:\d+, another server/);
  });
});
