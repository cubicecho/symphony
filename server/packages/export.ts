// Turns modules, concepts and pages built on this instance into a package: each upstream they read becomes a slot
// (named by the alias the modules call it by), each graph a package graph with its wiring overrides, and the files are laid out as
// `symphony-package.json`, `modules/<key>.tsx` and `concepts/<key>.json`, ready to commit to a repository.
import { gzipSync } from 'node:zlib';
import { badInput, notFound } from '@cubicecho/server-kit/graphql';
import { asc, inArray, isNotNull, or } from 'drizzle-orm';
import { UUID_PATTERN } from '../core/consts.ts';
import { PageLayout } from '../core/services.ts';
import { slugOf } from '../core/slug.ts';
import type { Database } from '../db/client.ts';
import {
  concepts,
  graphs,
  graphUpstreams,
  items,
  modules,
  moduleUpstreams,
  pages,
  upstreams,
  wiringOverrides,
} from '../db/schema.ts';
import { CONCEPT_SOURCE_NAME } from '../gateway/wiring.ts';
import {
  CONCEPTS_SOURCE_KEY,
  MANIFEST_FILE,
  type Manifest,
  type ManifestSlot,
  type ManifestWiring,
  packageOverrideSchema,
  readPackage,
} from './manifest.ts';
import { writeTar } from './tar.ts';

/** What to export. */
export interface ExportInput {
  /** The package's name. */
  name: string;
  /** Left out, 0.1.0. */
  version?: string;
  description?: string;
  /** Modules, by id or slug. The modules the pages place are added. */
  modules?: readonly string[];
  /** Pages, by slug. */
  pages?: readonly string[];
  /** Concepts, by id. */
  concepts?: readonly string[];
}

/** One file of an exported package. */
export interface ExportedFile {
  /** From the package's root. */
  path: string;
  content: string;
}

/** An exported package. */
export interface ExportedPackage {
  manifest: Manifest;
  files: ExportedFile[];
  /** The files as a .tar.gz, under a `<name>/` directory. */
  archive: Buffer;
}

/** The version an export is given when none is asked for. */
const FIRST_VERSION = '0.1.0';

/** JSON files are written indented by this much, to read and diff well in a repository. */
const JSON_INDENT = 2;

type UpstreamRow = typeof upstreams.$inferSelect;
type GraphRow = typeof graphs.$inferSelect;
type WiringRow = typeof wiringOverrides.$inferSelect;

/**
 * Hands out slot and graph keys, one per upstream or graph, refusing two of either under one key.
 */
class KeyBook {
  private readonly byId = new Map<string, string>();
  private readonly byKey = new Map<string, string>();

  /**
   * Gives an upstream or graph a key, or reads the one it has.
   *
   * @param id - The upstream's or graph's id.
   * @param key - The key wanted, when it has none yet.
   * @returns The key it has.
   * @throws BAD_USER_INPUT when the key is another's.
   */
  claim(id: string, key: string): string {
    const had = this.byId.get(id);
    if (had !== undefined) {
      return had;
    }
    const holder = this.byKey.get(key);
    if (holder !== undefined && holder !== id) {
      throw badInput(
        `Two different upstreams are both called "${key}" by the modules exported. Export them separately.`,
      );
    }
    this.byId.set(id, key);
    this.byKey.set(key, id);
    return key;
  }

  /**
   * Reads an upstream's or graph's key.
   *
   * @param id - Its id.
   * @returns The key, or undefined when it has none.
   */
  keyOf(id: string): string | undefined {
    return this.byId.get(id);
  }
}

/**
 * Describes the upstream a slot was exported from, so an install can find or create a match. Header values never
 * leave: only their names.
 *
 * @param upstream - The upstream.
 * @returns The slot.
 */
function slotOf(upstream: UpstreamRow): ManifestSlot {
  return {
    suggest: {
      name: upstream.name,
      url: upstream.url,
      kind: upstream.kind,
      headers: upstream.headers.map((header) => header.name),
    },
  };
}

/**
 * Rewrites a concept's members from upstream names to slot keys.
 *
 * @param definition - The stored definition.
 * @param keys - Slot key, by upstream name.
 * @returns The definition with slot keys for members.
 */
function membersToSlots(definition: unknown, keys: ReadonlyMap<string, string>): unknown {
  const hasMembers =
    typeof definition === 'object' &&
    definition !== null &&
    'members' in definition &&
    Array.isArray(definition.members);
  if (hasMembers === false) {
    return definition;
  }
  const members = (definition.members as unknown[]).map((member) => {
    const name = typeof member === 'object' && member !== null && 'upstream' in member ? member.upstream : undefined;
    const key = typeof name === 'string' ? keys.get(name) : undefined;
    return key === undefined ? member : { ...(member as object), upstream: key };
  });
  return { ...definition, members };
}

/**
 * Writes one exported graph's wiring overrides as the manifest's entries, each source named by its slot key or
 * `concepts`. An override for a source that has left the graph is left out.
 *
 * @param rows - The graph's overrides.
 * @param graph - The graph's key.
 * @param slotKeys - The slot key of each of the graph's upstreams, by name.
 * @returns The entries.
 */
function wiringEntries(
  rows: readonly WiringRow[],
  graph: string,
  slotKeys: ReadonlyMap<string, string>,
): ManifestWiring[] {
  return rows.flatMap((row) => {
    const source = row.source === CONCEPT_SOURCE_NAME ? CONCEPTS_SOURCE_KEY : slotKeys.get(row.source);
    if (source === undefined) {
      return [];
    }
    const { upstream: _named, ...override } = row.override;
    return [{ graph, source, override: packageOverrideSchema.parse(override) }];
  });
}

/**
 * Exports modules, concepts and pages as a package.
 *
 * @param db - The database.
 * @param input - What to export, and the package's name.
 * @returns The manifest, the files, and the archive.
 * @throws NOT_FOUND for an unknown module, page or concept; BAD_USER_INPUT for nothing to export, a module over the
 * unified API, or a result that would not install.
 */
export async function exportPackage(db: Database, input: ExportInput): Promise<ExportedPackage> {
  const pageRows =
    (input.pages ?? []).length === 0
      ? []
      : await db
          .select()
          .from(pages)
          .where(inArray(pages.slug, [...(input.pages ?? [])]));
  const missingPage = (input.pages ?? []).find((slug) => pageRows.some((row) => row.slug === slug) === false);
  if (missingPage !== undefined) {
    throw notFound(`There is no page "${missingPage}".`);
  }
  const placed =
    pageRows.length === 0
      ? []
      : await db
          .select()
          .from(items)
          .where(
            inArray(
              items.pageSlug,
              pageRows.map((row) => row.slug),
            ),
          )
          .orderBy(asc(items.position));

  const moduleRefs = [...(input.modules ?? [])];
  const moduleIds = [
    ...new Set([...moduleRefs.filter((ref) => UUID_PATTERN.test(ref)), ...placed.map((item) => item.moduleId)]),
  ];
  const moduleSlugs = moduleRefs.filter((ref) => UUID_PATTERN.test(ref) === false);
  const moduleRows =
    moduleIds.length + moduleSlugs.length === 0
      ? []
      : await db
          .select()
          .from(modules)
          .where(
            or(
              moduleIds.length === 0 ? undefined : inArray(modules.id, moduleIds),
              moduleSlugs.length === 0 ? undefined : inArray(modules.slug, moduleSlugs),
            ),
          )
          .orderBy(asc(modules.slug));
  const missingModule = moduleRefs.find(
    (ref) => moduleRows.some((row) => row.id === ref || row.slug === ref) === false,
  );
  if (missingModule !== undefined) {
    throw notFound(`There is no module "${missingModule}".`);
  }

  const conceptIds = [...(input.concepts ?? [])];
  const conceptUuids = conceptIds.filter((id) => UUID_PATTERN.test(id));
  const conceptRows =
    conceptUuids.length === 0 ? [] : await db.select().from(concepts).where(inArray(concepts.id, conceptUuids));
  const missingConcept = conceptIds.find((id) => conceptRows.some((row) => row.id === id) === false);
  if (missingConcept !== undefined) {
    throw notFound(`There is no concept "${missingConcept}".`);
  }
  if (moduleRows.length + conceptRows.length === 0) {
    throw badInput('Choose at least one module, page or concept to export.');
  }

  const listings =
    moduleRows.length === 0
      ? []
      : await db
          .select()
          .from(moduleUpstreams)
          .where(
            inArray(
              moduleUpstreams.moduleId,
              moduleRows.map((row) => row.id),
            ),
          )
          .orderBy(asc(moduleUpstreams.position));
  const [allUpstreams, allGraphs, allMembers, graphWiring] = await Promise.all([
    db.select().from(upstreams),
    db.select().from(graphs),
    db.select().from(graphUpstreams),
    db
      .select()
      .from(wiringOverrides)
      .where(isNotNull(wiringOverrides.graphId))
      .orderBy(asc(wiringOverrides.graphId), asc(wiringOverrides.source)),
  ]);
  const upstreamById = new Map(allUpstreams.map((row) => [row.id, row]));
  const graphById = new Map(allGraphs.map((row) => [row.id, row]));
  const keys = new KeyBook();
  const usedGraphs = new Map<string, GraphRow>();
  const usedUpstreams = new Map<string, UpstreamRow>();

  // Modules name their upstreams and graphs first, so their sources' aliases stay as they are.
  const moduleUpstreamKeys = new Map<string, string[]>();
  for (const module of moduleRows) {
    const own = listings.filter((listing) => listing.moduleId === module.id);
    moduleUpstreamKeys.set(
      module.id,
      own.map((listing) => {
        const graph = graphById.get(listing.upstreamId);
        const upstream = upstreamById.get(listing.upstreamId);
        if (graph !== undefined) {
          usedGraphs.set(graph.id, graph);
        } else if (upstream !== undefined) {
          usedUpstreams.set(upstream.id, upstream);
        } else {
          throw badInput(
            `The module "${module.name}" reads the unified API or an upstream that is gone, which a package can't bind.`,
          );
        }
        return keys.claim(listing.upstreamId, listing.alias);
      }),
    );
  }
  for (const concept of conceptRows) {
    const graph = graphById.get(concept.graphId);
    if (graph !== undefined) {
      usedGraphs.set(graph.id, graph);
      keys.claim(graph.id, graph.packageKey ?? graph.name);
    }
  }
  for (const graph of usedGraphs.values()) {
    for (const member of allMembers.filter((one) => one.graphId === graph.id)) {
      const upstream = upstreamById.get(member.upstreamId);
      if (upstream !== undefined) {
        usedUpstreams.set(upstream.id, upstream);
        keys.claim(upstream.id, upstream.name);
      }
    }
  }
  const slotKeyByName = new Map([...usedUpstreams.values()].map((row) => [row.name, keys.keyOf(row.id) ?? row.name]));

  const files: ExportedFile[] = [];
  const moduleKeys = new Map<string, string>();
  const manifestModules = moduleRows.map((module) => {
    const key = module.packageKey ?? module.slug;
    moduleKeys.set(module.id, key);
    const file = `modules/${key}.tsx`;
    files.push({ path: file, content: module.source });
    return {
      key,
      file,
      name: module.name,
      ...(module.description === '' ? {} : { description: module.description }),
      upstreams: moduleUpstreamKeys.get(module.id) ?? [],
    };
  });
  const manifestConcepts = conceptRows.map((concept) => {
    const key = concept.packageKey ?? slugOf(concept.name, 'concept');
    const file = `concepts/${key}.json`;
    const definition = membersToSlots(concept.definition, slotKeyByName);
    files.push({ path: file, content: `${JSON.stringify(definition, null, JSON_INDENT)}\n` });
    return { key, graph: keys.keyOf(concept.graphId) ?? '', file };
  });
  const graphSlotKeys = (graphId: string) =>
    new Map(
      allMembers
        .filter((member) => member.graphId === graphId)
        .flatMap((member) => {
          const upstream = upstreamById.get(member.upstreamId);
          const key = keys.keyOf(member.upstreamId);
          return upstream === undefined || key === undefined ? [] : [[upstream.name, key] as const];
        }),
    );
  const manifestWiring = [...usedGraphs.keys()].flatMap((graphId) =>
    wiringEntries(
      graphWiring.filter((row) => row.graphId === graphId),
      keys.keyOf(graphId) ?? '',
      graphSlotKeys(graphId),
    ),
  );
  const manifest: Manifest = {
    name: input.name,
    version: input.version ?? FIRST_VERSION,
    ...(input.description === undefined ? {} : { description: input.description }),
    slots: Object.fromEntries([...usedUpstreams.values()].map((row) => [keys.keyOf(row.id) ?? row.name, slotOf(row)])),
    graphs: [...usedGraphs.values()].map((graph) => ({
      key: keys.keyOf(graph.id) ?? graph.name,
      slots: allMembers
        .filter((member) => member.graphId === graph.id)
        .flatMap((member) => keys.keyOf(member.upstreamId) ?? []),
    })),
    concepts: manifestConcepts,
    ...(manifestWiring.length === 0 ? {} : { wiring: manifestWiring }),
    modules: manifestModules,
    pages: pageRows.map((page) => ({
      key: page.packageKey ?? page.slug,
      title: page.title,
      ...(page.layout === PageLayout.Grid ? {} : { layout: page.layout }),
      items: placed
        .filter((item) => item.pageSlug === page.slug)
        .map((item) => ({
          module: moduleKeys.get(item.moduleId) ?? '',
          columnSpan: item.columnSpan,
          ...(item.fullWidth ? { fullWidth: true } : {}),
        })),
    })),
  };
  files.unshift({ path: MANIFEST_FILE, content: `${JSON.stringify(manifest, null, JSON_INDENT)}\n` });
  // What is handed out must install: read it back as an install would.
  readPackage(new Map(files.map((file) => [file.path, file.content])));
  const archive = gzipSync(
    writeTar(files.map((file) => ({ path: `${manifest.name}/${file.path}`, content: file.content }))),
  );
  return { manifest, files, archive };
}
