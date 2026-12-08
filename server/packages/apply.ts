// Writes a plan in one transaction: the package's row (so everything it makes can point at it), its removals, then
// graphs → concepts → wiring → modules → pages, each through its service's write with the package as owner. The plan has
// already checked and compiled everything. The events the services would send are returned for the caller to send
// once the transaction has committed.
import { eq } from 'drizzle-orm';
import { GraphChange, type GraphEvent, type SourcesChange } from '../core/services.ts';
import type { Database } from '../db/client.ts';
import { packages } from '../db/schema.ts';
import { removeConcept, writeConcept } from '../gateway/concept-service.ts';
import { removeGraph, writeGraph } from '../gateway/graph-service.ts';
import { removeWiringOverride, writeWiringOverride } from '../gateway/wiring-service.ts';
import { removeModule, writeModule } from '../modules/module-service.ts';
import { removePage, replaceItems, writePage } from '../pages/page-service.ts';
import {
  type InstalledPackage,
  type OwnedRows,
  PackageAction,
  PackageEntityKind,
  type PackagePlan,
  type PlannedRemoval,
  sourceHash,
} from './plan.ts';

/** What a write changed, for the caller to announce once it has committed. */
export interface AppliedChanges {
  /** The package's row as written. */
  record: InstalledPackage;
  /** Graphs added, changed or removed. */
  graphEvents: GraphEvent[];
  /** Graphs whose concepts or wiring overrides changed. */
  sourcesChanges: SourcesChange[];
}

/** Each kind's removal, through its service's write. */
const REMOVERS: Readonly<Record<PackageEntityKind, (db: Database, id: string) => Promise<boolean>>> = {
  [PackageEntityKind.Page]: removePage,
  [PackageEntityKind.Module]: removeModule,
  [PackageEntityKind.Concept]: removeConcept,
  [PackageEntityKind.Wiring]: removeWiringOverride,
  [PackageEntityKind.Graph]: removeGraph,
};

/**
 * Removes what a package made, in the plan's order: pages first and graphs last.
 *
 * @param tx - The transaction open on the database.
 * @param removals - What to remove.
 * @param owned - What the package made, for the graphs of the removed concepts and overrides.
 * @returns The events the removals make.
 */
async function remove(
  tx: Database,
  removals: readonly PlannedRemoval[],
  owned: Pick<OwnedRows, 'concepts' | 'wiring'>,
): Promise<Pick<AppliedChanges, 'graphEvents' | 'sourcesChanges'>> {
  for (const removal of removals) {
    await REMOVERS[removal.kind](tx, removal.id);
  }
  const idsOf = (kind: PackageEntityKind) => removals.filter((one) => one.kind === kind).map((one) => one.id);
  const conceptIds = idsOf(PackageEntityKind.Concept);
  const wiringIds = idsOf(PackageEntityKind.Wiring);
  const graphIds = idsOf(PackageEntityKind.Graph);
  const graphEvents = removals
    .filter((one) => one.kind === PackageEntityKind.Graph)
    .map((one) => ({ change: GraphChange.Removed, id: one.id, name: one.name, previousName: one.name }));
  // A removed graph takes its concepts and wiring with it, and its own event recomposes what served them.
  const isKeptGraph = (graphId: string | null) => graphId !== null && graphIds.includes(graphId) === false;
  const sourcesChanges = [
    ...owned.concepts
      .filter((row) => conceptIds.includes(row.id) && isKeptGraph(row.graphId))
      .map((row) => ({ scope: row.graphId, reason: `concept ${row.name} removed` })),
    ...owned.wiring
      .filter((row) => wiringIds.includes(row.id) && isKeptGraph(row.graphId))
      .map((row) => ({ scope: row.graphId, reason: `wiring override for ${row.source} cleared` })),
  ];
  return { graphEvents, sourcesChanges };
}

/**
 * Writes a plan. The caller has checked it has no problems.
 *
 * @param db - The database.
 * @param plan - The plan.
 * @param owned - What the package made before, as the plan read it.
 * @returns The package's row and what to announce.
 */
export async function applyPlan(db: Database, plan: PackagePlan, owned: OwnedRows): Promise<AppliedChanges> {
  const { manifest } = plan;
  const bindings = Object.fromEntries(
    plan.slots.flatMap((slot) => (slot.upstream === null ? [] : [[slot.key, slot.upstream.id]])),
  );
  return db.transaction(async (tx) => {
    const values = {
      name: manifest.name,
      version: manifest.version,
      source: plan.source,
      ref: plan.ref,
      commit: plan.commit,
      manifest,
      bindings,
    };
    const [record] = await tx
      .insert(packages)
      .values(values)
      .onConflictDoUpdate({ target: packages.name, set: { ...values, updatedAt: new Date() } })
      .returning();
    if (record === undefined) {
      throw new Error('The package write returned no row.');
    }
    const ownerOf = (packageKey: string) => ({ packageId: record.id, packageKey });
    const removed = await remove(tx, plan.removals, owned);
    const graphEvents = [...removed.graphEvents];
    const sourcesChanges = [...removed.sourcesChanges];

    const graphIds = new Map<string, string>();
    for (const graph of plan.graphs) {
      if (graph.action === PackageAction.Unchanged && graph.existingId !== null) {
        graphIds.set(graph.key, graph.existingId);
        continue;
      }
      const { name, upstreamIds, existingId } = graph;
      const { id } = await writeGraph(tx, { name, upstreamIds, existingId, owner: ownerOf(graph.key) });
      graphIds.set(graph.key, id);
      const previousName = owned.graphs.find((row) => row.id === id)?.name ?? name;
      const change = graph.action === PackageAction.Create ? GraphChange.Added : GraphChange.Updated;
      graphEvents.push({ change, id, name, previousName });
    }

    for (const concept of plan.concepts.filter((one) => one.action !== PackageAction.Unchanged)) {
      const graphId = graphIds.get(concept.graphKey) ?? '';
      const { name, definition, existingId } = concept;
      await writeConcept(tx, { graphId, name, definition, existingId, owner: ownerOf(concept.key) });
      sourcesChanges.push({ scope: graphId, reason: `concept ${name} saved by package ${manifest.name}` });
    }

    for (const wiring of plan.wiring.filter((one) => one.action !== PackageAction.Unchanged)) {
      const graphId = graphIds.get(wiring.graphKey) ?? '';
      const { source, override, existingId } = wiring;
      await writeWiringOverride(tx, { graphId, source, override, existingId, owner: ownerOf(wiring.key) });
      sourcesChanges.push({ scope: graphId, reason: `wiring override for ${source} set by package ${manifest.name}` });
    }

    const moduleIds = new Map<string, string>();
    for (const module of plan.modules) {
      if (module.action === PackageAction.Unchanged && module.existingId !== null) {
        moduleIds.set(module.key, module.existingId);
        continue;
      }
      const { slug, name, description, source, compile } = module;
      const { id } = await writeModule(tx, {
        slug,
        name,
        description,
        source,
        compile,
        upstreams: module.upstreams.map((upstream) => ({
          upstreamId: upstream.upstreamId ?? graphIds.get(upstream.graphKey ?? '') ?? '',
          alias: upstream.alias,
        })),
        existing: owned.modules.find((row) => row.id === module.existingId) ?? null,
        owner: { ...ownerOf(module.key), sourceHash: sourceHash(source) },
      });
      moduleIds.set(module.key, id);
    }

    for (const page of plan.pages.filter((one) => one.action !== PackageAction.Unchanged)) {
      const { slug, title, layout } = page;
      await writePage(tx, { slug, title, layout, isNew: page.existingId === null, owner: ownerOf(page.key) });
      // A package page holds what its manifest places; items a person added to it go with an update.
      const placed = page.items.map(({ moduleKey, columnSpan, fullWidth }) => ({
        moduleId: moduleIds.get(moduleKey) ?? '',
        columnSpan,
        fullWidth,
      }));
      await replaceItems(tx, slug, placed);
    }
    return { record, graphEvents, sourcesChanges };
  });
}

/**
 * Removes a package and everything it made, in one transaction.
 *
 * @param db - The database.
 * @param record - The package's row.
 * @param removals - Everything it made.
 * @param owned - The same, as rows.
 * @returns What to announce once it has committed.
 */
export async function removePackage(
  db: Database,
  record: InstalledPackage,
  removals: readonly PlannedRemoval[],
  owned: OwnedRows,
): Promise<AppliedChanges> {
  return db.transaction(async (tx) => {
    const removed = await remove(tx, removals, owned);
    await tx.delete(packages).where(eq(packages.id, record.id));
    return { record, ...removed };
  });
}
