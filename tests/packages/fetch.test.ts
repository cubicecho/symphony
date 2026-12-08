// Fetching a package: sources parsed, a GitHub ref pinned to its commit and its tarball unpacked to the package's
// directory, with a fake GitHub so nothing reaches the network; and local directories read, outside production.
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { ErrorCode } from '../../server/core/errors.ts';
import { createPackageFetcher, parseSource } from '../../server/packages/fetch.ts';
import { readTar, writeTar } from '../../server/packages/tar.ts';
import { DEMO_DIR } from '../fixtures/demo-package.ts';

const COMMIT = 'a'.repeat(40);

/** A repository tarball as GitHub lays one out: everything under `<repo>-<sha>/`. */
const ARCHIVE = gzipSync(
  writeTar([
    { path: `tools-${COMMIT}/README.md`, content: '# tools' },
    { path: `tools-${COMMIT}/packages/demo/symphony-package.json`, content: '{"name":"demo"}' },
    { path: `tools-${COMMIT}/packages/demo/modules/a.tsx`, content: 'export default 1;' },
    { path: `tools-${COMMIT}/packages/other/symphony-package.json`, content: '{"name":"other"}' },
  ]),
);

/** What the fake GitHub saw. */
interface Seen {
  urls: string[];
  authorization: (string | null)[];
}

/**
 * A fake GitHub: the commits API answers every ref with COMMIT, and the tarball URLs answer ARCHIVE.
 *
 * @param seen - Where the requests are recorded.
 * @returns The fetch.
 */
function fakeGithub(seen: Seen): typeof fetch {
  return async (input, init) => {
    const url = String(input);
    seen.urls.push(url);
    seen.authorization.push(new Headers(init?.headers).get('authorization'));
    if (url.includes('/commits/')) {
      return new Response(`${COMMIT}\n`);
    }
    if (url.includes(COMMIT)) {
      return new Response(ARCHIVE);
    }
    return new Response('not found', { status: 404 });
  };
}

describe('package sources', () => {
  it('reads github URLs, the shorthand and local directories', () => {
    expect(parseSource('https://github.com/cubicecho/tools')).toEqual({
      kind: 'github',
      owner: 'cubicecho',
      repo: 'tools',
      ref: null,
      path: '',
    });
    expect(parseSource('https://github.com/cubicecho/tools/tree/v1.2/packages/demo')).toMatchObject({
      ref: 'v1.2',
      path: 'packages/demo',
    });
    expect(parseSource('github:cubicecho/tools/packages/demo@main')).toMatchObject({
      repo: 'tools',
      ref: 'main',
      path: 'packages/demo',
    });
    expect(parseSource('file:/srv/demo')).toEqual({ kind: 'file', dir: '/srv/demo' });
    expect(() => parseSource('file:relative/dir')).toThrow(/absolute/);
    expect(() => parseSource('https://gitlab.com/x/y')).toThrow(/not a package source/);
  });
});

describe('fetching from GitHub', () => {
  it('pins the ref to its commit and keeps only the package directory', async () => {
    const seen: Seen = { urls: [], authorization: [] };
    const fetcher = createPackageFetcher({ fetch: fakeGithub(seen), allowLocal: false });
    const fetched = await fetcher.fetch('github:cubicecho/tools/packages/demo@main');
    expect(fetched.commit).toBe(COMMIT);
    expect(fetched.ref).toBe('main');
    expect([...fetched.files.keys()].sort()).toEqual(['modules/a.tsx', 'symphony-package.json']);
    expect(seen.urls).toEqual([
      'https://api.github.com/repos/cubicecho/tools/commits/main',
      `https://codeload.github.com/cubicecho/tools/tar.gz/${COMMIT}`,
    ]);
    expect(seen.authorization).toEqual([null, null]);
  });

  it('sends the token, and fetches the tarball through the API with it', async () => {
    const seen: Seen = { urls: [], authorization: [] };
    const fetcher = createPackageFetcher({ fetch: fakeGithub(seen), githubToken: 'secret', allowLocal: false });
    await fetcher.fetch('https://github.com/cubicecho/tools', 'v2');
    expect(seen.urls[0]).toBe('https://api.github.com/repos/cubicecho/tools/commits/v2');
    expect(seen.urls[1]).toBe(`https://api.github.com/repos/cubicecho/tools/tarball/${COMMIT}`);
    expect(seen.authorization).toEqual(['Bearer secret', 'Bearer secret']);
  });

  it('refuses a package over the file limit and a repository GitHub refuses', async () => {
    const seen: Seen = { urls: [], authorization: [] };
    const small = createPackageFetcher({ fetch: fakeGithub(seen), allowLocal: false }, { maxFiles: 1 });
    await expect(small.fetch('github:cubicecho/tools/packages/demo@main')).rejects.toThrow(/more than 1 files/);
    const refusing = createPackageFetcher({ fetch: async () => new Response('', { status: 404 }), allowLocal: false });
    await expect(refusing.fetch('github:cubicecho/private@main')).rejects.toMatchObject({
      extensions: { code: ErrorCode.UpstreamFailed },
    });
  });
});

describe('local directories', () => {
  it('reads a package directory', async () => {
    const fetched = await createPackageFetcher({ allowLocal: true }).fetch(`file:${DEMO_DIR}`);
    expect(fetched.commit).toBeNull();
    expect([...fetched.files.keys()].sort()).toEqual([
      'concepts/team.json',
      'modules/orders.tsx',
      'modules/team-card.tsx',
      'symphony-package.json',
    ]);
  });

  it('refuses them when they are off', async () => {
    await expect(createPackageFetcher({ allowLocal: false }).fetch(`file:${DEMO_DIR}`)).rejects.toThrow(/production/);
  });
});

describe('tar', () => {
  it('reads back what it writes, long paths included', () => {
    const long = `${'deep/'.repeat(30)}file.txt`;
    const files = readTar(writeTar([{ path: long, content: 'é' }]));
    expect(files.map((file) => [file.path, file.data.toString('utf-8')])).toEqual([[long, 'é']]);
  });
});
