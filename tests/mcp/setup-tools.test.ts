// The tools that set an instance up and lay out its pages, driven through the whole app's /mcp with the SDK's client
// on both eras: saving again changes nothing, and a secret header value is never answered back.
import type { AddressInfo } from 'node:net';
import { BOTH_ERAS, type connectLatest } from '@cubicecho/mcp-host/testing';
import { eq } from 'drizzle-orm';
import type { OpenedDatabase } from '../../server/db/client.ts';
import { modules, upstreams } from '../../server/db/schema.ts';
import type { GraphGateways } from '../../server/gateway/graph-gateways.ts';
import { createApp } from '../../server/http/app.ts';
import { openTestDatabase } from '../db.ts';
import { createMemoUpstream, MEMO_URL } from '../fixtures/memo-upstream.ts';

const KEY = 'test-key';
const TOKEN = 'memo-token-not-to-be-shown';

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
 * @returns The first content block's text, and whether it is an error.
 */
async function callOn(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ text: string; isError: boolean }> {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as { type: string; text?: string }[];
  return { text: content[0]?.text ?? '', isError: result.isError === true };
}

beforeAll(async () => {
  vi.stubEnv('SYMPHONY_SECRET_KEY', 'a-test-secret-key-long-enough');
  opened = await openTestDatabase();
  const built = createApp({ db: opened.db, mcpKey: KEY, fetch: createMemoUpstream().fetch });
  gateways = built.gateways;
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
  vi.unstubAllEnvs();
});

describe.each(BOTH_ERAS)('the setup and page tools, %s era', (era, connect) => {
  let client: Client;
  const call = (name: string, args: Record<string, unknown> = {}) => callOn(client, name, args);
  const upstreamName = `memos ${era}`;
  const graphName = `notes-${era}`;
  const pageSlug = `notes-${era}`;

  beforeAll(async () => {
    client = await connect({ fetch: (request) => fetch(request) }, { url, headers: { 'x-api-key': KEY } });
  });
  afterAll(() => client.close());

  it('saves an upstream once, keeping its secret header and never showing it', async () => {
    const headers = [{ name: 'authorization', value: `Bearer ${TOKEN}`, secret: true }];
    const first = await call('save_upstream', { name: upstreamName, url: MEMO_URL, headers });
    expect(first.isError).toBe(false);
    expect(first.text).not.toContain(TOKEN);
    expect(JSON.parse(first.text)).toMatchObject({
      name: upstreamName,
      schemaCached: true,
      headers: [{ name: 'authorization', secret: true }],
    });
    const again = await call('save_upstream', { name: upstreamName, url: MEMO_URL });
    expect(JSON.parse(again.text).id).toBe(JSON.parse(first.text).id);
    const rows = await opened.db.select().from(upstreams).where(eq(upstreams.name, upstreamName));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.headers[0]).toMatchObject({ name: 'authorization', secret: true });
  });

  it('saves a graph once, and updates its upstreams', async () => {
    const first = JSON.parse((await call('save_graph', { name: graphName, upstreams: [upstreamName] })).text);
    expect(first).toMatchObject({ name: graphName, upstreams: [upstreamName] });
    const emptied = JSON.parse((await call('save_graph', { name: graphName, upstreams: [] })).text);
    expect(emptied).toMatchObject({ id: first.id, upstreams: [] });
  });

  it('saves a page once, places a module by slug, moves and removes it', async () => {
    const slug = `memo-list-${era}`;
    await opened.db.insert(modules).values({ slug, name: 'Memos', source: 'x', status: 'READY' });
    await call('save_page', { slug: pageSlug, title: 'Notes' });
    const retitled = JSON.parse((await call('save_page', { slug: pageSlug, title: 'All notes' })).text);
    expect(retitled).toMatchObject({ slug: pageSlug, title: 'All notes', items: [] });
    await call('place_module', { page: pageSlug, module: slug });
    const placed = JSON.parse((await call('place_module', { page: pageSlug, module: slug, column_span: 1 })).text);
    const [first, second] = placed.items;
    expect(placed.items).toHaveLength(2);
    const moved = JSON.parse((await call('move_item', { id: second.id, offset: -1 })).text);
    expect(moved.items.map((item: { id: string }) => item.id)).toEqual([second.id, first.id]);
    const removed = JSON.parse((await call('remove_item', { id: first.id })).text);
    expect(removed.items.map((item: { id: string }) => item.id)).toEqual([second.id]);
  });

  it('sets a page layout when given, and keeps it when left out', async () => {
    const slug = `tabs-${era}`;
    const added = JSON.parse((await call('save_page', { slug, title: 'Tabs', layout: 'tabs' })).text);
    expect(added).toMatchObject({ slug, layout: 'tabs' });
    const retitled = JSON.parse((await call('save_page', { slug, title: 'Still tabs' })).text);
    expect(retitled).toMatchObject({ title: 'Still tabs', layout: 'tabs' });
    const refused = await call('save_page', { slug, title: 'X', layout: 'columns' });
    expect(refused.isError).toBe(true);
  });

  it('answers a bad slug as an error', async () => {
    const result = await call('save_page', { slug: 'Not a slug', title: 'X' });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/slug/);
  });
});
