// The stored concepts, each in one graph. A save is parsed and checked against the members' cached schemas, and refused with every
// located problem; a stored concept an upstream change has broken since is still listed, with its problems now.
//
// Stored definitions follow their upstreams through a rename: each member that names the old upstream is rewritten
// to the new name, keeping its member name (`app`) so the unified API's names stay put. A removed upstream is left
// in the definitions, where it shows as a located problem until the user edits the concept.

import { badInput } from '@cubicecho/server-kit/graphql';
import { and, eq } from 'drizzle-orm';
import type { GraphQLSchema } from 'graphql';
import type { z } from 'zod';
import { type Concept, conceptSchema } from '../concepts/concept.ts';
import { ConceptValidationError } from '../concepts/subgraph.ts';
import { type ConceptProblem, validateConcepts } from '../concepts/validate.ts';
import { UUID_PATTERN } from '../core/consts.ts';
import { badInputWith } from '../core/errors.ts';
import type { EventFeed } from '../core/events.ts';
import {
  type ConceptRecord,
  type ConceptService,
  type GraphService,
  type PackageOwner,
  type SourcesChange,
  type Upstream,
  UpstreamChange,
  type UpstreamEvent,
} from '../core/services.ts';
import type { Database } from '../db/client.ts';
import { concepts } from '../db/schema.ts';
import { priorityProblems } from './field-conflicts.ts';
import type { Scopes } from './scopes.ts';

/** What the service talks to. */
export interface ConceptServiceDeps {
  db: Database;
  /** Where a graph's upstreams and their cached schemas are read. */
  scopes: Pick<Scopes, 'upstreamsOf'>;
  /** The graphs concepts are in, for a refusal to name. */
  graphs: Pick<GraphService, 'list'>;
  /** Told after every save and remove. */
  changes?: EventFeed<SourcesChange>;
  /** Followed so definitions move with renamed upstreams. */
  upstreamEvents?: EventFeed<UpstreamEvent>;
}

type ConceptRow = typeof concepts.$inferSelect;

/**
 * Maps each upstream that has a cached schema to it, by name: what concepts are validated against.
 *
 * @param upstreams - The upstreams.
 * @returns Their schemas, by upstream name.
 */
export function schemasByName(upstreams: readonly Upstream[]): Map<string, GraphQLSchema> {
  return new Map(
    upstreams.flatMap((upstream) =>
      upstream.schema === null ? [] : [[upstream.name, upstream.schema.schema] as const],
    ),
  );
}

/**
 * Reads the name a definition gives itself, before it is parsed.
 *
 * @param definition - Untrusted JSON.
 * @returns Its `name` when that is a string, otherwise an empty string.
 */
export function nameOf(definition: unknown): string {
  const hasName = typeof definition === 'object' && definition !== null && 'name' in definition;
  return hasName && typeof definition.name === 'string' ? definition.name : '';
}

/**
 * Turns zod's issues with a definition into concept problems.
 *
 * @param definition - The definition that did not parse.
 * @param error - zod's error.
 * @returns One problem per issue, its message prefixed with where in the definition it is.
 */
function parseProblems(definition: unknown, error: z.ZodError): ConceptProblem[] {
  return error.issues.map((issue) => {
    const where = issue.path.length === 0 ? '' : `${issue.path.join('.')}: `;
    return {
      concept: nameOf(definition),
      member: null,
      operation: null,
      message: `${where}${issue.message}`,
      line: null,
      column: null,
    };
  });
}

/**
 * Lists the members that name no upstream of the graph, or one whose schema has never been fetched.
 *
 * @param concept - A parsed concept.
 * @param upstreams - Its graph's upstreams.
 * @returns One problem per such member.
 */
function memberProblems(concept: Concept, upstreams: readonly Upstream[]): ConceptProblem[] {
  return concept.members.flatMap((member) => {
    const upstream = upstreams.find((one) => one.name === member.upstream);
    const isUnknown = upstream === undefined;
    const isUncached = upstream?.schema === null;
    if (isUnknown === false && isUncached === false) {
      return [];
    }
    const message = isUnknown
      ? `There is no upstream "${member.upstream}" in this graph. Add it to the graph first, or name one that is in it.`
      : `"${member.upstream}" has no cached schema yet, so its documents can't be checked. Refresh its schema first.`;
    return [{ concept: concept.name, member: member.upstream, operation: null, message, line: null, column: null }];
  });
}

/**
 * Checks a parsed concept against the upstreams as they are now.
 *
 * @param concept - The concept.
 * @param upstreams - Its graph's upstreams.
 * @returns Every problem, empty when it can be served.
 */
function checkConcept(concept: Concept, upstreams: readonly Upstream[]): ConceptProblem[] {
  const missing = memberProblems(concept, upstreams);
  const flagged = new Set(missing.map((problem) => problem.member));
  // A member without a schema can only be reported missing again, so the validator's word on it is left out.
  const documentProblems = validateConcepts([concept], schemasByName(upstreams)).filter(
    (problem) => problem.member === null || flagged.has(problem.member) === false,
  );
  const problems = [...missing, ...documentProblems];
  // A priority is checked against the member's entity type, which needs documents that read.
  return problems.length > 0 ? problems : priorityProblems(concept, schemasByName(upstreams));
}

/**
 * Parses and checks a definition.
 *
 * @param definition - Stored or submitted JSON.
 * @param upstreams - Its graph's upstreams.
 * @returns The concept (null when it does not parse) and its problems.
 */
export function readDefinition(
  definition: unknown,
  upstreams: readonly Upstream[],
): { concept: Concept | null; problems: ConceptProblem[] } {
  const parsed = conceptSchema.safeParse(definition);
  if (parsed.success === false) {
    return { concept: null, problems: parseProblems(definition, parsed.error) };
  }
  return { concept: parsed.data, problems: checkConcept(parsed.data, upstreams) };
}

/**
 * Rewrites a stored definition's members for a renamed upstream. It works on the JSON as stored, which may no
 * longer parse, and touches nothing but the members that name the old upstream.
 *
 * @param definition - The definition as stored.
 * @param from - The upstream's old name.
 * @param to - Its new name.
 * @returns The rewritten definition, or null when no member names `from`.
 */
export function followUpstreamRename(definition: unknown, from: string, to: string): unknown {
  const hasMembers =
    typeof definition === 'object' &&
    definition !== null &&
    'members' in definition &&
    Array.isArray(definition.members);
  if (hasMembers === false) {
    return null;
  }
  let isChanged = false;
  const members = (definition.members as unknown[]).map((member) => {
    const isRenamed = typeof member === 'object' && member !== null && 'upstream' in member && member.upstream === from;
    if (isRenamed === false) {
      return member;
    }
    isChanged = true;
    // The member keeps the name it had, which was the old upstream name unless it already had its own.
    return { app: from, ...member, upstream: to };
  });
  return isChanged ? { ...definition, members } : null;
}

/** A concept to write, checked. */
export interface ConceptWrite {
  graphId: string;
  name: string;
  definition: unknown;
  /** The concept to change, or null for a new one. */
  existingId: string | null;
  /** The package it is written for; left out, the row's owner stays as it is. */
  owner?: PackageOwner;
}

/**
 * Writes a concept. It checks nothing and announces nothing: the caller checks first, and announces once its
 * transaction has committed.
 *
 * @param db - The database, or a transaction open on it.
 * @param write - The concept.
 * @returns The concept's row.
 */
export async function writeConcept(db: Database, write: ConceptWrite): Promise<ConceptRow> {
  const { graphId, name, definition, existingId, owner } = write;
  const values = { graphId, name, definition, ...owner };
  const [row] =
    existingId === null
      ? await db.insert(concepts).values(values).returning()
      : await db
          .update(concepts)
          .set({ ...values, updatedAt: new Date() })
          .where(eq(concepts.id, existingId))
          .returning();
  if (row === undefined) {
    throw new Error('The concept write returned no row.');
  }
  return row;
}

/**
 * Removes a concept. It checks nothing and announces nothing: the caller announces once its transaction has committed.
 *
 * @param db - The database, or a transaction open on it.
 * @param id - The concept's id.
 * @returns Whether there was one to remove.
 */
export async function removeConcept(db: Database, id: string): Promise<boolean> {
  const removed = await db.delete(concepts).where(eq(concepts.id, id)).returning({ id: concepts.id });
  return removed.length > 0;
}

/**
 * Builds the concept service, and makes stored definitions follow renamed upstreams.
 *
 * @param deps - The database, the upstreams, and the feeds.
 * @returns The service.
 */
export function createConceptService(deps: ConceptServiceDeps): ConceptService {
  const { db } = deps;

  /**
   * Checks a stored concept as things are now.
   *
   * @param row - The stored row.
   * @param upstreams - Its graph's upstreams.
   * @returns The record.
   */
  const toRecord = (row: ConceptRow, upstreams: readonly Upstream[]): ConceptRecord => ({
    id: row.id,
    graphId: row.graphId,
    name: row.name,
    definition: row.definition,
    ...readDefinition(row.definition, upstreams),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });

  /**
   * Finds a row by id or name.
   *
   * @param idOrName - Either.
   * @param [graphId] - The graph to look in; every graph when left out.
   * @returns The row, or undefined.
   * @throws BAD_USER_INPUT for a name several graphs have.
   */
  const findRow = async (idOrName: string, graphId?: string): Promise<ConceptRow | undefined> => {
    const column = UUID_PATTERN.test(idOrName) ? concepts.id : concepts.name;
    const inGraph = graphId === undefined ? undefined : eq(concepts.graphId, graphId);
    const rows = await db
      .select()
      .from(concepts)
      .where(and(eq(column, idOrName), inGraph));
    if (rows.length > 1) {
      const holders = (await deps.graphs.list()).filter((graph) => rows.some((row) => row.graphId === graph.id));
      const names = holders.map((graph) => graph.name).join(', ');
      throw badInput(`Several graphs have a concept "${idOrName}": ${names}. Say which graph.`);
    }
    return rows[0];
  };

  /**
   * Checks stored concepts as things are now, reading each graph's upstreams once.
   *
   * @param rows - The stored rows.
   * @returns Their records, in the same order.
   */
  const toRecords = async (rows: readonly ConceptRow[]): Promise<ConceptRecord[]> => {
    const graphIds = [...new Set(rows.map((row) => row.graphId))];
    const upstreams = new Map(
      await Promise.all(graphIds.map(async (id) => [id, await deps.scopes.upstreamsOf(id)] as const)),
    );
    return rows.map((row) => toRecord(row, upstreams.get(row.graphId) ?? []));
  };

  deps.upstreamEvents?.subscribe(async (event) => {
    const isRename = event.change === UpstreamChange.Updated && event.name !== event.previousName;
    if (isRename === false) {
      return;
    }
    const rows = await db.select().from(concepts);
    for (const row of rows) {
      const definition = followUpstreamRename(row.definition, event.previousName, event.name);
      if (definition !== null) {
        await db.update(concepts).set({ definition, updatedAt: new Date() }).where(eq(concepts.id, row.id));
        console.log(`[concepts] ${row.name}: member upstream ${event.previousName} renamed to ${event.name}`);
      }
    }
  });

  return {
    list: async (graphId) => {
      const inGraph = graphId === undefined ? undefined : eq(concepts.graphId, graphId);
      return toRecords(await db.select().from(concepts).where(inGraph).orderBy(concepts.name, concepts.graphId));
    },

    find: async (idOrName, graphId) => {
      const row = await findRow(idOrName, graphId);
      return row === undefined ? null : toRecord(row, await deps.scopes.upstreamsOf(row.graphId));
    },

    save: async (graphId, definition) => {
      const upstreams = await deps.scopes.upstreamsOf(graphId);
      const { concept, problems } = readDefinition(definition, upstreams);
      if (concept === null || problems.length > 0) {
        throw badInputWith(new ConceptValidationError(problems).message, { problems });
      }
      const { name } = concept;
      const row = await db.transaction(async (tx) => {
        const [namesake] = await tx
          .select({ id: concepts.id })
          .from(concepts)
          .where(and(eq(concepts.graphId, graphId), eq(concepts.name, name)));
        return writeConcept(tx, { graphId, name, definition, existingId: namesake?.id ?? null });
      });
      console.log(`[concepts] ${concept.name}: saved`);
      await deps.changes?.emit({ scope: graphId, reason: `concept ${concept.name} saved` });
      return toRecord(row, upstreams);
    },

    remove: async (id) => {
      const row = await findRow(id);
      if (row === undefined) {
        return false;
      }
      await db.transaction((tx) => removeConcept(tx, row.id));
      console.log(`[concepts] ${row.name}: removed`);
      await deps.changes?.emit({ scope: row.graphId, reason: `concept ${row.name} removed` });
      return true;
    },
  };
}
