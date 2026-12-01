// What the app serves around its API: the built web app, and /healthz with a database that is gone.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { HttpStatus } from '@cubicecho/server-kit/http';
import type { OpenedDatabase } from '../../server/db/client.ts';
import { createApp } from '../../server/http/app.ts';
import { openTestDatabase } from '../db.ts';

const INDEX = '<!doctype html><title>Symphony</title>';

let opened: OpenedDatabase;
let server: Server;
let dist = '';
let base = '';

beforeAll(async () => {
  dist = await mkdtemp(path.join(tmpdir(), 'symphony-dist-'));
  await mkdir(path.join(dist, 'assets'));
  await writeFile(path.join(dist, 'index.html'), INDEX);
  await writeFile(path.join(dist, 'assets', 'app-1a2b.js'), 'export {};');
  opened = await openTestDatabase();
  const { app } = createApp({ db: opened.db, mcpKey: '', dist });
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(dist, { recursive: true, force: true });
});

describe('the web app', () => {
  it('answers a route of its own with index.html', async () => {
    const response = await fetch(`${base}/upstreams`);
    expect(await response.text()).toBe(INDEX);
  });

  it('keeps a hashed asset for good, and answers 404 for one that is gone', async () => {
    const asset = await fetch(`${base}/assets/app-1a2b.js`);
    expect(asset.headers.get('cache-control')).toContain('immutable');
    const missing = await fetch(`${base}/assets/app-9z9z.js`);
    expect(missing.status).toBe(HttpStatus.NotFound);
  });

  it.each(['/proxy/some-upstream', '/modules/some-module/style.js'])('never answers %s with the page', async (url) => {
    const response = await fetch(base + url);
    expect(await response.text()).not.toBe(INDEX);
    expect(response.status).toBe(HttpStatus.NotFound);
  });
});

describe('/healthz', () => {
  // Last: it closes the database under the app.
  it('answers 503 without saying why when the database is gone', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    await opened.close();
    const response = await fetch(`${base}/healthz`);
    const health = await response.json();
    expect(response.status).toBe(HttpStatus.ServiceUnavailable);
    expect(health).toEqual({ ok: false, version: expect.any(String) });
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });
});
