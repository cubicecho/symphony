// The upstream tools see the built-in `unified` upstream, driven through the whole app's /mcp with the SDK's client on
// both eras.
import type { AddressInfo } from 'node:net';
import { BOTH_ERAS, type connectLatest } from '@cubicecho/mcp-host/testing';
import type { OpenedDatabase } from '../../server/db/client.ts';
import type { GraphGateways } from '../../server/gateway/graph-gateways.ts';
import { UNIFIED_UPSTREAM_ID, UNIFIED_UPSTREAM_NAME } from '../../server/gateway/unified-names.ts';
import { createApp } from '../../server/http/app.ts';
import { openTestDatabase } from '../db.ts';
import { createMemoUpstream, MEMO_ID, MEMO_UPSTREAM, MEMO_URL } from '../fixtures/memo-upstream.ts';

const KEY = 'test-key';

/** A connected test client. */
type Client = Awaited<ReturnType<typeof connectLatest>>;

let opened: OpenedDatabase;
let gateways: GraphGateways;
let url = '';
let close: () => void = () => {};

/**
 * Calls one tool and reads its text.
 *
 * @param client - The connected client.
 * @param name - The tool.
 * @param args - Its arguments.
 * @returns The first content block's text.
 */
async function callOn(client: Client, name: string, args: Record<string, unknown> = {}): Promise<string> {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as { type: string; text?: string }[];
  return content[0]?.text ?? '';
}

beforeAll(async () => {
  opened = await openTestDatabase();
  const built = createApp({
    db: opened.db,
    mcpKey: KEY,
    fetch: createMemoUpstream().fetch,
  });
  gateways = built.gateways;
  await built.services.upstreams.add({ name: MEMO_UPSTREAM, url: MEMO_URL, headers: [] });
  gateways.start();
  await gateways.whenIdle();
  const server = built.app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  close = () => server.close();
});
afterAll(async () => {
  await gateways.dispose();
  close();
  await opened.close();
});

describe.each(BOTH_ERAS)('the upstream tools and the unified upstream, %s era', (_era, connect) => {
  let client: Client;
  const call = (name: string, args: Record<string, unknown> = {}) => callOn(client, name, args);

  beforeAll(async () => {
    client = await connect({ fetch: (request) => fetch(request) }, { url, headers: { 'x-api-key': KEY } });
  });
  afterAll(() => client.close());

  it('list it as built in, beside the stored upstreams', async () => {
    const rows = JSON.parse(await call('list_upstreams'));
    expect(rows[0]).toMatchObject({
      name: UNIFIED_UPSTREAM_NAME,
      id: UNIFIED_UPSTREAM_ID,
      schemaCached: true,
      builtIn: true,
    });
    expect(rows[1]).toMatchObject({ name: MEMO_UPSTREAM, builtIn: false });
  });

  it('read and search its composed schema', async () => {
    expect(await call('get_schema', { upstream: UNIFIED_UPSTREAM_NAME, type: 'Query' })).toMatch(/memos: \[Memo!\]!/);
    expect(await call('search_schema', { upstream: UNIFIED_UPSTREAM_NAME, text: 'retitle' })).toMatch(
      /Mutation\.retitleMemo/,
    );
  });

  it('run a query on it', async () => {
    const body = JSON.parse(await call('run_query', { upstream: UNIFIED_UPSTREAM_NAME, query: '{ memos { id } }' }));
    expect(body).toEqual({ data: { memos: [{ id: MEMO_ID }] } });
  });

  it('refresh a stored upstream, saying whether its schema changed', async () => {
    const result = JSON.parse(await call('refresh_schema', { upstream: MEMO_UPSTREAM }));
    expect(result).toMatchObject({ name: MEMO_UPSTREAM, changed: false });
    expect(result.typeCount).toBeGreaterThan(0);
  });

  it('refuse to refresh the unified API, naming the upstreams to refresh', async () => {
    const result = await client.callTool({ name: 'refresh_schema', arguments: { upstream: UNIFIED_UPSTREAM_NAME } });
    expect(result.isError).toBe(true);
    const text = (result.content as { text: string }[])[0]?.text;
    expect(text).toContain('the unified API');
    expect(text).toContain(`Refresh the upstreams in it instead: ${MEMO_UPSTREAM}.`);
  });
});
