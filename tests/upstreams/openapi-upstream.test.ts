import { ErrorCode } from '../../server/core/errors.ts';
import { UpstreamKind, type UpstreamService } from '../../server/core/services.ts';
import type { OpenedDatabase } from '../../server/db/client.ts';
import { createUpstreamService } from '../../server/upstreams/upstream-service.ts';
import { openTestDatabase } from '../db.ts';
import {
  BILLING_SPEC_URL,
  BILLING_URL,
  type BillingFixture,
  createBillingFixture,
} from '../fixtures/billing-service.ts';

const TOKEN = 'billing-token';
/** A URL that answers 200 with JSON that is not an OpenAPI document. */
const NOT_A_SPEC_URL = `${BILLING_URL}/not-a-spec.json`;
const billingHeaders = [{ name: 'authorization', value: 'Bearer ${env:SYMPHONY_UPSTREAM_BILLING_TOKEN}' }];

let opened: OpenedDatabase;
let billing: BillingFixture;
let service: UpstreamService;

beforeAll(async () => {
  opened = await openTestDatabase();
  billing = createBillingFixture();
  service = createUpstreamService({
    db: opened.db,
    fetch: (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      return url === NOT_A_SPEC_URL ? Promise.resolve(Response.json({ hello: 'world' })) : billing.fetch(input, init);
    },
    env: { SYMPHONY_UPSTREAM_BILLING_TOKEN: TOKEN },
  });
});
afterAll(() => opened.close());

describe('OpenAPI upstreams', () => {
  it('generates the schema from the document on add', async () => {
    const upstream = await service.add({
      name: 'billing',
      kind: UpstreamKind.OpenAPI,
      url: BILLING_URL,
      specUrl: BILLING_SPEC_URL,
      headers: billingHeaders,
    });
    expect(upstream.kind).toBe(UpstreamKind.OpenAPI);
    expect(upstream.specUrl).toBe(BILLING_SPEC_URL);
    expect(upstream.schema?.sdl).toContain('billingTeam(');
    expect(upstream.schema?.sdl).toContain('type BillingTeam');
  });

  it('sends its headers when fetching the document', () => {
    const specFetch = billing.requestHeaders[0];
    expect(specFetch?.get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('runs a query as REST calls, with the resolved header', async () => {
    const before = billing.requestHeaders.length;
    const body = await service.execute('billing', {
      query: '{ billingTeam(slug: "a") { name plan members } teamInvoices(slug: "a") { id amountCents } }',
    });
    expect(body).toEqual({
      data: {
        billingTeam: { name: 'Team A', plan: 'pro', members: 12 },
        teamInvoices: [
          { id: 'inv-2', amountCents: 4900 },
          { id: 'inv-1', amountCents: 4900 },
        ],
      },
    });
    const calls = billing.requestHeaders.slice(before);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((headers) => headers.get('authorization') === `Bearer ${TOKEN}`)).toBe(true);
  });

  it('refuses a query that does not validate, without calling the API', async () => {
    const before = billing.requestHeaders.length;
    const body = await service.execute('billing', { query: '{ billingTeam(slug: "a") { nope } }' });
    expect(body.errors?.[0]?.message).toMatch(/nope/);
    expect(billing.requestHeaders.length).toBe(before);
  });

  it('refuses a subscription', async () => {
    const stream = await service.subscribe(
      'billing',
      { query: 'subscription { teams }' },
      { signal: new AbortController().signal, maxEventBytes: 1000 },
    );
    expect(stream.isOpen).toBe(false);
  });

  it('keeps its kind when an update leaves it out', async () => {
    const existing = await service.find('billing');
    const updated = await service.update(existing?.id ?? '', {
      name: 'billing',
      url: BILLING_URL,
      specUrl: BILLING_SPEC_URL,
      headers: billingHeaders,
    });
    expect(updated.kind).toBe(UpstreamKind.OpenAPI);
  });

  it.each([
    ['an OpenAPI upstream without a spec URL', { kind: UpstreamKind.OpenAPI, specUrl: null }, /needs a spec URL/],
    [
      'a GraphQL upstream with a spec URL',
      { kind: UpstreamKind.GraphQL, specUrl: BILLING_SPEC_URL },
      /Only an OpenAPI/,
    ],
    ['a spec URL that is not http', { kind: UpstreamKind.OpenAPI, specUrl: 'file:///spec.json' }, /http/],
  ])('refuses %s', async (_label, fields, message) => {
    await expect(service.add({ name: 'bad', url: BILLING_URL, headers: [], ...fields })).rejects.toMatchObject({
      extensions: { code: ErrorCode.BadUserInput },
      message: expect.stringMatching(message),
    });
  });

  it.each([
    ['answers 404', `${BILLING_URL}/missing.json`, /answered HTTP 404/],
    ['answers JSON that is not a document', NOT_A_SPEC_URL, /not an OpenAPI document/],
  ])('keeps an upstream whose spec URL %s, and says why on refresh', async (label, specUrl, message) => {
    const name = `broken-${label.length}`;
    const upstream = await service.add({ name, kind: UpstreamKind.OpenAPI, url: BILLING_URL, specUrl, headers: [] });
    expect(upstream.schema).toBeNull();
    await expect(service.refresh(name)).rejects.toMatchObject({
      extensions: { code: ErrorCode.UpstreamFailed },
      message: expect.stringMatching(message),
    });
  });

  it('forgets its gateway when removed', async () => {
    const upstream = await service.find('billing');
    expect(await service.remove(upstream?.id ?? '')).toBe(true);
    expect(await service.find('billing')).toBeNull();
  });
});
