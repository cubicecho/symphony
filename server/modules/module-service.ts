// The modules: stored with their source and their upstreams, compiled on every save. A source that fails to
// compile is kept with its errors, so an agent can fetch it back and fix it, and pages show a notice for it instead.
// A module's source calls each of its upstreams by the alias stored with it, so renaming an upstream leaves it working.

import { badInput, notFound } from '@cubicecho/server-kit/graphql';
import { asc, eq, inArray } from 'drizzle-orm';
import type { GraphQLSchema } from 'graphql';
import { MAX_UPSTREAM_NAME_CHARS, SLUG_PATTERN, UPSTREAM_NAME_PATTERN, UUID_PATTERN } from '../core/consts.ts';
import { MODULE_DEFAULTS, type ModuleSettings } from '../core/defaults.ts';
import {
  type ModuleRecord,
  type ModuleService,
  ModuleStatus,
  type ModuleUpstream,
  type ModuleUpstreamInput,
  type PackageOwner,
  type Upstream,
  type UpstreamService,
} from '../core/services.ts';
import { freeSlug, slugOf } from '../core/slug.ts';
import type { Database } from '../db/client.ts';
import { modules, moduleUpstreams } from '../db/schema.ts';
import { loadAllowedImports } from './allowlist.ts';
import { compileModule } from './compile.ts';
import type { CompileResult, CompileUpstream } from './compile-result.ts';

/** What the service talks to. */
export interface ModuleServiceDeps {
  db: Database;
  upstreams: UpstreamService;
  /** The specifiers modules may import. Default: read from web/src/components once, on first use. */
  allowedImports?: () => Promise<ReadonlySet<string>>;
}

type ModuleRow = typeof modules.$inferSelect;

/** One upstream a save names, found, with the alias the module calls it by. */
interface ResolvedUpstream {
  upstream: Upstream;
  alias: string;
}

/**
 * Narrows a stored status to the vocabulary.
 *
 * @param status - The column's text.
 * @returns The status; anything unknown reads as FAILED.
 */
function statusOf(status: string): ModuleStatus {
  return status === ModuleStatus.Ready ? ModuleStatus.Ready : ModuleStatus.Failed;
}

/**
 * Turns a row into a record.
 *
 * @param row - The row.
 * @param upstreams - Its upstreams and their aliases, in order.
 * @returns The record.
 */
function toRecord(row: ModuleRow, upstreams: ModuleUpstream[]): ModuleRecord {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    upstreams,
    source: row.source,
    compiled: row.compiled,
    status: statusOf(row.status),
    errors: row.errors,
    version: row.version,
    updatedAt: row.updatedAt,
  };
}

/**
 * Reads what a compile needs from an upstream a save names.
 *
 * @param resolved - The upstream and its alias.
 * @returns Its alias and cached schema.
 */
function toCompileUpstream(resolved: ResolvedUpstream): CompileUpstream {
  return { alias: resolved.alias, schema: resolved.upstream.schema?.schema ?? null };
}

/**
 * Splits how a save names an upstream into the reference and the alias.
 *
 * @param input - An id or name, or one with an alias.
 * @returns The id or name, and the alias, or undefined when the source calls the upstream by its name.
 * @throws BAD_USER_INPUT for an alias that is not a valid upstream name.
 */
function upstreamRefOf(input: ModuleUpstreamInput): { ref: string; alias: string | undefined } {
  if (typeof input === 'string') {
    return { ref: input, alias: undefined };
  }
  if (input.alias === undefined) {
    return { ref: input.upstream, alias: undefined };
  }
  const alias = input.alias.trim();
  const isAliasValid = UPSTREAM_NAME_PATTERN.test(alias) && alias.length <= MAX_UPSTREAM_NAME_CHARS;
  if (isAliasValid === false) {
    throw badInput(
      `An upstream's alias is written as its name is: 1–${MAX_UPSTREAM_NAME_CHARS} letters, digits, spaces, dots, dashes or underscores, starting with a letter or digit. "${input.alias}" is not.`,
    );
  }
  return { ref: input.upstream, alias };
}

/** The package a module is written for, and the source it shipped, to tell a later local edit by. */
export interface ModuleOwner extends PackageOwner {
  sourceHash: string;
}

/** A module to write, checked and compiled. */
export interface ModuleWrite {
  /** Its slug; a module keeps the one it was made with. */
  slug: string;
  name: string;
  description: string;
  source: string;
  compile: CompileResult;
  /** Its upstreams and their aliases, the default first. */
  upstreams: readonly ModuleUpstream[];
  /** The module to change, or null for a new one. */
  existing: Pick<ModuleRow, 'id' | 'version'> | null;
  /** The package it is written for; left out, the row's owner stays as it is. */
  owner?: ModuleOwner;
}

/**
 * Writes a module and its upstreams, a change bumping its version. It checks nothing: the caller has.
 *
 * @param db - The database, or a transaction open on it.
 * @param write - The module.
 * @returns The module's row.
 */
export async function writeModule(db: Database, write: ModuleWrite): Promise<ModuleRow> {
  const { compile, existing, owner } = write;
  const ownerValues =
    owner === undefined
      ? {}
      : { packageId: owner.packageId, packageKey: owner.packageKey, packageSourceHash: owner.sourceHash };
  const values = {
    name: write.name,
    description: write.description,
    source: write.source,
    compiled: compile.compiled,
    status: compile.ok ? ModuleStatus.Ready : ModuleStatus.Failed,
    errors: compile.errors,
    ...ownerValues,
  };
  const [written] =
    existing === null
      ? await db
          .insert(modules)
          .values({ ...values, slug: write.slug })
          .returning()
      : await db
          .update(modules)
          .set({ ...values, version: existing.version + 1 })
          .where(eq(modules.id, existing.id))
          .returning();
  if (written === undefined) {
    throw new Error('The module write returned no row.');
  }
  await db.delete(moduleUpstreams).where(eq(moduleUpstreams.moduleId, written.id));
  await db
    .insert(moduleUpstreams)
    .values(write.upstreams.map((one, position) => ({ ...one, moduleId: written.id, position })));
  return written;
}

/**
 * Removes a module; its upstreams and the places it holds on pages go with it. It checks nothing: the caller has.
 *
 * @param db - The database, or a transaction open on it.
 * @param id - The module's id.
 * @returns Whether there was one to remove.
 */
export async function removeModule(db: Database, id: string): Promise<boolean> {
  const removed = await db.delete(modules).where(eq(modules.id, id)).returning({ id: modules.id });
  return removed.length > 0;
}

/**
 * Builds the module service.
 *
 * @param deps - The database, the upstreams (for their names and schemas), and the import allowlist.
 * @param [overrides] - Module settings to replace.
 * @returns The service.
 */
export function createModuleService(deps: ModuleServiceDeps, overrides: Partial<ModuleSettings> = {}): ModuleService {
  const settings = { ...MODULE_DEFAULTS, ...overrides };
  const { db } = deps;
  let allowed: Promise<ReadonlySet<string>> | null = null;
  const allowedImports = (): Promise<ReadonlySet<string>> => {
    const loading = allowed ?? deps.allowedImports?.() ?? loadAllowedImports();
    allowed = loading;
    return loading;
  };

  /**
   * Finds the upstreams a module is to read.
   *
   * @param refs - Their ids or names, with their aliases, in order.
   * @returns The upstreams with their aliases, in the same order.
   * @throws BAD_USER_INPUT for none, too many, one listed twice or a bad or repeated alias; NOT_FOUND for an unknown
   * one.
   */
  const resolveUpstreams = async (refs: readonly ModuleUpstreamInput[]): Promise<ResolvedUpstream[]> => {
    if (refs.length === 0) {
      throw badInput('A module reads at least one upstream. Name it by id or name; the first one is the default.');
    }
    if (refs.length > settings.maxUpstreams) {
      throw badInput(`A module reads at most ${settings.maxUpstreams} upstreams; this one names ${refs.length}.`);
    }
    const found: ResolvedUpstream[] = [];
    for (const input of refs) {
      const { ref, alias } = upstreamRefOf(input);
      const upstream = await deps.upstreams.find(ref);
      if (upstream === null) {
        throw notFound(`There is no upstream "${ref}". Call list_upstreams for their names.`);
      }
      const isListed = found.some((one) => one.upstream.id === upstream.id);
      if (isListed) {
        throw badInput(`Upstream "${upstream.name}" is listed twice. Name each of the module's upstreams once.`);
      }
      const chosen = alias ?? upstream.name;
      const isAliasTaken = found.some((one) => one.alias === chosen);
      if (isAliasTaken) {
        throw badInput(`Two of the module's upstreams are called "${chosen}". Give each its own alias.`);
      }
      found.push({ upstream, alias: chosen });
    }
    return found;
  };

  /**
   * Compiles a source against its upstreams' cached schemas.
   *
   * @param upstreams - The module's upstreams, the default first.
   * @param source - The TSX.
   * @param fileName - Its name in stack traces.
   * @returns The compile.
   */
  const compileAgainst = async (
    upstreams: readonly CompileUpstream[],
    source: string,
    fileName: string,
  ): Promise<CompileResult> => compileModule({ source, fileName, upstreams, allowedImports: await allowedImports() });

  /**
   * Checks a source's length, finds its upstreams and compiles it.
   *
   * @param refs - The upstreams' ids or names, with their aliases, the default first.
   * @param source - The TSX.
   * @param fileName - Its name in stack traces.
   * @returns The upstreams with their aliases, in order, and the compile.
   * @throws NOT_FOUND for an unknown upstream, BAD_USER_INPUT for bad upstreams or an over-long source.
   */
  const compileFor = async (
    refs: readonly ModuleUpstreamInput[],
    source: string,
    fileName: string,
  ): Promise<{ upstreams: ResolvedUpstream[]; compile: CompileResult }> => {
    if (source.length > settings.maxSourceChars) {
      throw badInput(
        `A module's source is at most ${settings.maxSourceChars} characters; this one is ${source.length}.`,
      );
    }
    const upstreams = await resolveUpstreams(refs);
    const compile = await compileAgainst(upstreams.map(toCompileUpstream), source, fileName);
    return { upstreams, compile };
  };

  /**
   * Finds a free slug for a new module.
   *
   * @param name - The module's name.
   * @returns The name's slug, suffixed when it is taken.
   */
  const newSlug = async (name: string): Promise<string> => {
    const rows = await db.select({ slug: modules.slug }).from(modules);
    return freeSlug(
      slugOf(name, 'module', settings.maxSlugChars),
      new Set(rows.map((row) => row.slug)),
      settings.maxSlugChars,
    );
  };

  /**
   * Checks a slug a caller chose.
   *
   * @param slug - The slug.
   * @returns The slug.
   * @throws BAD_USER_INPUT for one that is not lower-case words joined by dashes, or is too long.
   */
  const checkedSlug = (slug: string): string => {
    const isSlugValid = SLUG_PATTERN.test(slug) && slug.length <= settings.maxSlugChars;
    if (isSlugValid === false) {
      throw badInput(
        `A module's slug is 1–${settings.maxSlugChars} lower-case letters and digits, in words joined by single dashes, such as "recent-orders". "${slug}" is not.`,
      );
    }
    return slug;
  };

  /**
   * Finds the module a save updates: by its id, or else by its slug.
   *
   * @param id - The id, when given.
   * @param slug - The checked slug, when given.
   * @returns The row, or undefined when the save makes a new module.
   * @throws NOT_FOUND for an unknown id; BAD_USER_INPUT for a slug that is not that module's.
   */
  const existingFor = async (id: string | undefined, slug: string | undefined): Promise<ModuleRow | undefined> => {
    if (id === undefined) {
      return slug === undefined ? undefined : findBySlug(slug);
    }
    const row = await findRow(id);
    if (row === undefined) {
      throw notFound(`There is no module ${id}. Leave id out to create a new one.`);
    }
    const isOtherSlug = slug !== undefined && slug !== row.slug;
    if (isOtherSlug) {
      throw badInput(`Module ${id} has the slug "${row.slug}", not "${slug}". Pass its own slug, or leave slug out.`);
    }
    return row;
  };

  /**
   * Reads the upstreams of some modules.
   *
   * @param moduleIds - The modules.
   * @returns Each module's upstreams and their aliases, in order.
   */
  const upstreamsOf = async (moduleIds: readonly string[]): Promise<Map<string, ModuleUpstream[]>> => {
    const byModule = new Map<string, ModuleUpstream[]>();
    if (moduleIds.length === 0) {
      return byModule;
    }
    const rows = await db
      .select()
      .from(moduleUpstreams)
      .where(inArray(moduleUpstreams.moduleId, [...moduleIds]))
      .orderBy(asc(moduleUpstreams.position));
    for (const row of rows) {
      const listed = { upstreamId: row.upstreamId, alias: row.alias };
      byModule.set(row.moduleId, [...(byModule.get(row.moduleId) ?? []), listed]);
    }
    return byModule;
  };

  /**
   * Turns rows into records, with their upstreams.
   *
   * @param rows - The module rows.
   * @returns The records, in the same order.
   */
  const toRecords = async (rows: readonly ModuleRow[]): Promise<ModuleRecord[]> => {
    const upstreams = await upstreamsOf(rows.map((row) => row.id));
    return rows.map((row) => toRecord(row, upstreams.get(row.id) ?? []));
  };

  return {
    list: async () => {
      const rows = await db.select().from(modules).orderBy(modules.name);
      return toRecords(rows);
    },

    find: async (id) => {
      const row = await findRow(id);
      if (row === undefined) {
        return null;
      }
      const [record] = await toRecords([row]);
      return record ?? null;
    },

    check: async (upstreams, source) => (await compileFor(upstreams, source, 'check')).compile,

    recheck: async (upstream) => {
      const found = await deps.upstreams.find(upstream);
      if (found === null) {
        return 0;
      }
      const listings = await db
        .select({ moduleId: moduleUpstreams.moduleId })
        .from(moduleUpstreams)
        .where(eq(moduleUpstreams.upstreamId, found.id));
      const moduleIds = listings.map((listing) => listing.moduleId);
      if (moduleIds.length === 0) {
        return 0;
      }
      const rows = await db.select().from(modules).where(inArray(modules.id, moduleIds));
      const listed = await upstreamsOf(moduleIds);
      // One lookup per upstream, however many of the modules read it. One that is gone checks as unfetched. Each
      // compiles under the alias the module stored, not the upstream's name now, so a rename breaks nothing.
      const schemas = new Map<string, Promise<GraphQLSchema | null>>();
      const compileUpstreamOf = async ({ upstreamId, alias }: ModuleUpstream): Promise<CompileUpstream> => {
        const loading =
          schemas.get(upstreamId) ?? deps.upstreams.find(upstreamId).then((one) => one?.schema?.schema ?? null);
        schemas.set(upstreamId, loading);
        return { alias, schema: await loading };
      };
      let changed = 0;
      for (const row of rows) {
        const upstreams = await Promise.all((listed.get(row.id) ?? []).map(compileUpstreamOf));
        const compile = await compileAgainst(upstreams, row.source, row.id);
        const status = compile.ok ? ModuleStatus.Ready : ModuleStatus.Failed;
        const isSame = status === row.status && JSON.stringify(compile.errors) === JSON.stringify(row.errors);
        if (isSame) {
          continue;
        }
        await db
          .update(modules)
          .set({ compiled: compile.compiled, status, errors: compile.errors, version: row.version + 1 })
          .where(eq(modules.id, row.id));
        console.log(`[modules] rechecked ${row.name} against ${found.name}: ${status}`);
        changed += 1;
      }
      return changed;
    },

    save: async (input) => {
      const name = input.name.trim();
      const isNameValid = name !== '' && name.length <= settings.maxNameChars;
      if (isNameValid === false) {
        throw badInput(`A module's name is 1–${settings.maxNameChars} characters.`);
      }
      const chosenSlug = input.slug === undefined ? undefined : checkedSlug(input.slug);
      const existing = await existingFor(input.id, chosenSlug);
      const fileName = existing?.id ?? name.replace(/[^A-Za-z0-9_-]+/g, '-');
      const { upstreams, compile } = await compileFor(input.upstreams, input.source, fileName);
      const listed = upstreams.map(({ upstream, alias }) => ({ upstreamId: upstream.id, alias }));
      const slug = existing?.slug ?? chosenSlug ?? (await newSlug(name));
      const description = input.description?.trim() ?? existing?.description ?? '';
      const source = input.source;
      const write = { slug, name, description, source, compile, upstreams: listed, existing: existing ?? null };
      const row = await db.transaction((tx) => writeModule(tx, write));
      console.log(`[modules] saved ${row.name} v${row.version}: ${row.status}`);
      return { module: toRecord(row, listed), compile };
    },

    remove: async (id) => {
      const row = await findRow(id);
      if (row === undefined) {
        return false;
      }
      await db.transaction((tx) => removeModule(tx, row.id));
      return true;
    },
  };

  /**
   * Finds a module row.
   *
   * @param id - Its id; anything that is not a UUID finds nothing.
   * @returns The row, or undefined.
   */
  async function findRow(id: string): Promise<ModuleRow | undefined> {
    const isId = UUID_PATTERN.test(id);
    if (isId === false) {
      return undefined;
    }
    const [row] = await db.select().from(modules).where(eq(modules.id, id));
    return row;
  }

  /**
   * Finds a module row by its slug.
   *
   * @param slug - The slug.
   * @returns The row, or undefined.
   */
  async function findBySlug(slug: string): Promise<ModuleRow | undefined> {
    const [row] = await db.select().from(modules).where(eq(modules.slug, slug));
    return row;
  }
}
