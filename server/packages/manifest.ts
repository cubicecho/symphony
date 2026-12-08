// A package's manifest, `symphony-package.json`: the slots its upstreams are bound to at install, and the graphs,
// concepts, wiring overrides, modules and pages it makes. Reading a package checks the manifest, its cross references
// and its files together, and reports every problem at once.
import { posix } from 'node:path';
import { z } from 'zod';
import { MAX_UPSTREAM_NAME_CHARS, UPSTREAM_NAME_PATTERN } from '../core/consts.ts';
import { badInputWith } from '../core/errors.ts';
import { PageLayout } from '../core/services.ts';
import { isSlug } from '../core/slug.ts';
import { wiringOverrideSchema } from '../gateway/wiring.ts';

/** The manifest's file name, at the package's root. */
export const MANIFEST_FILE = 'symphony-package.json';

/** A package's name: it prefixes the slugs of everything it makes, so it is a slug itself. */
const PACKAGE_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** Longest package name, in characters, so `<package>-<key>` still fits a graph's name. */
const MAX_PACKAGE_NAME_CHARS = 24;

/** A schema coordinate a slot's upstream must have: `Type.field`. */
const COORDINATE = /^[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*$/;

/** An HTTP header's name. */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/** A graph, concept, module or page key: it ends up in a slug, and a graph key in `gql.from('<key>')`. */
const entityKey = z.string().refine(isSlug, 'is lowercase letters and digits joined by dashes');
const filePath = z.string().min(1);

const slotSchema = z.object({
  description: z.string().optional(),
  /** Schema coordinates the bound upstream must have, as `Type.field`. */
  requires: z.array(z.string().regex(COORDINATE, 'is a schema coordinate, Type.field')).optional(),
  /** What to create when no upstream fits. Header names only: a package never carries a credential. */
  suggest: z
    .object({
      name: z.string().optional(),
      url: z.string().optional(),
      kind: z.enum(['graphql', 'openapi']).optional(),
      headers: z.array(z.string().regex(HEADER_NAME, 'is a header name')).optional(),
    })
    .optional(),
});

const graphSchema = z.object({
  key: entityKey,
  /** The graph's name. Left out, `<package>-<key>`. */
  name: z.string().optional(),
  /** The slots whose upstreams the graph groups. */
  slots: z.array(z.string()),
});

const conceptEntrySchema = z.object({
  key: entityKey,
  /** The graph key it is saved in. */
  graph: z.string(),
  /** Its definition, a JSON file whose members' `upstream` are slot keys. */
  file: filePath,
});

const moduleEntrySchema = z.object({
  key: entityKey,
  /** Its TSX file. */
  file: filePath,
  name: z.string().optional(),
  description: z.string().optional(),
  /** Slot or graph keys, the default first. Each is the alias the source names it by in `gql.from`. */
  upstreams: z.array(z.string()).min(1),
});

/** What a wiring entry names as its source for the graph's concept subgraph, in place of a slot key. */
export const CONCEPTS_SOURCE_KEY = 'concepts';

/** A package's wiring override: wiring.ts's, without `upstream`, which the entry's source names. */
export const packageOverrideSchema = wiringOverrideSchema.omit({ upstream: true }).strict();

const wiringEntrySchema = z.object({
  /** The graph key it is set in. */
  graph: z.string(),
  /** A slot key of the graph, or `concepts` for its concept subgraph. */
  source: z.string(),
  /** The override, without `upstream`: the source names it. */
  override: packageOverrideSchema,
});

const pageEntrySchema = z.object({
  key: entityKey,
  title: z.string().min(1),
  /** Left out: grid. */
  layout: z.enum([PageLayout.Grid, PageLayout.Tabs]).optional(),
  items: z.array(
    z.object({
      /** A module key. */
      module: z.string(),
      columnSpan: z.number().int().min(1).optional(),
      fullWidth: z.boolean().optional(),
    }),
  ),
});

/** The manifest as a package states it. */
export const manifestSchema = z.object({
  name: z
    .string()
    .regex(PACKAGE_NAME, 'is lowercase letters and digits joined by dashes, starting with a letter')
    .max(MAX_PACKAGE_NAME_CHARS),
  version: z.string().min(1),
  description: z.string().optional(),
  // A slot key is what a module calls its upstream in `gql.from('<key>')`, so it follows upstream names' rules.
  slots: z.record(
    z
      .string()
      .regex(UPSTREAM_NAME_PATTERN, 'is a slot key: letters, digits, spaces, dots, dashes')
      .max(MAX_UPSTREAM_NAME_CHARS),
    slotSchema,
  ),
  graphs: z.array(graphSchema).optional(),
  concepts: z.array(conceptEntrySchema).optional(),
  wiring: z.array(wiringEntrySchema).optional(),
  modules: z.array(moduleEntrySchema),
  pages: z.array(pageEntrySchema).optional(),
});

export type Manifest = z.infer<typeof manifestSchema>;
export type ManifestSlot = z.infer<typeof slotSchema>;
export type ManifestGraph = z.infer<typeof graphSchema>;
export type ManifestConcept = z.infer<typeof conceptEntrySchema>;
export type ManifestModule = z.infer<typeof moduleEntrySchema>;
export type ManifestPage = z.infer<typeof pageEntrySchema>;
export type ManifestWiring = z.infer<typeof wiringEntrySchema>;

/**
 * The key a package's wiring entry is owned by: its graph and source, as the manifest names them.
 *
 * @param entry - The entry's graph key and source.
 * @returns `<graph>/<source>`.
 */
export function wiringKey(entry: Pick<ManifestWiring, 'graph' | 'source'>): string {
  return `${entry.graph}/${entry.source}`;
}

/** One thing wrong with a package, and where in it. */
export interface ManifestProblem {
  /** Where: a manifest path such as `modules.0.upstreams`, or a file. */
  path: string;
  message: string;
}

/** A package's files, by path relative to its root, forward slashes. */
export type PackageFiles = ReadonlyMap<string, string>;

/** A package that has been read and checked. */
export interface PackageContents {
  manifest: Manifest;
  files: PackageFiles;
  /** Each concept's definition as its file holds it, by concept key. */
  concepts: ReadonlyMap<string, unknown>;
}

/**
 * Normalises a path a manifest names, refusing one that leaves the package.
 *
 * @param path - As the manifest gives it.
 * @returns The path relative to the package root, or null when it is absolute or climbs out.
 */
export function packagePath(path: string): string | null {
  const isAbsolute = path.startsWith('/') || path.includes('\\') || /^[A-Za-z]:/.test(path);
  if (isAbsolute) {
    return null;
  }
  const normal = posix.normalize(path);
  const climbsOut = normal === '..' || normal.startsWith('../') || normal === '.';
  return climbsOut ? null : normal;
}

/**
 * Lists the keys a list holds more than once.
 *
 * @param keys - The keys.
 * @returns Each repeated key once.
 */
function repeated(keys: readonly string[]): string[] {
  return [...new Set(keys.filter((key, index) => keys.indexOf(key) !== index))];
}

/**
 * Checks what refers to what inside a manifest: slots, graphs and modules named where they are used, keys unique,
 * and the files it names inside the package.
 *
 * @param manifest - A parsed manifest.
 * @param files - The package's files.
 * @returns Every problem; empty when it holds together.
 */
function crossReferenceProblems(manifest: Manifest, files: PackageFiles): ManifestProblem[] {
  const problems: ManifestProblem[] = [];
  const graphs = manifest.graphs ?? [];
  const concepts = manifest.concepts ?? [];
  const pages = manifest.pages ?? [];
  const slotKeys = new Set(Object.keys(manifest.slots));
  const graphKeys = new Set(graphs.map((graph) => graph.key));
  const moduleKeys = new Set(manifest.modules.map((module) => module.key));

  const sections = [
    ['graphs', graphs],
    ['concepts', concepts],
    ['modules', manifest.modules],
    ['pages', pages],
  ] as const;
  for (const [section, entries] of sections) {
    for (const key of repeated(entries.map((entry) => entry.key))) {
      problems.push({ path: section, message: `The key "${key}" is used more than once.` });
    }
  }
  for (const key of graphKeys) {
    if (slotKeys.has(key)) {
      problems.push({
        path: 'graphs',
        message: `"${key}" is both a slot and a graph; modules could not tell them apart.`,
      });
    }
  }
  const checkFile = (path: string, file: string): void => {
    const inside = packagePath(file);
    if (inside === null) {
      problems.push({ path, message: `"${file}" is outside the package. Name files relative to its root.` });
    } else if (files.has(inside) === false) {
      problems.push({ path, message: `The package has no file "${file}".` });
    }
  };

  graphs.forEach((graph, index) => {
    for (const slot of graph.slots.filter((one) => slotKeys.has(one) === false)) {
      problems.push({ path: `graphs.${index}.slots`, message: `There is no slot "${slot}".` });
    }
  });
  concepts.forEach((concept, index) => {
    if (graphKeys.has(concept.graph) === false) {
      problems.push({ path: `concepts.${index}.graph`, message: `There is no graph "${concept.graph}".` });
    }
    checkFile(`concepts.${index}.file`, concept.file);
  });
  const wiring = manifest.wiring ?? [];
  for (const key of repeated(wiring.map(wiringKey))) {
    problems.push({ path: 'wiring', message: `"${key}" has more than one override; give each source one.` });
  }
  wiring.forEach((entry, index) => {
    const graph = graphs.find((one) => one.key === entry.graph);
    if (graph === undefined) {
      problems.push({ path: `wiring.${index}.graph`, message: `There is no graph "${entry.graph}".` });
      return;
    }
    const isConcepts = entry.source === CONCEPTS_SOURCE_KEY;
    if (isConcepts && graph.slots.includes(CONCEPTS_SOURCE_KEY)) {
      problems.push({
        path: `wiring.${index}.source`,
        message: `"${CONCEPTS_SOURCE_KEY}" names the concept subgraph, and the graph "${entry.graph}" also has a slot by that name. Rename the slot.`,
      });
    } else if (isConcepts === false && graph.slots.includes(entry.source) === false) {
      problems.push({
        path: `wiring.${index}.source`,
        message: `"${entry.source}" is not a slot of the graph "${entry.graph}" or "${CONCEPTS_SOURCE_KEY}". The slots: ${graph.slots.join(', ')}.`,
      });
    }
  });
  manifest.modules.forEach((module, index) => {
    const unknown = module.upstreams.filter((key) => slotKeys.has(key) === false && graphKeys.has(key) === false);
    for (const key of unknown) {
      problems.push({ path: `modules.${index}.upstreams`, message: `There is no slot or graph "${key}".` });
    }
    for (const key of repeated(module.upstreams)) {
      problems.push({ path: `modules.${index}.upstreams`, message: `"${key}" is listed more than once.` });
    }
    checkFile(`modules.${index}.file`, module.file);
  });
  pages.forEach((page, pageIndex) => {
    page.items.forEach((item, itemIndex) => {
      if (moduleKeys.has(item.module) === false) {
        problems.push({
          path: `pages.${pageIndex}.items.${itemIndex}.module`,
          message: `There is no module "${item.module}".`,
        });
      }
    });
  });
  return problems;
}

/**
 * Reads the member upstreams a concept definition names, without parsing the rest of it.
 *
 * @param definition - The concept file's JSON.
 * @returns Each member's `upstream` that is a string.
 */
export function memberUpstreams(definition: unknown): string[] {
  const hasMembers =
    typeof definition === 'object' &&
    definition !== null &&
    'members' in definition &&
    Array.isArray(definition.members);
  if (hasMembers === false) {
    return [];
  }
  return (definition.members as unknown[]).flatMap((member) => {
    const hasUpstream = typeof member === 'object' && member !== null && 'upstream' in member;
    return hasUpstream && typeof member.upstream === 'string' ? [member.upstream] : [];
  });
}

/**
 * Parses each concept file, and checks its members name slots of its graph.
 *
 * @param manifest - A manifest whose cross references hold.
 * @param files - The package's files.
 * @returns The definitions by concept key, and the problems found.
 */
function readConcepts(
  manifest: Manifest,
  files: PackageFiles,
): { concepts: Map<string, unknown>; problems: ManifestProblem[] } {
  const concepts = new Map<string, unknown>();
  const problems: ManifestProblem[] = [];
  for (const entry of manifest.concepts ?? []) {
    const text = files.get(packagePath(entry.file) ?? '') ?? '';
    let definition: unknown;
    try {
      definition = JSON.parse(text);
    } catch {
      problems.push({ path: entry.file, message: 'This concept file is not JSON.' });
      continue;
    }
    const slots = manifest.graphs?.find((graph) => graph.key === entry.graph)?.slots ?? [];
    for (const upstream of memberUpstreams(definition).filter((one) => slots.includes(one) === false)) {
      problems.push({
        path: entry.file,
        message: `A member names "${upstream}", which is not a slot of the graph "${entry.graph}". The slots: ${slots.join(', ')}.`,
      });
    }
    concepts.set(entry.key, definition);
  }
  return { concepts, problems };
}

/**
 * Reads and checks a package: its manifest, the references inside it, and the files and concepts it names.
 *
 * @param files - The package's files, by path from its root.
 * @returns The package.
 * @throws BAD_USER_INPUT with `extensions.problems` (ManifestProblem[]) listing everything wrong.
 */
export function readPackage(files: PackageFiles): PackageContents {
  const fail = (problems: ManifestProblem[]): never => {
    const list = problems.map((problem) => `${problem.path}: ${problem.message}`).join(' ');
    throw badInputWith(`The package is not valid. ${list}`, { problems });
  };
  const text = files.get(MANIFEST_FILE);
  if (text === undefined) {
    return fail([{ path: MANIFEST_FILE, message: 'A package has a symphony-package.json at its root.' }]);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return fail([{ path: MANIFEST_FILE, message: 'It is not JSON.' }]);
  }
  const parsed = manifestSchema.safeParse(json);
  if (parsed.success === false) {
    return fail(parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })));
  }
  const manifest = parsed.data;
  const references = crossReferenceProblems(manifest, files);
  if (references.length > 0) {
    return fail(references);
  }
  const { concepts, problems } = readConcepts(manifest, files);
  if (problems.length > 0) {
    return fail(problems);
  }
  return { manifest, files, concepts };
}

/**
 * Reads the file a manifest entry names.
 *
 * @param contents - A package that has been read.
 * @param file - The path the manifest gives.
 * @returns The file's text; readPackage has checked it is there.
 */
export function fileOf(contents: PackageContents, file: string): string {
  return contents.files.get(packagePath(file) ?? '') ?? '';
}
