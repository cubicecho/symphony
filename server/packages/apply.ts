// Writes a plan in one transaction: the package's row (so everything it makes can point at it), its removals, then
// graphs → concepts → modules → pages. The rows are written here directly, matched by package and key: the graph,
// module and page services' saves (by name or slug) each write through the database on their own, so they can't
// join this transaction, and they don't set the package columns. The events those services send are returned for
// the caller to send once the transaction has committed.
//
// TODO(packages): write through the services once their saves take a transaction and the package columns.
import { eq, inArray } from 'drizzle-orm';
import { GraphChange, type GraphEvent, ModuleStatus, type SourcesChange } from '../core/services.ts';
import type { Database } from '../db/client.ts';
import { concepts, graphs, graphUpstreams, items, modules, moduleUpstreams, packages, pages } from '../db/schema.ts';
import {
  type InstalledPackage,
  type OwnedRows,
  PackageAction,
  PackageEntityKind,
  type PackagePlan,
  type PlannedRemoval,
  sourceHash,
} from './plan.ts';

/** A transaction, which takes the same queries as the database. */
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/** What a write changed, for the caller to announce once it has committed. */
export interface AppliedChanges {
  /** The package's row as written. */
  record: InstalledPackage;
  /** Graphs added, changed or removed. */
  graphEvents: GraphEvent[];
  /** Graphs whose concepts changed. */
  conceptChanges: SourcesChange[];
}

/**
 * Removes what a package made, pages first and graphs last.
 *
 * @param tx - The transaction.
 * @param removals - What to remove.
 * @param owned - What the package made, for the removed graphs' and concepts' graphs.
 * @returns The events the removals make.
 */
async function remove(
  tx: Transaction,
  removals: readonly PlannedRemoval[],
  owned: Pick<OwnedRows, 'concepts'>,
): Promise<Pick<AppliedChanges, 'graphEvents' | 'conceptChanges'>> {
  const idsOf = (kind: PackageEntityKind) => removals.filter((one) => one.kind === kind).map((one) => one.id);
  const pageSlugs = idsOf(PackageEntityKind.Page);
  const moduleIds = idsOf(PackageEntityKind.Module);
  const conceptIds = idsOf(PackageEntityKind.Concept);
  const graphIds = idsOf(PackageEntityKind.Graph);
  if (pageSlugs.length > 0) {
    await tx.delete(pages).where(inArray(pages.slug, pageSlugs));
  }
  if (moduleIds.length > 0) {
    await tx.delete(modules).where(inArray(modules.id, moduleIds));
  }
  if (conceptIds.length > 0) {
    await tx.delete(concepts).where(inArray(concepts.id, conceptIds));
  }
  if (graphIds.length > 0) {
    await tx.delete(graphs).where(inArray(graphs.id, graphIds));
  }
  const graphEvents = removals
    .filter((one) => one.kind === PackageEntityKind.Graph)
    .map((one) => ({ change: GraphChange.Removed, id: one.id, name: one.name, previousName: one.name }));
  // A removed graph takes its concepts with it, and its own event recomposes what served them.
  const conceptChanges = owned.concepts
    .filter((row) => conceptIds.includes(row.id) && graphIds.includes(row.graphId) === false)
    .map((row) => ({ scope: row.graphId, reason: `concept ${row.name} removed` }));
  return { graphEvents, conceptChanges };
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
    const owner = { packageId: record.id };
    const removed = await remove(tx, plan.removals, owned);
    const graphEvents = [...removed.graphEvents];
    const conceptChanges = [...removed.conceptChanges];

    const graphIds = new Map<string, string>();
    for (const graph of plan.graphs) {
      let id = graph.existingId;
      if (graph.action === PackageAction.Create) {
        const [row] = await tx
          .insert(graphs)
          .values({ name: graph.name, ...owner, packageKey: graph.key })
          .returning({ id: graphs.id });
        id = row?.id ?? null;
      } else if (graph.action === PackageAction.Update && id !== null) {
        await tx.update(graphs).set({ name: graph.name }).where(eq(graphs.id, id));
      }
      if (id === null) {
        throw new Error(`The graph ${graph.name} write returned no row.`);
      }
      graphIds.set(graph.key, id);
      if (graph.action === PackageAction.Unchanged) {
        continue;
      }
      await tx.delete(graphUpstreams).where(eq(graphUpstreams.graphId, id));
      if (graph.upstreamIds.length > 0) {
        await tx.insert(graphUpstreams).values(graph.upstreamIds.map((upstreamId) => ({ graphId: id, upstreamId })));
      }
      const previousName = owned.graphs.find((row) => row.id === id)?.name ?? graph.name;
      const change = graph.action === PackageAction.Create ? GraphChange.Added : GraphChange.Updated;
      graphEvents.push({ change, id, name: graph.name, previousName });
    }

    for (const concept of plan.concepts.filter((one) => one.action !== PackageAction.Unchanged)) {
      const graphId = graphIds.get(concept.graphKey) ?? '';
      const row = { graphId, name: concept.name, definition: concept.definition };
      if (concept.existingId === null) {
        await tx.insert(concepts).values({ ...row, ...owner, packageKey: concept.key });
      } else {
        await tx
          .update(concepts)
          .set({ ...row, updatedAt: new Date() })
          .where(eq(concepts.id, concept.existingId));
      }
      conceptChanges.push({ scope: graphId, reason: `concept ${concept.name} saved by package ${manifest.name}` });
    }

    const moduleIds = new Map<string, string>();
    for (const module of plan.modules) {
      const row = {
        slug: module.slug,
        name: module.name,
        description: module.description,
        source: module.source,
        compiled: module.compile.compiled,
        status: module.compile.ok ? ModuleStatus.Ready : ModuleStatus.Failed,
        errors: module.compile.errors,
        packageSourceHash: sourceHash(module.source),
      };
      let id = module.existingId;
      if (module.action === PackageAction.Create) {
        const [written] = await tx
          .insert(modules)
          .values({ ...row, ...owner, packageKey: module.key })
          .returning({ id: modules.id });
        id = written?.id ?? null;
      } else if (module.action === PackageAction.Update && id !== null) {
        const version = (owned.modules.find((one) => one.id === id)?.version ?? 0) + 1;
        await tx
          .update(modules)
          .set({ ...row, version })
          .where(eq(modules.id, id));
      }
      if (id === null) {
        throw new Error(`The module ${module.name} write returned no row.`);
      }
      moduleIds.set(module.key, id);
      if (module.action === PackageAction.Unchanged) {
        continue;
      }
      const moduleId = id;
      await tx.delete(moduleUpstreams).where(eq(moduleUpstreams.moduleId, moduleId));
      await tx.insert(moduleUpstreams).values(
        module.upstreams.map((upstream, position) => ({
          moduleId,
          upstreamId: upstream.upstreamId ?? graphIds.get(upstream.graphKey ?? '') ?? '',
          position,
          alias: upstream.alias,
        })),
      );
    }

    const pageCount = (await tx.select({ slug: pages.slug }).from(pages)).length;
    let position = pageCount;
    for (const page of plan.pages.filter((one) => one.action !== PackageAction.Unchanged)) {
      if (page.existingId === null) {
        await tx.insert(pages).values({ slug: page.slug, title: page.title, position, ...owner, packageKey: page.key });
        position += 1;
      } else {
        await tx.update(pages).set({ title: page.title }).where(eq(pages.slug, page.existingId));
      }
      // A package page holds what its manifest places; items a person added to it go with an update.
      await tx.delete(items).where(eq(items.pageSlug, page.slug));
      if (page.items.length > 0) {
        await tx.insert(items).values(
          page.items.map((item, index) => ({
            pageSlug: page.slug,
            moduleId: moduleIds.get(item.moduleKey) ?? '',
            position: index,
            columnSpan: item.columnSpan,
            fullWidth: item.fullWidth,
          })),
        );
      }
    }
    return { record, graphEvents, conceptChanges };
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
