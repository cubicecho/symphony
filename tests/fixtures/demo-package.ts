// The demo package under tests/fixtures/packages/demo: a shop slot, a teams graph over a directory and a billing
// slot with the Team concept, two modules and a page.
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The fixture package's directory. */
export const DEMO_DIR = fileURLToPath(new URL('./packages/demo', import.meta.url));

/**
 * Reads the demo package's files from disk.
 *
 * @returns Its files, by path from its root.
 */
export async function demoFiles(): Promise<Map<string, string>> {
  const entries = await readdir(DEMO_DIR, { recursive: true, withFileTypes: true });
  const files = new Map<string, string>();
  for (const entry of entries.filter((one) => one.isFile())) {
    const path = join(entry.parentPath, entry.name);
    files.set(relative(DEMO_DIR, path), await readFile(path, 'utf-8'));
  }
  return files;
}

