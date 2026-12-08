// The packages: fetched, planned and applied as one, and removed with everything they made. Each write announces
// its graph and concept changes once it has committed, as the graph and concept services do, so the gateways
// recompose and modules are checked again.
import { conflict, notFound } from '@cubicecho/server-kit/graphql';
import { asc, eq } from 'drizzle-orm';
import { badInputWith } from '../core/errors.ts';
import type { EventFeed } from '../core/events.ts';
import type {
  AppliedPackage,
  GraphEvent,
  PackageRecord,
  PackageService,
  SourcesChange,
  UpstreamService,
} from '../core/services.ts';
import type { Database } from '../db/client.ts';
import { packages } from '../db/schema.ts';
import { loadAllowedImports } from '../modules/allowlist.ts';
import { type AppliedChanges, applyPlan, removePackage } from './apply.ts';
import { exportPackage } from './export.ts';
import type { PackageFetcher } from './fetch.ts';
import { type Manifest, manifestSchema, readPackage } from './manifest.ts';
import {
  checkRemovedGraphs,
  type InstalledPackage,
  type PackagePlan,
  planPackage,
  readOwned,
  removalsOf,
} from './plan.ts';

/** What the service talks to. */
export interface PackageServiceDeps {
  db: Database;
  /** Every upstream, the graphs included, with their schemas: what slots bind to and modules compile against. */
  upstreams: Pick<UpstreamService, 'find'>;
  /** Where packages are loaded from. */
  fetcher: PackageFetcher;
  /** The specifiers modules may import. Default: read from web/src/components once, on first use. */
  allowedImports?: () => Promise<ReadonlySet<string>>;
  /** Told about the graphs a write added, changed or removed. */
  graphEvents?: EventFeed<GraphEvent>;
  /** Told about the graphs whose concepts a write changed. */
  changes?: EventFeed<SourcesChange>;
}

/** The tag on this service's log lines. */
const LOG_TAG = '[packages]';

/**
 * Decides whether the caller may plan, install, update, uninstall or export packages. Package code runs in the page
 * of everyone who opens Symphony, so this is the one place that decision is made. It allows everything for now:
 * Symphony has no sign-in yet, and its admin API is open to the network it listens on. Sign-in plugs in here.
 */
export function guardPackageAdmin(): void {
  // Allows every caller until sign-in exists.
}

/**
 * Turns a package row into a record.
 *
 * @param row - The row.
 * @returns The record; a manifest that no longer parses reads as the name and version alone.
 */
function toRecord(row: InstalledPackage): PackageRecord {
  const parsed = manifestSchema.safeParse(row.manifest);
  const manifest: Manifest = parsed.success
    ? parsed.data
    : { name: row.name, version: row.version, slots: {}, modules: [] };
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    description: manifest.description ?? '',
    source: row.source,
    ref: row.ref,
    commit: row.commit,
    manifest,
    bindings: row.bindings,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Tells whether a source string is a package's name rather than where to fetch one.
 *
 * @param source - What was given.
 * @returns True when it has no scheme.
 */
function isPackageName(source: string): boolean {
  return source.includes(':') === false;
}

/**
 * Builds the package service.
 *
 * @param deps - The database, the upstreams, the fetcher and the feeds.
 * @returns The service.
 */
export function createPackageService(deps: PackageServiceDeps): PackageService {
  const { db } = deps;
  let allowed: Promise<ReadonlySet<string>> | null = null;
  const allowedImports = (): Promise<ReadonlySet<string>> => {
    const loading = allowed ?? deps.allowedImports?.() ?? loadAllowedImports();
    allowed = loading;
    return loading;
  };

  /**
   * Finds an installed package's row.
   *
   * @param name - The package's name.
   * @returns The row, or undefined.
   */
  const findRow = async (name: string): Promise<InstalledPackage | undefined> => {
    const [row] = await db.select().from(packages).where(eq(packages.name, name));
    return row;
  };

  /**
   * Fetches, reads and plans a package.
   *
   * @param source - Where it is.
   * @param ref - The ref to fetch, over any the source names.
   * @param bindings - The slot bindings asked for.
   * @returns The plan.
   */
  const planFrom = async (
    source: string,
    ref: string | null | undefined,
    bindings: Readonly<Record<string, string>>,
  ): Promise<PackagePlan> => {
    const fetched = await deps.fetcher.fetch(source, ref);
    const contents = readPackage(fetched.files);
    return planPackage(
      { db, upstreams: deps.upstreams, allowedImports },
      { contents, source, ref: fetched.ref, commit: fetched.commit, bindings },
    );
  };

  /**
   * Announces what a write changed, once it has committed.
   *
   * @param applied - What it changed.
   */
  const announce = async (applied: AppliedChanges): Promise<void> => {
    for (const event of applied.graphEvents) {
      await deps.graphEvents?.emit(event);
    }
    for (const change of applied.conceptChanges) {
      await deps.changes?.emit(change);
    }
  };

  /**
   * Applies a plan that has no problems.
   *
   * @param plan - The plan.
   * @returns The package and the plan.
   * @throws BAD_USER_INPUT with `extensions.problems` when it has problems.
   */
  const apply = async (plan: PackagePlan): Promise<AppliedPackage> => {
    if (plan.problems.length > 0) {
      throw badInputWith(`The package "${plan.manifest.name}" can't be installed: ${plan.problems.join(' ')}`, {
        problems: plan.problems,
      });
    }
    const owned = await readOwned(db, plan.installed?.id ?? null);
    const applied = await applyPlan(db, plan, owned);
    console.log(LOG_TAG, `${plan.manifest.name} ${plan.manifest.version} applied from ${plan.source}`);
    await announce(applied);
    return { package: toRecord(applied.record), plan };
  };

  return {
    list: async () => (await db.select().from(packages).orderBy(asc(packages.name))).map(toRecord),

    find: async (name) => {
      const row = await findRow(name);
      return row === undefined ? null : toRecord(row);
    },

    plan: async (input) => {
      guardPackageAdmin();
      const installed = isPackageName(input.source) ? await findRow(input.source) : undefined;
      if (isPackageName(input.source) && installed === undefined) {
        throw notFound(`There is no package "${input.source}" installed. Give a source to plan a new one.`);
      }
      const source = installed?.source ?? input.source;
      return planFrom(source, input.ref ?? installed?.ref, input.bindings ?? {});
    },

    install: async (input) => {
      guardPackageAdmin();
      return apply(await planFrom(input.source, input.ref, input.bindings ?? {}));
    },

    update: async (input) => {
      guardPackageAdmin();
      const row = await findRow(input.name);
      if (row === undefined) {
        throw notFound(`There is no package "${input.name}" installed.`);
      }
      const plan = await planFrom(row.source, input.ref ?? row.ref, input.bindings ?? {});
      if (plan.manifest.name !== row.name) {
        throw badInputWith(`${row.source} now holds the package "${plan.manifest.name}", not "${row.name}".`, {
          problems: [],
        });
      }
      return apply(plan);
    },

    uninstall: async (name) => {
      guardPackageAdmin();
      const row = await findRow(name);
      if (row === undefined) {
        return false;
      }
      const owned = await readOwned(db, row.id);
      const removals = removalsOf(owned, null);
      const problems: string[] = [];
      await checkRemovedGraphs(db, removals, problems);
      if (problems.length > 0) {
        throw conflict(problems.join(' '));
      }
      const applied = await removePackage(db, row, removals, owned);
      console.log(LOG_TAG, `${name} uninstalled`);
      await announce(applied);
      return true;
    },

    export: async (input) => {
      guardPackageAdmin();
      return exportPackage(db, input);
    },
  };
}
