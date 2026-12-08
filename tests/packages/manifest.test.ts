// Reading a package: the demo fixture reads, and each kind of broken manifest is refused with where it breaks.
import { describe, expect, it } from 'vitest';
import { ErrorCode } from '../../server/core/errors.ts';
import { MANIFEST_FILE, packagePath, readPackage } from '../../server/packages/manifest.ts';
import { demoFiles } from '../fixtures/demo-package.ts';

/**
 * Builds the demo's files with its manifest changed.
 *
 * @param change - Edits the parsed manifest in place.
 * @returns The files.
 */
async function withManifest(change: (manifest: Record<string, unknown>) => void): Promise<Map<string, string>> {
  const files = await demoFiles();
  const manifest = JSON.parse(files.get(MANIFEST_FILE) ?? '{}');
  change(manifest);
  files.set(MANIFEST_FILE, JSON.stringify(manifest));
  return files;
}

/**
 * What a refused package is rejected with.
 *
 * @param message - What one problem's message must match.
 * @returns The matcher.
 */
function refusedWith(message: RegExp) {
  return {
    extensions: {
      code: ErrorCode.BadUserInput,
      problems: expect.arrayContaining([expect.objectContaining({ message: expect.stringMatching(message) })]),
    },
  };
}

describe('reading a package', () => {
  it('reads the demo package with its concept', async () => {
    const contents = readPackage(await demoFiles());
    expect(contents.manifest.name).toBe('demo');
    expect(contents.manifest.modules.map((module) => module.key)).toEqual(['orders', 'team-card']);
    expect(contents.concepts.get('team')).toMatchObject({ name: 'Team' });
  });

  it('refuses a directory without a manifest', () => {
    expect(() => readPackage(new Map())).toThrow(expect.objectContaining(refusedWith(/symphony-package\.json/)));
  });

  it('refuses a module over a slot that does not exist', async () => {
    const files = await withManifest((manifest) => {
      (manifest.modules as { upstreams: string[] }[])[0]?.upstreams.push('nowhere');
    });
    expect(() => readPackage(files)).toThrow(expect.objectContaining(refusedWith(/no slot or graph "nowhere"/)));
  });

  it('refuses a page placing a module the package does not have', async () => {
    const files = await withManifest((manifest) => {
      (manifest.pages as { items: { module: string }[] }[])[0]?.items.push({ module: 'ghost' });
    });
    expect(() => readPackage(files)).toThrow(expect.objectContaining(refusedWith(/no module "ghost"/)));
  });

  it('refuses a file outside the package', async () => {
    const files = await withManifest((manifest) => {
      (manifest.modules as { file: string }[])[0] = {
        ...(manifest.modules as { file: string }[])[0],
        file: '../../etc/passwd',
      };
    });
    expect(() => readPackage(files)).toThrow(expect.objectContaining(refusedWith(/outside the package/)));
  });

  it('refuses a concept whose member is not a slot of its graph', async () => {
    const files = await demoFiles();
    files.set('concepts/team.json', (files.get('concepts/team.json') ?? '').replace('"directory"', '"shop"'));
    expect(() => readPackage(files)).toThrow(expect.objectContaining(refusedWith(/"shop", which is not a slot/)));
  });

  it('refuses a key used twice and a bad requirement', async () => {
    const twice = await withManifest((manifest) => {
      const modules = manifest.modules as unknown[];
      modules.push(modules[0]);
    });
    expect(() => readPackage(twice)).toThrow(expect.objectContaining(refusedWith(/"orders" is used more than once/)));
    const badRequire = await withManifest((manifest) => {
      (manifest.slots as Record<string, { requires: string[] }>).shop = { requires: ['orders'] };
    });
    expect(() => readPackage(badRequire)).toThrow(expect.objectContaining(refusedWith(/schema coordinate/)));
  });

  it('keeps paths inside the package', () => {
    expect(packagePath('./modules/a.tsx')).toBe('modules/a.tsx');
    expect(packagePath('modules/../a.tsx')).toBe('a.tsx');
    expect(packagePath('../a.tsx')).toBeNull();
    expect(packagePath('/etc/passwd')).toBeNull();
    expect(packagePath('C:\\x')).toBeNull();
  });
});
