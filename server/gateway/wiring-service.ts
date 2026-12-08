// The wiring the unified gateway composes with: generated from the servable concepts and from names that clash
// (name-clashes.ts), with users' overrides applied.
//
// Each graph, and the unified API, has wiring of its own. Overrides are keyed by source name, because that is what
// wiring names. A source's overrides follow it through a rename (key and `upstream` both) and are deleted when it is,
// so they never land on a different source that later takes the name. One for a source that has left the scope is
// kept and not applied. The concept subgraph's override has no row to follow and is only ever cleared by hand.

import { badInput, errorMessage, notFound } from '@cubicecho/server-kit/graphql';
import { and, eq, isNull, ne } from 'drizzle-orm';
import { buildSchema, type GraphQLSchema } from 'graphql';
import { z } from 'zod';
import type { Concept } from '../concepts/concept.ts';
import { generateConceptSdl } from '../concepts/generate.ts';
import { badInputWith } from '../core/errors.ts';
import type { EventFeed } from '../core/events.ts';
import {
  type ConceptService,
  GraphChange,
  type GraphEvent,
  type GraphScope,
  type PackageOwner,
  type SourcesChange,
  type Upstream,
  UpstreamChange,
  type UpstreamEvent,
  type WiringService,
  type WiringState,
} from '../core/services.ts';
import type { Database } from '../db/client.ts';
import { wiringOverrides } from '../db/schema.ts';
import { schemasByName } from './concept-service.ts';
import { type ConflictSource, findFieldConflicts } from './field-conflicts.ts';
import { clashWiring, graphClashWiring } from './name-clashes.ts';
import type { Scopes } from './scopes.ts';
import {
  applyWiringOverrides,
  CONCEPT_SOURCE_NAME,
  type DerivedWiring,
  deriveWiring,
  type EffectiveWiring,
  type SourceWiring,
  type WiringOverride,
  wiringOverrideSchema,
} from './wiring.ts';

/** What the service talks to. */
export interface WiringServiceDeps {
  db: Database;
  concepts: ConceptService;
  scopes: Pick<Scopes, 'upstreamsOf'>;
  /** Told after every override set or cleared. */
  changes?: EventFeed<SourcesChange>;
  /** Followed so overrides move with renames and go with removed upstreams. */
  upstreamEvents?: EventFeed<UpstreamEvent>;
  /** Followed the same way, for the overrides the unified API has for a graph. */
  graphEvents?: EventFeed<GraphEvent>;
}

/** A submitted override: wiring.ts's schema, with `upstream` optional because the source it is set for names it. */
const wiringOverrideInput = wiringOverrideSchema.extend({ upstream: z.string().min(1).optional() }).strict();

/**
 * Checks a submitted override and names it for its source.
 *
 * @param source - The source it is for.
 * @param value - Untrusted JSON.
 * @returns The override, its `upstream` set to the source.
 * @throws BAD_USER_INPUT naming every issue, or when its `upstream` names another source.
 */
export function parseOverride(source: string, value: unknown): WiringOverride {
  const parsed = wiringOverrideInput.safeParse(value);
  if (parsed.success === false) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join('.') || '(override)'}: ${issue.message}`);
    throw badInputWith(`The wiring override is not valid: ${issues.join(' ')}`, { issues });
  }
  const namesOtherSource = parsed.data.upstream !== undefined && parsed.data.upstream !== source;
  if (namesOtherSource) {
    throw badInput(`The override names "${parsed.data.upstream}" but is set for "${source}"; leave \`upstream\` out.`);
  }
  return { ...parsed.data, upstream: source };
}

/** A source's override to write, checked. */
export interface WiringOverrideWrite {
  /** The graph, or null for the unified API. */
  graphId: GraphScope;
  /** The source's name. */
  source: string;
  override: WiringOverride;
  /** The row to replace, or null. It may be under another source's name, when its slot is bound elsewhere now. */
  existingId: string | null;
  /** The package it is written for; left out, the row's owner stays as it is. */
  owner?: PackageOwner;
}

/**
 * Writes a source's override in a scope, replacing the one the source has there. It checks nothing and announces
 * nothing: the caller checks first, and announces once its transaction has committed.
 *
 * @param db - The database, or a transaction open on it.
 * @param write - The override.
 */
export async function writeWiringOverride(db: Database, write: WiringOverrideWrite): Promise<void> {
  const { graphId, source, override, existingId, owner } = write;
  if (existingId !== null) {
    await db.delete(wiringOverrides).where(and(eq(wiringOverrides.id, existingId), ne(wiringOverrides.source, source)));
  }
  await db
    .insert(wiringOverrides)
    .values({ graphId, source, override, ...owner })
    .onConflictDoUpdate({
      target: [wiringOverrides.graphId, wiringOverrides.source],
      set: { override, ...owner, updatedAt: new Date() },
    });
}

/**
 * Removes an override. It checks nothing and announces nothing: the caller announces once its transaction has
 * committed.
 *
 * @param db - The database, or a transaction open on it.
 * @param id - The override's id.
 * @returns Whether there was one to remove.
 */
export async function removeWiringOverride(db: Database, id: string): Promise<boolean> {
  const removed = await db
    .delete(wiringOverrides)
    .where(eq(wiringOverrides.id, id))
    .returning({ id: wiringOverrides.id });
  return removed.length > 0;
}

/**
 * Builds the concept subgraph's schema, without resolvers, to see which fields it gives each concept's type.
 *
 * @param concepts - The servable concepts.
 * @param schemas - Their members' schemas.
 * @returns The schema, or null when there are no concepts or they cannot be generated together.
 */
function conceptSubgraphShape(concepts: readonly Concept[], schemas: ReadonlyMap<string, GraphQLSchema>) {
  if (concepts.length === 0) {
    return null;
  }
  try {
    return buildSchema(generateConceptSdl(concepts, schemas));
  } catch (error) {
    // The unified service reports why when it builds the real subgraph; conflicts just leave it out.
    console.warn('[wiring]', `the concept subgraph was left out of the field conflicts: ${errorMessage(error)}`);
    return null;
  }
}

/**
 * Lists every source the gateway will compose, with its effective wiring, for findFieldConflicts.
 *
 * @param schemas - Each upstream's cached schema, by name.
 * @param conceptShape - The concept subgraph's schema, or null when there is none.
 * @param wiring - The effective wiring.
 * @returns The sources.
 */
function conflictSources(
  schemas: ReadonlyMap<string, GraphQLSchema>,
  conceptShape: GraphQLSchema | null,
  wiring: readonly EffectiveWiring[],
): ConflictSource[] {
  const wiringOf = (name: string) => wiring.find((one) => one.upstream === name);
  const sources = [...schemas].map(([name, schema]) => ({ name, schema, wiring: wiringOf(name) }));
  return conceptShape === null
    ? sources
    : [...sources, { name: CONCEPT_SOURCE_NAME, schema: conceptShape, wiring: wiringOf(CONCEPT_SOURCE_NAME) }];
}

/**
 * Generates the unified API's wiring: the renames that keep clashing names apart.
 *
 * @param upstreams - Its sources.
 * @returns The wiring of each source that has any.
 */
function unifiedWiring(upstreams: readonly Upstream[]): SourceWiring[] {
  return clashWiring(
    upstreams.flatMap(({ name, schema, builtIn, createdAt }) =>
      schema === null
        ? []
        : [{ name, schema: schema.schema, isGraph: builtIn === true, createdAt: createdAt ?? new Date(0) }],
    ),
  );
}

/**
 * Generates a graph's wiring: what its concepts merge, and the renames that keep its upstreams' clashing names apart.
 *
 * @param concepts - The servable concepts.
 * @param upstreams - The graph's upstreams.
 * @param conceptShape - The concept subgraph's schema, or null when there is none.
 * @returns The wiring, and what stopped a concept's.
 */
function graphWiring(
  concepts: readonly Concept[],
  upstreams: readonly Upstream[],
  conceptShape: GraphQLSchema | null,
): DerivedWiring {
  const derived = deriveWiring(concepts, schemasByName(upstreams));
  const sources = upstreams.flatMap(({ name, schema, createdAt }) =>
    schema === null ? [] : [{ name, schema: schema.schema, createdAt: createdAt ?? new Date(0) }],
  );
  return { wiring: graphClashWiring(sources, conceptShape, derived.wiring), problems: derived.problems };
}

/**
 * Builds the wiring service, and makes overrides follow their sources.
 *
 * @param deps - The database, concepts, scopes and feeds.
 * @returns The service.
 */
export function createWiringService(deps: WiringServiceDeps): WiringService {
  const { db } = deps;

  const inScope = (scope: GraphScope) =>
    scope === null ? isNull(wiringOverrides.graphId) : eq(wiringOverrides.graphId, scope);

  /**
   * Names the sources of a scope: its upstreams, and a graph's concept subgraph. The unified API has no concepts.
   *
   * @param scope - The graph, or the unified API.
   * @param upstreams - The scope's upstreams.
   * @returns The names.
   */
  const sourceNamesOf = (scope: GraphScope, upstreams: readonly Upstream[]): Set<string> =>
    new Set([...upstreams.map((upstream) => upstream.name), ...(scope === null ? [] : [CONCEPT_SOURCE_NAME])]);

  const effective = async (scope: GraphScope): Promise<WiringState> => {
    const [records, upstreams, rows] = await Promise.all([
      scope === null ? [] : deps.concepts.list(scope),
      deps.scopes.upstreamsOf(scope),
      db.select().from(wiringOverrides).where(inScope(scope)).orderBy(wiringOverrides.source),
    ]);
    const servable = records.flatMap((record) =>
      record.concept !== null && record.problems.length === 0 ? [record.concept] : [],
    );
    const schemas = schemasByName(upstreams);
    const conceptShape = conceptSubgraphShape(servable, schemas);
    const derived =
      scope === null
        ? { wiring: unifiedWiring(upstreams), problems: [] }
        : graphWiring(servable, upstreams, conceptShape);
    const names = sourceNamesOf(scope, upstreams);
    const overrides = rows.filter((row) => names.has(row.source)).map((row) => row.override);
    const wiring = applyWiringOverrides(derived.wiring, overrides);
    const conflicts = findFieldConflicts(servable, conflictSources(schemas, conceptShape, wiring));
    return { wiring, problems: derived.problems, conflicts };
  };

  const find = async (scope: GraphScope, source: string) => {
    const { wiring } = await effective(scope);
    return wiring.find((one) => one.upstream === source) ?? null;
  };

  /**
   * Refuses a source the scope does not have.
   *
   * @param scope - The graph, or the unified API.
   * @param source - The name given.
   * @throws NOT_FOUND.
   */
  const requireSource = async (scope: GraphScope, source: string): Promise<void> => {
    const names = sourceNamesOf(scope, await deps.scopes.upstreamsOf(scope));
    if (names.has(source) === false) {
      throw notFound(`There is no source "${source}" here: name one of ${[...names].join(', ')}.`);
    }
  };

  /**
   * Moves a renamed source's overrides to its new name, in every scope.
   *
   * @param from - Its old name.
   * @param to - Its new name.
   */
  const followRename = async (from: string, to: string): Promise<void> => {
    const rows = await db.select().from(wiringOverrides).where(eq(wiringOverrides.source, from));
    if (rows.length === 0) {
      return;
    }
    // A row under the new name can only be a stale one no source owns; the renamed source's own wins.
    await db.delete(wiringOverrides).where(eq(wiringOverrides.source, to));
    for (const row of rows) {
      await db
        .update(wiringOverrides)
        .set({ source: to, override: { ...row.override, upstream: to } })
        .where(eq(wiringOverrides.id, row.id));
    }
  };

  const removeOverridesOf = (source: string) => db.delete(wiringOverrides).where(eq(wiringOverrides.source, source));

  deps.upstreamEvents?.subscribe(async (event) => {
    const isRename = event.change === UpstreamChange.Updated && event.name !== event.previousName;
    if (isRename) {
      await followRename(event.previousName, event.name);
    }
    if (event.change === UpstreamChange.Removed) {
      await removeOverridesOf(event.name);
    }
  });
  deps.graphEvents?.subscribe(async (event) => {
    const isRename = event.change === GraphChange.Updated && event.name !== event.previousName;
    if (isRename) {
      await followRename(event.previousName, event.name);
    }
    if (event.change === GraphChange.Removed) {
      await removeOverridesOf(event.name);
    }
  });

  return {
    effective,
    find,

    setOverride: async (scope, source, value) => {
      await requireSource(scope, source);
      const override = parseOverride(source, value);
      await writeWiringOverride(db, { graphId: scope, source, override, existingId: null });
      await deps.changes?.emit({ scope, reason: `wiring override for ${source} set` });
      const wiring = await find(scope, source);
      if (wiring === null) {
        throw new Error(`applyWiringOverrides left out the override for ${source}.`);
      }
      return wiring;
    },

    clearOverride: async (scope, source) => {
      const removed = await db
        .delete(wiringOverrides)
        .where(and(inScope(scope), eq(wiringOverrides.source, source)))
        .returning();
      const wasSet = removed.length > 0;
      if (wasSet) {
        await deps.changes?.emit({ scope, reason: `wiring override for ${source} cleared` });
      }
      return wasSet;
    },
  };
}
