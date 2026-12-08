// Saving a graph by name, through the service and the admin API.
import { graphql } from 'graphql';
import { ErrorCode } from '../../server/core/errors.ts';
import type { GraphService, UpstreamService } from '../../server/core/services.ts';
import type { OpenedDatabase } from '../../server/db/client.ts';
import { buildSchema } from '../../server/graphql/schema.ts';
import { createUpstreamService } from '../../server/upstreams/upstream-service.ts';
import { openTestDatabase } from '../db.ts';
import { createTestScopes } from '../fixtures/graphs.ts';
import { FIXTURE_URL, fixtureFetch } from '../fixtures/upstream.ts';

let opened: OpenedDatabase;
let upstreams: UpstreamService;
let graphs: GraphService;
let shopId = '';
let stockId = '';

beforeAll(async () => {
  opened = await openTestDatabase();
  upstreams = createUpstreamService({ db: opened.db, fetch: fixtureFetch({ token: 't' }) });
  graphs = createTestScopes(opened.db, upstreams).graphs;
  shopId = (await upstreams.add({ name: 'shop', url: FIXTURE_URL, headers: [] })).id;
  stockId = (await upstreams.add({ name: 'stock', url: FIXTURE_URL, headers: [] })).id;
});
afterAll(() => opened.close());

describe('saving a graph', () => {
  it('adds it, then updates it on a repeat save instead of adding another', async () => {
    const added = await graphs.save({ name: 'store', upstreams: ['shop'] });
    expect(added.upstreamIds).toEqual([shopId]);
    const again = await graphs.save({ name: 'store', upstreams: ['shop'] });
    expect(again.id).toBe(added.id);
    const widened = await graphs.save({ name: 'store', upstreams: ['shop', stockId] });
    expect(widened).toMatchObject({ id: added.id, upstreamIds: [shopId, stockId] });
    expect(await graphs.list()).toHaveLength(1);
  });

  it('refuses an unknown upstream and an upstream name', async () => {
    await expect(graphs.save({ name: 'store', upstreams: ['nope'] })).rejects.toMatchObject({
      extensions: { code: ErrorCode.NotFound },
    });
    await expect(graphs.save({ name: 'shop', upstreams: [] })).rejects.toMatchObject({
      extensions: { code: ErrorCode.Conflict },
    });
  });

  it('saves through saveGraph, with upstreams by name', async () => {
    const result = await graphql({
      schema: buildSchema(),
      source: 'mutation($input: SaveGraphInput!) { saveGraph(input: $input) { name upstreams { name } } }',
      variableValues: { input: { name: 'store', upstreams: ['stock'] } },
      contextValue: { graphs, upstreams },
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ saveGraph: { name: 'store', upstreams: [{ name: 'stock' }] } });
    expect(await graphs.list()).toHaveLength(1);
  });
});
