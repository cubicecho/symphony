import { eq } from 'drizzle-orm';
import { graphql } from 'graphql';
import { ErrorCode } from '../../server/core/errors.ts';
import type { UpstreamService } from '../../server/core/services.ts';
import type { OpenedDatabase } from '../../server/db/client.ts';
import { upstreams } from '../../server/db/schema.ts';
import { buildSchema } from '../../server/graphql/schema.ts';
import { createUpstreamService } from '../../server/upstreams/upstream-service.ts';
import { openTestDatabase } from '../db.ts';
import { FIXTURE_URL, fixtureFetch } from '../fixtures/upstream.ts';

const TOKEN = 'shop-token';
const SECRET_KEY = 'a-test-secret-key-long-enough';
const secretHeader = { name: 'authorization', value: `Bearer ${TOKEN}`, secret: true };

let opened: OpenedDatabase;
let service: UpstreamService;

/**
 * Builds a service over the shared database with another environment.
 *
 * @param env - Its environment.
 * @returns The service.
 */
function serviceWith(env: Record<string, string>): UpstreamService {
  return createUpstreamService({ db: opened.db, fetch: fixtureFetch({ token: TOKEN }), env });
}

beforeAll(async () => {
  opened = await openTestDatabase();
  service = serviceWith({ SYMPHONY_SECRET_KEY: SECRET_KEY });
});
afterAll(() => opened.close());

describe('secret headers', () => {
  it('stores the value sealed, and sends it opened', async () => {
    const upstream = await service.add({ name: 'shop', url: FIXTURE_URL, headers: [secretHeader] });
    expect(upstream.schema).not.toBeNull();
    const [row] = await opened.db.select().from(upstreams).where(eq(upstreams.name, 'shop'));
    const stored = row?.headers[0];
    expect(stored?.secret).toBe(true);
    expect(stored?.value).not.toContain(TOKEN);
    const body = await service.execute('shop', { query: '{ orders(first: 1) { id } }' });
    expect(body.errors).toBeUndefined();
  });

  it('never serves the value through the admin API', async () => {
    const result = await graphql({
      schema: buildSchema(),
      source: '{ upstreams { headers { name value secret valueSet } } }',
      contextValue: { upstreams: service },
    });
    expect(result.data).toEqual({
      upstreams: [{ headers: [{ name: 'authorization', value: '', secret: true, valueSet: true }] }],
    });
  });

  it('keeps the stored secret when an update leaves it blank', async () => {
    const existing = await service.find('shop');
    await service.update(existing?.id ?? '', {
      name: 'shop',
      url: FIXTURE_URL,
      headers: [{ name: 'authorization', value: '', secret: true }],
    });
    const body = await service.execute('shop', { query: '{ orders(first: 1) { id } }' });
    expect(body.errors).toBeUndefined();
  });

  it('keeps it when the stored headers are passed back, as a LAN upstream following its API does', async () => {
    const existing = await service.find('shop');
    await service.update(existing?.id ?? '', { name: 'shop', url: FIXTURE_URL, headers: existing?.headers ?? [] });
    expect(await service.refresh('shop')).toMatchObject({ name: 'shop' });
  });

  it('keeps the stored secret when saveUpstream repeats the upstream with the secret left blank', async () => {
    const result = await graphql({
      schema: buildSchema(),
      source:
        'mutation($input: SaveUpstreamInput!) { saveUpstream(input: $input) { name headers { name value secret valueSet } } }',
      variableValues: {
        input: { name: 'shop', url: FIXTURE_URL, headers: [{ name: 'authorization', value: '', secret: true }] },
      },
      contextValue: { upstreams: service },
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      saveUpstream: { name: 'shop', headers: [{ name: 'authorization', value: '', secret: true, valueSet: true }] },
    });
    expect(await service.list()).toHaveLength(1);
    const body = await service.execute('shop', { query: '{ orders(first: 1) { id } }' });
    expect(body.errors).toBeUndefined();
  });

  it('refuses a new secret with no value', async () => {
    await expect(
      service.add({ name: 'blank', url: FIXTURE_URL, headers: [{ name: 'authorization', secret: true }] }),
    ).rejects.toMatchObject({
      extensions: { code: ErrorCode.BadUserInput },
      message: expect.stringMatching(/needs a value/),
    });
  });

  it('refuses to store a secret without SYMPHONY_SECRET_KEY', async () => {
    await expect(
      serviceWith({}).add({ name: 'keyless', url: FIXTURE_URL, headers: [secretHeader] }),
    ).rejects.toMatchObject({
      extensions: { code: ErrorCode.BadUserInput },
      message: expect.stringMatching(/Set SYMPHONY_SECRET_KEY/),
    });
  });

  it('says which header it can not read under another key, without its value', async () => {
    await expect(serviceWith({ SYMPHONY_SECRET_KEY: 'another-key-long-enough-too' }).refresh('shop')).rejects.toThrow(
      /secret header authorization can't be read: The value was sealed with another SYMPHONY_SECRET_KEY/,
    );
    await expect(serviceWith({}).refresh('shop')).rejects.toThrow(/SYMPHONY_SECRET_KEY is not set/);
  });
});
