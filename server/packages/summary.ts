// A plan as people and agents read it: one flat list of changes, the slots with what they are bound to, and what
// blocks it. The admin API and the MCP tools both answer with this shape.
import type { CompileError } from '../modules/compile-result.ts';
import { PackageAction, type PackageBindingSource, PackageEntityKind, type PackagePlan } from './plan.ts';

/** One entity a plan touches. */
export interface PlanChange {
  kind: PackageEntityKind;
  key: string;
  name: string;
  action: PackageAction;
  /** A module edited since the package last wrote it: applying overwrites that edit. */
  locallyModified: boolean;
  /** A module's compile against the bound schemas. */
  compileErrors: CompileError[];
  /** A concept's problems. */
  problems: string[];
}

/** One slot and its binding. */
export interface PlanSlot {
  key: string;
  description: string;
  requires: string[];
  /** The bound upstream, or null. */
  upstreamId: string | null;
  upstreamName: string | null;
  /** How the planner picked the upstream: asked for, kept, guessed from the suggestion or the key, or none. */
  bindingSource: PackageBindingSource;
  missing: string[];
  problems: string[];
  warnings: string[];
  /** What the package suggests binding it to: a name, URL, kind and the header names it needs. */
  suggest: { name: string | null; url: string | null; kind: string | null; headers: string[] } | null;
}

/** What installing or updating a package would do. */
export interface PlanSummary {
  name: string;
  version: string;
  description: string;
  source: string;
  ref: string | null;
  commit: string | null;
  /** The installed version and commit; null for a first install. */
  installedVersion: string | null;
  installedCommit: string | null;
  /** The ref the installed package was fetched at; null for a first install or a local directory. */
  installedRef: string | null;
  /** True when nothing blocks applying it. */
  canApply: boolean;
  slots: PlanSlot[];
  changes: PlanChange[];
  problems: string[];
}

/**
 * Flattens a plan for reading.
 *
 * @param plan - The plan.
 * @returns The summary: graphs, concepts, wiring overrides, modules, pages, then removals.
 */
export function summarizePlan(plan: PackagePlan): PlanSummary {
  const plain = { locallyModified: false, compileErrors: [], problems: [] };
  const changes: PlanChange[] = [
    ...plan.graphs.map((one) => ({
      ...plain,
      kind: PackageEntityKind.Graph,
      key: one.key,
      name: one.name,
      action: one.action,
    })),
    ...plan.concepts.map((one) => ({
      ...plain,
      kind: PackageEntityKind.Concept,
      key: one.key,
      name: one.name,
      action: one.action,
      problems: one.problems.map((problem) => problem.message),
    })),
    ...plan.wiring.map((one) => ({
      ...plain,
      kind: PackageEntityKind.Wiring,
      key: one.key,
      name: one.name,
      action: one.action,
    })),
    ...plan.modules.map((one) => ({
      ...plain,
      kind: PackageEntityKind.Module,
      key: one.key,
      name: one.name,
      action: one.action,
      locallyModified: one.locallyModified,
      compileErrors: one.compile.errors,
    })),
    ...plan.pages.map((one) => ({
      ...plain,
      kind: PackageEntityKind.Page,
      key: one.key,
      name: one.name,
      action: one.action,
    })),
    ...plan.removals.map((one) => ({
      ...plain,
      kind: one.kind,
      key: one.key,
      name: one.name,
      action: PackageAction.Delete,
      locallyModified: one.locallyModified,
    })),
  ];
  return {
    name: plan.manifest.name,
    version: plan.manifest.version,
    description: plan.manifest.description ?? '',
    source: plan.source,
    ref: plan.ref,
    commit: plan.commit,
    installedVersion: plan.installed?.version ?? null,
    installedCommit: plan.installed?.commit ?? null,
    installedRef: plan.installed?.ref ?? null,
    canApply: plan.problems.length === 0,
    slots: plan.slots.map((slot) => ({
      key: slot.key,
      description: slot.slot.description ?? '',
      requires: slot.slot.requires ?? [],
      upstreamId: slot.upstream?.id ?? null,
      upstreamName: slot.upstream?.name ?? null,
      bindingSource: slot.bindingSource,
      missing: slot.missing,
      problems: slot.problems,
      warnings: slot.warnings,
      suggest:
        slot.slot.suggest === undefined
          ? null
          : {
              name: slot.slot.suggest.name ?? null,
              url: slot.slot.suggest.url ?? null,
              kind: slot.slot.suggest.kind ?? null,
              headers: slot.slot.suggest.headers ?? [],
            },
    })),
    changes,
    problems: plan.problems,
  };
}
