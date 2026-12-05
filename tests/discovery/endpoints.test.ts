import type { AddressInfo } from 'node:net';
import { type Announce, type Announcement, createLanAdvertiser } from '@cubicecho/server-kit/discovery';
import type { OpenedDatabase } from '../../server/db/client.ts';
import { lanAnnouncement } from '../../server/discovery/endpoints.ts';
import { createApp } from '../../server/http/app.ts';
import { openTestDatabase } from '../db.ts';

const KEY = 'test-key';

let opened: OpenedDatabase;
let base = '';
let close: () => void = () => {};

beforeAll(async () => {
  opened = await openTestDatabase();
  const { app } = createApp({ db: opened.db, mcpKey: KEY });
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});
afterAll(async () => {
  close();
  await opened.close();
});

describe('discovery', () => {
  it('announces /graphql and /mcp under one DNS label, naming the header /mcp needs but never the key', async () => {
    const announced: Record<string, Announcement[]> = { graphql: [], mcp: [] };
    const recorder =
      (type: string): Announce =>
      async (announcement) => {
        announced[type]?.push(announcement);
        return { stop: async () => {} };
      };
    const advertiser = createLanAdvertiser({
      isWanted: () => true,
      options: () => lanAnnouncement({ port: 3000, host: 'nas.lan' }),
      log: () => {},
      announce: { graphql: recorder('graphql'), mcp: recorder('mcp') },
    });
    await advertiser.sync();
    await advertiser.close();

    expect(announced.graphql).toEqual([
      expect.objectContaining({ name: 'Symphony on nas-lan', port: 3000, path: '/graphql' }),
    ]);
    expect(announced.graphql?.[0]?.requiredHeaders).toBeUndefined();
    expect(announced.mcp).toEqual([
      expect.objectContaining({
        name: 'Symphony on nas-lan',
        port: 3000,
        path: '/mcp',
        requiredHeaders: ['Authorization'],
      }),
    ]);
    expect(JSON.stringify(announced)).not.toContain(KEY);
  });

  it('serves no AI Catalog any more, while /mcp still asks for a key', async () => {
    const catalog = await fetch(`${base}/.well-known/ai-catalog.json`);
    expect(catalog.headers.get('content-type') ?? '').not.toContain('application/ai-catalog+json');
    const mcp = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' } });
    expect(mcp.status).toBe(401);
  });
});
