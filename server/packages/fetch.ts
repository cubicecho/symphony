// Loads a package's files from where it lives: a directory on the server while developing one (`file:<dir>`), or a
// directory in a GitHub repository at a ref. A git ref is resolved to its commit first, and that commit's tarball is
// downloaded, so what is installed is pinned. Every source is held to the same size and file-count limits.
import type { Dirent } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { badInput } from '@cubicecho/server-kit/graphql';
import { PACKAGE_DEFAULTS, type PackageSettings } from '../core/defaults.ts';
import { upstreamFailed } from '../core/errors.ts';
import type { PackageFiles } from './manifest.ts';
import { readTar } from './tar.ts';

const gunzipAsync = promisify(gunzip);

/** The prefix of a local directory source. */
const FILE_PREFIX = 'file:';

/** `https://github.com/<owner>/<repo>[.git][/tree/<ref>[/<path>]]`. */
const GITHUB_URL = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/tree\/([^/]+)(?:\/(.+?))?)?\/?$/;

/** `github:<owner>/<repo>[/<path>][@<ref>]`. */
const GITHUB_SHORTHAND = /^github:([\w.-]+)\/([\w.-]+?)(?:\/([^@]+?))?\/?(?:@(.+))?$/;

/** A full commit sha, as GitHub's API answers a ref with. */
const COMMIT_SHA = /^[0-9a-f]{40}$/;

/** The ref resolved when a source names none: the repository's default branch. */
const DEFAULT_REF = 'HEAD';

/** Directories a local package's walk never enters. */
const SKIPPED_DIRECTORIES = new Set(['node_modules', '.git']);

/** Where a package is, as a source string names it. */
export type PackageLocation =
  | { kind: 'file'; dir: string }
  | { kind: 'github'; owner: string; repo: string; ref: string | null; path: string };

/** A package's files, and the commit they came from. */
export interface FetchedPackage {
  files: PackageFiles;
  /** The ref asked for; null for a local directory. */
  ref: string | null;
  /** The commit it resolved to; null for a local directory. */
  commit: string | null;
}

/** Loads packages. Tests replace it so nothing reaches the network. */
export interface PackageFetcher {
  /**
   * Loads a package's files.
   *
   * @param source - Where it is: `file:<dir>`, a github.com URL, or `github:<owner>/<repo>[/<path>]@<ref>`.
   * @param [ref] - A branch, tag or commit, over any the source names.
   * @returns The files, by path from the package's root, and the commit.
   * @throws BAD_USER_INPUT for a source that can't be read or a package over the limits, UPSTREAM_FAILED when
   * GitHub can't be reached or refuses.
   */
  fetch(source: string, ref?: string | null): Promise<FetchedPackage>;
}

/** What the fetcher is built with. */
export interface PackageFetcherDeps {
  /** How requests to GitHub leave. Default: the global fetch. */
  fetch?: typeof fetch;
  /** Sent as a bearer token to GitHub; empty sends none. */
  githubToken?: string;
  /** Whether `file:` sources are read. Off in production, where they would read the server's own disk. */
  allowLocal: boolean;
}

/**
 * Reads a source string.
 *
 * @param source - As a person or agent gives it.
 * @returns Where the package is.
 * @throws BAD_USER_INPUT for anything else.
 */
export function parseSource(source: string): PackageLocation {
  const trimmed = source.trim();
  if (trimmed.startsWith(FILE_PREFIX)) {
    const dir = trimmed.slice(FILE_PREFIX.length);
    if (isAbsolute(dir) === false) {
      throw badInput(`A local package is file:<absolute directory>, not "${trimmed}".`);
    }
    return { kind: 'file', dir };
  }
  const match = GITHUB_URL.exec(trimmed) ?? GITHUB_SHORTHAND.exec(trimmed);
  if (match === null) {
    throw badInput(
      `"${trimmed}" is not a package source. Use https://github.com/<owner>/<repo>[/tree/<ref>/<path>], github:<owner>/<repo>[/<path>]@<ref>, or file:<dir>.`,
    );
  }
  const isUrl = GITHUB_URL.test(trimmed);
  const [, owner = '', repo = '', third, fourth] = match;
  // The URL puts the ref before the path; the shorthand puts it after.
  const ref = (isUrl ? third : fourth) ?? null;
  const path = (isUrl ? fourth : third) ?? '';
  return { kind: 'github', owner, repo, ref, path: path.replace(/^\/+|\/+$/g, '') };
}

/**
 * Decodes a file as UTF-8.
 *
 * @param data - Its bytes.
 * @returns The text, or null for a file that is not text (an image, say), which a package has no use for.
 */
function textOf(data: Buffer): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return null;
  }
}

/**
 * Collects a package's files, holding them to the limits as they are added.
 *
 * @param settings - The limits.
 * @returns Its `add`, and the files added so far.
 */
function fileCollector(settings: PackageSettings): {
  add: (path: string, data: Buffer) => void;
  files: Map<string, string>;
} {
  const files = new Map<string, string>();
  let bytes = 0;
  const add = (path: string, data: Buffer): void => {
    bytes += data.length;
    if (bytes > settings.maxPackageBytes) {
      throw badInput(`The package is over ${settings.maxPackageBytes} bytes.`);
    }
    const text = textOf(data);
    if (text === null) {
      return;
    }
    files.set(path, text);
    if (files.size > settings.maxFiles) {
      throw badInput(`The package has more than ${settings.maxFiles} files.`);
    }
  };
  return { add, files };
}

/**
 * Reads a package from a directory on this machine. Hidden files, `node_modules` and links are skipped.
 *
 * @param dir - The package's root.
 * @param settings - The limits.
 * @returns Its files.
 * @throws BAD_USER_INPUT when it can't be read or is over the limits.
 */
async function readDirectory(dir: string, settings: PackageSettings): Promise<Map<string, string>> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { recursive: true, withFileTypes: true });
  } catch {
    throw badInput(`The directory ${dir} can't be read.`);
  }
  const { add, files } = fileCollector(settings);
  for (const entry of entries) {
    const path = relative(dir, join(entry.parentPath, entry.name)).split(sep).join('/');
    const segments = path.split('/');
    const isSkipped = segments.some((segment) => segment.startsWith('.') || SKIPPED_DIRECTORIES.has(segment));
    if (entry.isFile() && isSkipped === false) {
      add(path, await readFile(join(entry.parentPath, entry.name)));
    }
  }
  return files;
}

/**
 * Reads a response body, refusing one over a limit.
 *
 * @param response - The response.
 * @param maxBytes - The largest body read.
 * @returns The body.
 * @throws BAD_USER_INPUT when it is over the limit.
 */
async function readLimited(response: Response, maxBytes: number): Promise<Buffer> {
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (declared > maxBytes) {
    throw badInput(`The repository's archive is over ${maxBytes} bytes.`);
  }
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  if (response.body === null) {
    return Buffer.alloc(0);
  }
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > maxBytes) {
      throw badInput(`The repository's archive is over ${maxBytes} bytes.`);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * Builds the package fetcher.
 *
 * @param deps - How requests leave, the GitHub token, and whether local directories are read.
 * @param [overrides] - Limits to replace.
 * @returns The fetcher.
 */
export function createPackageFetcher(
  deps: PackageFetcherDeps,
  overrides: Partial<PackageSettings> = {},
): PackageFetcher {
  const settings = { ...PACKAGE_DEFAULTS, ...overrides };
  const send = deps.fetch ?? fetch;
  const token = deps.githubToken ?? '';

  /**
   * Sends one request to GitHub with the token and the timeout.
   *
   * @param url - Where.
   * @param accept - The Accept header.
   * @returns The response, when it is ok.
   * @throws UPSTREAM_FAILED when it can't be reached or refuses.
   */
  const github = async (url: string, accept: string): Promise<Response> => {
    const headers: Record<string, string> = { accept, 'user-agent': 'symphony' };
    if (token !== '') {
      headers.authorization = `Bearer ${token}`;
    }
    let response: Response;
    try {
      response = await send(url, { headers, signal: AbortSignal.timeout(settings.fetchTimeoutMs) });
    } catch {
      throw upstreamFailed(`GitHub could not be reached (${new URL(url).host}).`);
    }
    if (response.ok === false) {
      const hint = token === '' ? ' A private repository needs SYMPHONY_GITHUB_TOKEN.' : '';
      throw upstreamFailed(`GitHub answered ${response.status} for ${new URL(url).pathname}.${hint}`);
    }
    return response;
  };

  /**
   * Fetches a package from GitHub, pinned to the commit its ref resolves to.
   *
   * @param location - The repository, ref and path.
   * @returns The package.
   */
  const fetchGithub = async (location: Extract<PackageLocation, { kind: 'github' }>): Promise<FetchedPackage> => {
    const { owner, repo, path } = location;
    const ref = location.ref ?? DEFAULT_REF;
    const repoPath = `${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    const commitResponse = await github(
      `https://api.github.com/repos/${repoPath}/commits/${encodeURIComponent(ref)}`,
      'application/vnd.github.sha',
    );
    const commit = (await commitResponse.text()).trim();
    if (COMMIT_SHA.test(commit) === false) {
      throw upstreamFailed(`GitHub did not resolve "${ref}" to a commit.`);
    }
    // A token can't reach a private repository's codeload URL directly; the API's tarball redirects with one that can.
    const tarballUrl =
      token === ''
        ? `https://codeload.github.com/${repoPath}/tar.gz/${commit}`
        : `https://api.github.com/repos/${repoPath}/tarball/${commit}`;
    const archive = await readLimited(await github(tarballUrl, 'application/octet-stream'), settings.maxDownloadBytes);
    let unzipped: Buffer;
    try {
      unzipped = await gunzipAsync(archive, { maxOutputLength: settings.maxArchiveBytes });
    } catch {
      throw badInput(`The repository's archive could not be unzipped, or is over ${settings.maxArchiveBytes} bytes.`);
    }
    return { files: filesUnder(unzipped, path), ref, commit };
  };

  /**
   * Picks a package's files out of a repository archive.
   *
   * @param archive - The unzipped tarball: every path starts with GitHub's `<repo>-<sha>/` directory.
   * @param path - The package's directory in the repository; empty for its root.
   * @returns The package's files, by path from its root.
   */
  const filesUnder = (archive: Buffer, path: string): Map<string, string> => {
    const { add, files } = fileCollector(settings);
    const prefix = path === '' ? '' : `${path}/`;
    for (const file of readTar(archive)) {
      const inRepo = file.path.slice(file.path.indexOf('/') + 1);
      if (inRepo.startsWith(prefix)) {
        add(inRepo.slice(prefix.length), file.data);
      }
    }
    return files;
  };

  return {
    fetch: async (source, ref) => {
      const location = parseSource(source);
      if (location.kind === 'file') {
        if (deps.allowLocal === false) {
          throw badInput('Local package directories (file:) are for development, and are off in production.');
        }
        return { files: await readDirectory(location.dir, settings), ref: null, commit: null };
      }
      return fetchGithub(ref == null ? location : { ...location, ref });
    },
  };
}
