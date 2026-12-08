// The dry run of an install or update: what a package would create, change, leave alone and remove, each module's
// compile against the upstreams its slots are bound to, and what stops it being applied. Nothing is written here;
// apply.ts writes exactly what a plan says.
import { createHash } from 'node:crypto';
import { errorMessage } from '@cubicecho/server-kit/graphql';
import { asc, eq, inArray } from 'drizzle-orm';
import { type GraphQLSchema, isInputObjectType, isInterfaceType, isObjectType } from 'graphql';
import { ConceptValidationError } from '../concepts/subgraph.ts';
import type { ConceptProblem } from '../concepts/validate.ts';
import { GRAPH_NAME_PATTERN } from '../core/consts.ts';
import { GRAPH_DEFAULTS, LAYOUT_DEFAULTS, MODULE_DEFAULTS } from '../core/defaults.ts';
import { ModuleStatus, PageLayout, type Upstream, type UpstreamService } from '../core/services.ts';
import type { Database } from '../db/client.ts';
import {
  concepts,
  graphs,
  graphUpstreams,
  items,
  modules,
  moduleUpstreams,
  packages,
  pages,
  upstreams as upstreamRows,
  wiringOverrides,
} from '../db/schema.ts';
import { readDefinition } from '../gateway/concept-service.ts';
import { CONCEPT_SOURCE_NAME, type WiringOverride } from '../gateway/wiring.ts';
import { parseOverride } from '../gateway/wiring-service.ts';
import { compileModule } from '../modules/compile.ts';
import type { CompileResult, CompileUpstream } from '../modules/compile-result.ts';
import {
  CONCEPTS_SOURCE_KEY,
  fileOf,
  type Manifest,
  type ManifestSlot,
  type PackageContents,
  wiringKey,
} from './manifest.ts';

/** What a plan does with one entity. */
export const PackageAction = {
  Create: 'create',
  Update: 'update',
  Unchanged: 'unchanged',
  /** The package made it, and its manifest no longer has it. */
  Delete: 'delete',
} as const;
export type PackageAction = (typeof PackageAction)[keyof typeof PackageAction];

/** The kinds of entity a package makes. */
export const PackageEntityKind = {
  Graph: 'graph',
  Concept: 'concept',
  /** A wiring override for one source of one of the package's graphs. */
  Wiring: 'wiring',
  Module: 'module',
  Page: 'page',
} as const;
export type PackageEntityKind = (typeof PackageEntityKind)[keyof typeof PackageEntityKind];

/** How the planner picked a slot's upstream, in the order it tries them. */
export const PackageBindingSource = {
  /** The binding asked for. */
  Given: 'given',
  /** The binding the installed package has. */
  Stored: 'stored',
  /** An upstream named as the slot's suggestion. */
  Suggested: 'suggested',
  /** An upstream named as the slot's key. */
  SlotName: 'slot-name',
  /** None: the slot is not bound. */
  None: 'none',
} as const;
export type PackageBindingSource = (typeof PackageBindingSource)[keyof typeof PackageBindingSource];

/** A slot and the upstream it is bound to. */
export interface PlannedSlot {
  key: string;
  slot: ManifestSlot;
  /** The bound upstream; null when no binding was given and none could be guessed. */
  upstream: Upstream | null;
  /** How the upstream was picked; none when it is not bound. */
  bindingSource: PackageBindingSource;
  /** The `requires` coordinates the bound upstream's schema lacks. */
  missing: string[];
  /** What stops the install: unbound, bound to something that is not a stored upstream, or missing coordinates. */
  problems: string[];
  /** What does not stop it: a bound upstream with no cached schema, whose documents then only have to parse. */
  warnings: string[];
}

/** One entity the manifest has, and what the plan does with it. */
interface PlannedEntity {
  /** Its key in the manifest. */
  key: string;
  /** The name it will have. */
  name: string;
  action: PackageAction;
  /** The entity this package made before, matched by key; null for a new one. */
  existingId: string | null;
}

export interface PlannedGraph extends PlannedEntity {
  /** The bound upstreams of its slots, sorted. */
  upstreamIds: string[];
}

export interface PlannedConcept extends PlannedEntity {
  graphKey: string;
  /** The definition with its members bound to upstream names. */
  definition: unknown;
  /** Why it can't be saved; empty when it can. */
  problems: ConceptProblem[];
}

/** A wiring override for one source of a package graph. Its key is `<graph>/<source>` as the manifest names them. */
export interface PlannedWiring extends PlannedEntity {
  graphKey: string;
  /** The source's name: the bound upstream's, or the concept subgraph's. */
  source: string;
  /** The override, named for the source. */
  override: WiringOverride;
}

/** One upstream of a planned module: a slot's bound upstream, or one of the package's graphs. */
export interface PlannedModuleUpstream {
  /** The slot or graph key, which the source calls it by. */
  alias: string;
  /** The bound upstream's id; null for a package graph, whose id is known once it is written. */
  upstreamId: string | null;
  /** The package graph's key, when it is one. */
  graphKey: string | null;
}

export interface PlannedModule extends PlannedEntity {
  slug: string;
  description: string;
  source: string;
  upstreams: PlannedModuleUpstream[];
  /** The source compiled against the bound schemas. A package graph that is new or changing has none yet. */
  compile: CompileResult;
  /** True when the module was edited after the package last wrote it: applying overwrites that edit. */
  locallyModified: boolean;
}

export interface PlannedPage extends PlannedEntity {
  slug: string;
  title: string;
  layout: PageLayout;
  items: { moduleKey: string; columnSpan: number; fullWidth: boolean }[];
}

/** Something the package made that its manifest no longer has. */
export interface PlannedRemoval {
  kind: PackageEntityKind;
  key: string;
  name: string;
  /** Its id; a page's slug. */
  id: string;
  /** For a module: edited after the package last wrote it. */
  locallyModified: boolean;
}

/** The installed package a plan updates. */
export type InstalledPackage = typeof packages.$inferSelect;

/** What installing or updating a package would do. */
export interface PackagePlan {
  manifest: Manifest;
  source: string;
  ref: string | null;
  commit: string | null;
  /** The package as it is installed now; null for a first install. */
  installed: InstalledPackage | null;
  slots: PlannedSlot[];
  graphs: PlannedGraph[];
  concepts: PlannedConcept[];
  wiring: PlannedWiring[];
  modules: PlannedModule[];
  pages: PlannedPage[];
  removals: PlannedRemoval[];
  /** Everything that stops the plan being applied. Empty when it can be. */
  problems: string[];
}

/** What a plan is made from. */
export interface PlanInput {
  contents: PackageContents;
  source: string;
  ref: string | null;
  commit: string | null;
  /** Slot key to an upstream id or name. A slot left out keeps its stored binding, or is guessed from its suggestion. */
  bindings: Readonly<Record<string, string>>;
}

/** What the planner reads. */
export interface PlannerDeps {
  db: Database;
  /** Every upstream, the graphs included, with their cached or served schemas. */
  upstreams: Pick<UpstreamService, 'find'>;
  /** The specifiers modules may import. */
  allowedImports: () => Promise<ReadonlySet<string>>;
}

/** The rows a package made, as they are now. */
export interface OwnedRows {
  graphs: (typeof graphs.$inferSelect & { upstreamIds: string[] })[];
  concepts: (typeof concepts.$inferSelect)[];
  wiring: (typeof wiringOverrides.$inferSelect)[];
  modules: (typeof modules.$inferSelect & { upstreams: { upstreamId: string; alias: string }[] })[];
  pages: (typeof pages.$inferSelect & { items: (typeof items.$inferSelect)[] })[];
}

/**
 * Hashes a module's source, to tell a local edit from what a package wrote.
 *
 * @param source - The TSX.
 * @returns Its sha256, hex.
 */
export function sourceHash(source: string): string {
  return createHash('sha256').update(source).digest('hex');
}

/**
 * The slug or name a package gives one of its entities.
 *
 * @param packageName - The package.
 * @param key - The entity's key.
 * @returns `<package>-<key>`.
 */
export function packageSlug(packageName: string, key: string): string {
  return `${packageName}-${key}`;
}

/**
 * Reads everything a package made.
 *
 * @param db - The database.
 * @param packageId - The package; null reads nothing.
 * @returns Its graphs, concepts, wiring overrides, modules and pages, with their upstreams and items.
 */
export async function readOwned(db: Database, packageId: string | null): Promise<OwnedRows> {
  if (packageId === null) {
    return { graphs: [], concepts: [], wiring: [], modules: [], pages: [] };
  }
  const [graphRows, conceptRows, wiringRows, moduleRows, pageRows] = await Promise.all([
    db.select().from(graphs).where(eq(graphs.packageId, packageId)),
    db.select().from(concepts).where(eq(concepts.packageId, packageId)),
    db.select().from(wiringOverrides).where(eq(wiringOverrides.packageId, packageId)),
    db.select().from(modules).where(eq(modules.packageId, packageId)),
    db.select().from(pages).where(eq(pages.packageId, packageId)),
  ]);
  const graphIds = graphRows.map((row) => row.id);
  const moduleIds = moduleRows.map((row) => row.id);
  const pageSlugs = pageRows.map((row) => row.slug);
  const [members, listings, placed] = await Promise.all([
    graphIds.length === 0 ? [] : db.select().from(graphUpstreams).where(inArray(graphUpstreams.graphId, graphIds)),
    moduleIds.length === 0
      ? []
      : db
          .select()
          .from(moduleUpstreams)
          .where(inArray(moduleUpstreams.moduleId, moduleIds))
          .orderBy(asc(moduleUpstreams.position)),
    pageSlugs.length === 0
      ? []
      : db.select().from(items).where(inArray(items.pageSlug, pageSlugs)).orderBy(asc(items.position)),
  ]);
  return {
    graphs: graphRows.map((row) => ({
      ...row,
      upstreamIds: members
        .filter((member) => member.graphId === row.id)
        .map((member) => member.upstreamId)
        .sort(),
    })),
    concepts: conceptRows,
    wiring: wiringRows,
    modules: moduleRows.map((row) => ({
      ...row,
      upstreams: listings
        .filter((listing) => listing.moduleId === row.id)
        .map((listing) => ({ upstreamId: listing.upstreamId, alias: listing.alias })),
    })),
    pages: pageRows.map((row) => ({ ...row, items: placed.filter((item) => item.pageSlug === row.slug) })),
  };
}

/**
 * Lists what a package made that a manifest no longer has.
 *
 * @param owned - What it made.
 * @param manifest - The manifest; null removes everything, as an uninstall does.
 * @returns The removals, pages first, so nothing is removed while something else still points at it.
 */
export function removalsOf(owned: OwnedRows, manifest: Manifest | null): PlannedRemoval[] {
  const keep = (list: readonly { key: string }[] | undefined) => new Set((list ?? []).map((entry) => entry.key));
  const keptPages = keep(manifest?.pages);
  const keptModules = keep(manifest?.modules);
  const keptConcepts = keep(manifest?.concepts);
  const keptWiring = new Set((manifest?.wiring ?? []).map(wiringKey));
  const keptGraphs = keep(manifest?.graphs);
  const isGone = (kept: Set<string>, key: string | null) => key === null || kept.has(key) === false;
  return [
    ...owned.pages
      .filter((row) => isGone(keptPages, row.packageKey))
      .map((row) => ({
        kind: PackageEntityKind.Page,
        key: row.packageKey ?? '',
        name: row.title,
        id: row.slug,
        locallyModified: false,
      })),
    ...owned.modules
      .filter((row) => isGone(keptModules, row.packageKey))
      .map((row) => ({
        kind: PackageEntityKind.Module,
        key: row.packageKey ?? '',
        name: row.name,
        id: row.id,
        locallyModified: isLocallyModified(row),
      })),
    ...owned.concepts
      .filter((row) => isGone(keptConcepts, row.packageKey))
      .map((row) => ({
        kind: PackageEntityKind.Concept,
        key: row.packageKey ?? '',
        name: row.name,
        id: row.id,
        locallyModified: false,
      })),
    ...owned.wiring
      .filter((row) => isGone(keptWiring, row.packageKey))
      .map((row) => ({
        kind: PackageEntityKind.Wiring,
        key: row.packageKey ?? '',
        name: row.source,
        id: row.id,
        locallyModified: false,
      })),
    ...owned.graphs
      .filter((row) => isGone(keptGraphs, row.packageKey))
      .map((row) => ({
        kind: PackageEntityKind.Graph,
        key: row.packageKey ?? '',
        name: row.name,
        id: row.id,
        locallyModified: false,
      })),
  ];
}

/**
 * Tells whether a package module was edited after the package wrote it.
 *
 * @param row - The module row.
 * @returns True when its source no longer hashes to what the package wrote.
 */
function isLocallyModified(row: { source: string; packageSourceHash: string | null }): boolean {
  return row.packageSourceHash !== null && sourceHash(row.source) !== row.packageSourceHash;
}

/**
 * Finds the schema coordinates a schema lacks.
 *
 * @param schema - The bound upstream's schema.
 * @param coordinates - `Type.field` each.
 * @returns The ones it has no such type or field for.
 */
function missingCoordinates(schema: GraphQLSchema, coordinates: readonly string[]): string[] {
  return coordinates.filter((coordinate) => {
    const [typeName = '', fieldName = ''] = coordinate.split('.');
    const type = schema.getType(typeName);
    const hasFields = isObjectType(type) || isInterfaceType(type) || isInputObjectType(type);
    return hasFields === false || type.getFields()[fieldName] === undefined;
  });
}

/**
 * Rewrites a concept's members from slot keys to the upstream names they are bound to. Each member keeps the slot
 * key as its `app` name, so the API a graph serves names it the same whatever it is bound to.
 *
 * @param definition - The definition as the package holds it.
 * @param names - The bound upstream's name, by slot key.
 * @returns The definition with its members bound.
 */
export function bindMembers(definition: unknown, names: ReadonlyMap<string, string>): unknown {
  const hasMembers =
    typeof definition === 'object' &&
    definition !== null &&
    'members' in definition &&
    Array.isArray(definition.members);
  if (hasMembers === false) {
    return definition;
  }
  const members = (definition.members as unknown[]).map((member) => {
    const slot = typeof member === 'object' && member !== null && 'upstream' in member ? member.upstream : undefined;
    const name = typeof slot === 'string' ? names.get(slot) : undefined;
    return name === undefined ? member : { app: slot, ...(member as object), upstream: name };
  });
  return { ...definition, members };
}

/**
 * Copies a JSON value with every object's keys sorted, since Postgres's jsonb does not keep the order they were
 * written in.
 *
 * @param value - A JSON value.
 * @returns The same value, keys sorted at every level.
 */
function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortedKeys);
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value).filter(([, member]) => member !== undefined);
    return Object.fromEntries(
      entries.sort(([a], [b]) => a.localeCompare(b)).map(([key, member]) => [key, sortedKeys(member)]),
    );
  }
  return value;
}

/**
 * Compares two JSON values, whatever order their keys are in.
 *
 * @param a - One.
 * @param b - The other.
 * @returns True when they hold the same.
 */
function isSameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(sortedKeys(a)) === JSON.stringify(sortedKeys(b));
}

/**
 * Plans an install or update.
 *
 * @param deps - The database, the upstreams and the import allowlist.
 * @param input - The package, where it came from, and the slot bindings asked for.
 * @returns The plan.
 */
export async function planPackage(deps: PlannerDeps, input: PlanInput): Promise<PackagePlan> {
  const { db } = deps;
  const { manifest } = input.contents;
  const [installed] = await db.select().from(packages).where(eq(packages.name, manifest.name));
  const owned = await readOwned(db, installed?.id ?? null);
  const problems: string[] = [];

  const slots = await planSlots(deps, manifest, input.bindings, installed?.bindings ?? {});
  for (const slot of slots) {
    problems.push(...slot.problems.map((problem) => `Slot "${slot.key}": ${problem}`));
  }
  const boundUpstream = new Map(
    slots.flatMap((slot) => (slot.upstream === null ? [] : [[slot.key, slot.upstream] as const])),
  );

  const plannedGraphs = await planGraphs(deps, manifest, owned, boundUpstream, problems);
  const plannedConcepts = planConcepts(input.contents, owned, plannedGraphs, boundUpstream, problems);
  const plannedWiring = await planWiring(db, manifest, owned, plannedGraphs, boundUpstream, problems);
  const plannedModules = await planModules(deps, input.contents, owned, plannedGraphs, boundUpstream, problems);
  const plannedPages = await planPages(db, manifest, owned, plannedModules, problems);
  const removals = removalsOf(owned, manifest);
  await checkRemovedGraphs(db, removals, problems);

  return {
    manifest,
    source: input.source,
    ref: input.ref,
    commit: input.commit,
    installed: installed ?? null,
    slots,
    graphs: plannedGraphs,
    concepts: plannedConcepts,
    wiring: plannedWiring,
    modules: plannedModules,
    pages: plannedPages,
    removals,
    problems,
  };
}

/**
 * Binds each slot to an upstream: the one asked for, else the one it was bound to before, else an upstream named as
 * its suggestion or its key. Then checks the upstream is a stored one with the coordinates the slot requires.
 *
 * @param deps - The upstreams.
 * @param manifest - The manifest.
 * @param asked - The bindings asked for.
 * @param stored - The bindings the installed package has.
 * @returns Each slot, bound or not.
 */
async function planSlots(
  deps: PlannerDeps,
  manifest: Manifest,
  asked: Readonly<Record<string, string>>,
  stored: Readonly<Record<string, string>>,
): Promise<PlannedSlot[]> {
  const unknownSlots = Object.keys(asked).filter((key) => manifest.slots[key] === undefined);
  const planned: PlannedSlot[] = [];
  for (const [key, slot] of Object.entries(manifest.slots)) {
    const problems: string[] = [];
    const warnings: string[] = [];
    const given = asked[key];
    const candidates =
      given === undefined
        ? [
            { name: stored[key], source: PackageBindingSource.Stored },
            { name: slot.suggest?.name, source: PackageBindingSource.Suggested },
            { name: key, source: PackageBindingSource.SlotName },
          ]
        : [{ name: given, source: PackageBindingSource.Given }];
    let upstream: Upstream | null = null;
    let bindingSource: PackageBindingSource = PackageBindingSource.None;
    for (const candidate of candidates) {
      upstream = candidate.name === undefined ? null : await deps.upstreams.find(candidate.name);
      if (upstream !== null) {
        bindingSource = candidate.source;
        break;
      }
    }
    if (upstream === null) {
      problems.push(
        given === undefined
          ? 'It is not bound. Bind it to an upstream, or add one first (its suggestion says what).'
          : `There is no upstream "${given}".`,
      );
    } else if (upstream.builtIn === true) {
      problems.push(
        `"${upstream.name}" is built in. Bind a slot to an upstream you added; graphs are the package's own.`,
      );
      upstream = null;
      bindingSource = PackageBindingSource.None;
    }
    const schema = upstream?.schema?.schema ?? null;
    const missing = schema === null ? [] : missingCoordinates(schema, slot.requires ?? []);
    if (missing.length > 0) {
      problems.push(`"${upstream?.name}" has no ${missing.join(', ')}.`);
    }
    if (upstream !== null && schema === null) {
      warnings.push(`"${upstream.name}" has no cached schema, so its requirements and documents can't be checked.`);
    }
    planned.push({ key, slot, upstream, bindingSource, missing, problems, warnings });
  }
  for (const key of unknownSlots) {
    planned.push({
      key,
      slot: {},
      upstream: null,
      bindingSource: PackageBindingSource.None,
      missing: [],
      problems: ['The package has no such slot.'],
      warnings: [],
    });
  }
  return planned;
}

/**
 * Plans the graphs: named as the manifest says, or `<package>-<key>`, each grouping its slots' upstreams.
 *
 * @param deps - The database and upstreams.
 * @param manifest - The manifest.
 * @param owned - What the package made before.
 * @param bound - Each bound slot's upstream.
 * @param problems - Where blocking problems go.
 * @returns The planned graphs.
 */
async function planGraphs(
  deps: PlannerDeps,
  manifest: Manifest,
  owned: OwnedRows,
  bound: ReadonlyMap<string, Upstream>,
  problems: string[],
): Promise<PlannedGraph[]> {
  const others = await deps.db.select({ id: graphs.id, name: graphs.name }).from(graphs);
  const upstreamNames = new Set(
    (await deps.db.select({ name: upstreamRows.name }).from(upstreamRows)).map((row) => row.name),
  );
  return (manifest.graphs ?? []).map((graph) => {
    const name = graph.name ?? packageSlug(manifest.name, graph.key);
    const existing = owned.graphs.find((row) => row.packageKey === graph.key);
    const upstreamIds = [...new Set(graph.slots.flatMap((slot) => bound.get(slot)?.id ?? []))].sort();
    const isValid = GRAPH_NAME_PATTERN.test(name) && name.length <= GRAPH_DEFAULTS.maxNameChars;
    if (isValid === false) {
      problems.push(
        `Graph "${graph.key}": "${name}" is not a graph name (1–${GRAPH_DEFAULTS.maxNameChars} lowercase letters, digits or dashes).`,
      );
    }
    const namesake = others.find((other) => other.name === name && other.id !== existing?.id);
    if (namesake !== undefined || upstreamNames.has(name)) {
      problems.push(`Graph "${graph.key}": the name "${name}" is taken by another graph or an upstream.`);
    }
    const isSame = existing !== undefined && existing.name === name && isSameJson(existing.upstreamIds, upstreamIds);
    return {
      key: graph.key,
      name,
      action: existing === undefined ? PackageAction.Create : isSame ? PackageAction.Unchanged : PackageAction.Update,
      existingId: existing?.id ?? null,
      upstreamIds,
    };
  });
}

/**
 * Plans the concepts: each definition bound to its graph's upstreams and checked against their schemas.
 *
 * @param contents - The package.
 * @param owned - What the package made before.
 * @param plannedGraphs - The planned graphs.
 * @param bound - Each bound slot's upstream.
 * @param problems - Where blocking problems go.
 * @returns The planned concepts.
 */
function planConcepts(
  contents: PackageContents,
  owned: OwnedRows,
  plannedGraphs: readonly PlannedGraph[],
  bound: ReadonlyMap<string, Upstream>,
  problems: string[],
): PlannedConcept[] {
  const names = new Map([...bound].map(([slot, upstream]) => [slot, upstream.name] as const));
  return (contents.manifest.concepts ?? []).map((entry) => {
    const slots = contents.manifest.graphs?.find((graph) => graph.key === entry.graph)?.slots ?? [];
    const graphUpstreamList = slots.flatMap((slot) => bound.get(slot) ?? []);
    const definition = bindMembers(contents.concepts.get(entry.key), names);
    const read = readDefinition(definition, graphUpstreamList);
    const name = read.concept?.name ?? entry.key;
    if (read.problems.length > 0) {
      problems.push(`Concept "${entry.key}": ${new ConceptValidationError(read.problems).message}`);
    }
    const existing = owned.concepts.find((row) => row.packageKey === entry.key);
    const graphId = plannedGraphs.find((graph) => graph.key === entry.graph)?.existingId ?? null;
    const isSame =
      existing !== undefined &&
      existing.graphId === graphId &&
      existing.name === name &&
      isSameJson(existing.definition, definition);
    return {
      key: entry.key,
      name,
      action: existing === undefined ? PackageAction.Create : isSame ? PackageAction.Unchanged : PackageAction.Update,
      existingId: existing?.id ?? null,
      graphKey: entry.graph,
      definition,
      problems: read.problems,
    };
  });
}

/**
 * Plans the wiring overrides: each source named by its bound upstream, or the concept subgraph's name, and checked
 * as setting it by hand would check it. An override the package did not write, already on the source in its graph,
 * is replaced and taken over.
 *
 * @param db - The database.
 * @param manifest - The manifest.
 * @param owned - What the package made before.
 * @param plannedGraphs - The planned graphs.
 * @param bound - Each bound slot's upstream.
 * @param problems - Where blocking problems go.
 * @returns The planned overrides.
 */
async function planWiring(
  db: Database,
  manifest: Manifest,
  owned: OwnedRows,
  plannedGraphs: readonly PlannedGraph[],
  bound: ReadonlyMap<string, Upstream>,
  problems: string[],
): Promise<PlannedWiring[]> {
  const entries = manifest.wiring ?? [];
  const graphIds = plannedGraphs.flatMap((graph) => graph.existingId ?? []);
  const inGraphs =
    entries.length === 0 || graphIds.length === 0
      ? []
      : await db.select().from(wiringOverrides).where(inArray(wiringOverrides.graphId, graphIds));
  return entries.map((entry) => {
    const key = wiringKey(entry);
    const graph = plannedGraphs.find((one) => one.key === entry.graph);
    const graphId = graph?.existingId ?? null;
    const isConcepts = entry.source === CONCEPTS_SOURCE_KEY;
    // An unbound slot is already a problem of its own; its key stands in for the name.
    const source = isConcepts ? CONCEPT_SOURCE_NAME : (bound.get(entry.source)?.name ?? entry.source);
    let override: WiringOverride = { ...entry.override, upstream: source };
    try {
      override = parseOverride(source, entry.override);
    } catch (error) {
      problems.push(`Wiring "${key}": ${errorMessage(error)}`);
    }
    const ownedRow = owned.wiring.find((row) => row.packageKey === key);
    const existing = ownedRow ?? inGraphs.find((row) => row.graphId === graphId && row.source === source);
    const isSame =
      ownedRow !== undefined &&
      ownedRow.graphId === graphId &&
      ownedRow.source === source &&
      isSameJson(ownedRow.override, override);
    return {
      key,
      name: `${source} in ${graph?.name ?? entry.graph}`,
      action: existing === undefined ? PackageAction.Create : isSame ? PackageAction.Unchanged : PackageAction.Update,
      existingId: existing?.id ?? null,
      graphKey: entry.graph,
      source,
      override,
    };
  });
}

/**
 * Plans the modules: each compiled against its bound upstreams, by the aliases its source uses.
 *
 * @param deps - The database, upstreams and import allowlist.
 * @param contents - The package.
 * @param owned - What the package made before.
 * @param plannedGraphs - The planned graphs.
 * @param bound - Each bound slot's upstream.
 * @param problems - Where blocking problems go.
 * @returns The planned modules.
 */
async function planModules(
  deps: PlannerDeps,
  contents: PackageContents,
  owned: OwnedRows,
  plannedGraphs: readonly PlannedGraph[],
  bound: ReadonlyMap<string, Upstream>,
  problems: string[],
): Promise<PlannedModule[]> {
  const { manifest } = contents;
  const allowedImports = await deps.allowedImports();
  const slugs = await deps.db.select({ id: modules.id, slug: modules.slug }).from(modules);
  const planned: PlannedModule[] = [];
  for (const entry of manifest.modules) {
    const slug = packageSlug(manifest.name, entry.key);
    const name = (entry.name ?? entry.key).trim();
    const source = fileOf(contents, entry.file);
    const existing = owned.modules.find((row) => row.packageKey === entry.key);
    const label = `Module "${entry.key}"`;
    if (slugs.some((row) => row.slug === slug && row.id !== existing?.id)) {
      problems.push(`${label}: another module already has the slug "${slug}".`);
    }
    if (name === '' || name.length > MODULE_DEFAULTS.maxNameChars) {
      problems.push(`${label}: its name is 1–${MODULE_DEFAULTS.maxNameChars} characters.`);
    }
    if (source.length > MODULE_DEFAULTS.maxSourceChars) {
      problems.push(`${label}: its source is over ${MODULE_DEFAULTS.maxSourceChars} characters.`);
    }
    if (entry.upstreams.length > MODULE_DEFAULTS.maxUpstreams) {
      problems.push(`${label}: a module reads at most ${MODULE_DEFAULTS.maxUpstreams} upstreams.`);
    }
    const upstreams: PlannedModuleUpstream[] = [];
    const compileUpstreams: CompileUpstream[] = [];
    for (const alias of entry.upstreams) {
      const graph = plannedGraphs.find((one) => one.key === alias);
      if (graph === undefined) {
        const upstream = bound.get(alias) ?? null;
        upstreams.push({ alias, upstreamId: upstream?.id ?? null, graphKey: null });
        compileUpstreams.push({ alias, schema: upstream?.schema?.schema ?? null });
        continue;
      }
      // A graph that is new or changing serves a new schema once it composes; its modules are checked again then.
      const isServing = graph.existingId !== null && graph.action === PackageAction.Unchanged;
      const served = isServing ? await deps.upstreams.find(graph.existingId ?? '') : null;
      upstreams.push({ alias, upstreamId: graph.existingId, graphKey: graph.key });
      compileUpstreams.push({ alias, schema: served?.schema?.schema ?? null });
    }
    const compile = await compileModule({ source, fileName: slug, upstreams: compileUpstreams, allowedImports });
    const description = entry.description?.trim() ?? '';
    const status = compile.ok ? ModuleStatus.Ready : ModuleStatus.Failed;
    const isSame =
      existing !== undefined &&
      existing.name === name &&
      existing.description === description &&
      existing.source === source &&
      existing.status === status &&
      isSameJson(existing.errors, compile.errors) &&
      isSameJson(
        existing.upstreams,
        upstreams.map((upstream) => ({ upstreamId: upstream.upstreamId, alias: upstream.alias })),
      );
    planned.push({
      key: entry.key,
      name,
      action: existing === undefined ? PackageAction.Create : isSame ? PackageAction.Unchanged : PackageAction.Update,
      existingId: existing?.id ?? null,
      slug,
      description,
      source,
      upstreams,
      compile,
      locallyModified: existing !== undefined && isLocallyModified(existing),
    });
  }
  return planned;
}

/**
 * Plans the pages: slugged `<package>-<key>`, with the package's modules placed as the manifest lists them.
 *
 * @param db - The database.
 * @param manifest - The manifest.
 * @param owned - What the package made before.
 * @param plannedModules - The planned modules.
 * @param problems - Where blocking problems go.
 * @returns The planned pages.
 */
async function planPages(
  db: Database,
  manifest: Manifest,
  owned: OwnedRows,
  plannedModules: readonly PlannedModule[],
  problems: string[],
): Promise<PlannedPage[]> {
  const taken = await db.select({ slug: pages.slug, packageId: pages.packageId }).from(pages);
  return (manifest.pages ?? []).map((page) => {
    const slug = packageSlug(manifest.name, page.key);
    const existing = owned.pages.find((row) => row.packageKey === page.key);
    const isTaken = taken.some((row) => row.slug === slug) && existing?.slug !== slug;
    if (isTaken) {
      problems.push(`Page "${page.key}": another page already has the slug "${slug}".`);
    }
    const pageItems = page.items.map((item) => ({
      moduleKey: item.module,
      columnSpan: item.columnSpan ?? LAYOUT_DEFAULTS.newItemColumns,
      fullWidth: item.fullWidth ?? false,
    }));
    for (const item of pageItems.filter((one) => one.columnSpan > LAYOUT_DEFAULTS.maxColumns)) {
      problems.push(`Page "${page.key}": "${item.moduleKey}" is wider than ${LAYOUT_DEFAULTS.maxColumns} columns.`);
    }
    const moduleKeyOf = (moduleId: string) =>
      plannedModules.find((module) => module.existingId === moduleId)?.key ?? null;
    const layout = page.layout ?? PageLayout.Grid;
    const isSame =
      existing !== undefined &&
      existing.title === page.title &&
      existing.layout === layout &&
      isSameJson(
        existing.items.map((item) => ({
          moduleKey: moduleKeyOf(item.moduleId),
          columnSpan: item.columnSpan,
          fullWidth: item.fullWidth,
        })),
        pageItems,
      );
    return {
      key: page.key,
      name: page.title,
      action: existing === undefined ? PackageAction.Create : isSame ? PackageAction.Unchanged : PackageAction.Update,
      existingId: existing?.slug ?? null,
      slug,
      title: page.title,
      layout,
      items: pageItems,
    };
  });
}

/**
 * Refuses to remove a package graph that modules from outside the package are written against.
 *
 * @param db - The database.
 * @param removals - What would be removed.
 * @param problems - Where blocking problems go.
 */
export async function checkRemovedGraphs(
  db: Database,
  removals: readonly PlannedRemoval[],
  problems: string[],
): Promise<void> {
  const removedModules = new Set(removals.filter((one) => one.kind === PackageEntityKind.Module).map((one) => one.id));
  for (const removal of removals.filter((one) => one.kind === PackageEntityKind.Graph)) {
    const readers = await db
      .select({ id: modules.id, name: modules.name })
      .from(moduleUpstreams)
      .innerJoin(modules, eq(modules.id, moduleUpstreams.moduleId))
      .where(eq(moduleUpstreams.upstreamId, removal.id));
    const kept = readers.filter((reader) => removedModules.has(reader.id) === false);
    if (kept.length > 0) {
      problems.push(
        `Graph "${removal.key}": modules are written against it: ${kept.map((one) => one.name).join(', ')}. Delete or move them first.`,
      );
    }
  }
}
