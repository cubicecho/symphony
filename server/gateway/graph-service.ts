// The stored graphs: which upstreams each one groups. What a graph serves is graph-gateways.ts.

import { badInput, conflict, notFound } from '@cubicecho/server-kit/graphql';
import { asc, eq, inArray } from 'drizzle-orm';
import { UUID_PATTERN } from '../core/consts.ts';
import { GRAPH_DEFAULTS } from '../core/defaults.ts';
import type { EventFeed } from '../core/events.ts';
import {
  type Graph,
  GraphChange,
  type GraphEvent,
  type GraphInput,
  type GraphService,
  type PackageOwner,
  type UpstreamService,
} from '../core/services.ts';
import type { Database } from '../db/client.ts';
import { graphs, graphUpstreams, modules, moduleUpstreams } from '../db/schema.ts';
import { UNIFIED_UPSTREAM_NAME } from './unified-names.ts';

/** What the service talks to. */
export interface GraphServiceDeps {
  db: Database;
  /** The stored upstreams, which graphs group and share a namespace with. */
  upstreams: UpstreamService;
  /** Told after every add, update and remove, once the write is done. */
  events?: EventFeed<GraphEvent>;
}

type GraphRow = typeof graphs.$inferSelect;

/** A graph's name is in its URL and prefixes GraphQL names that clash, so it is a slug. */
const GRAPH_NAME = /^[a-z][a-z0-9-]*$/;

/** A graph to write, checked. */
export interface GraphWrite {
  name: string;
  /** Its upstreams' ids, each once. */
  upstreamIds: readonly string[];
  /** The graph to change, or null for a new one. */
  existingId: string | null;
  /** The package it is written for; left out, the row's owner stays as it is. */
  owner?: PackageOwner;
}

/**
 * Writes a graph and its upstreams. It checks nothing and announces nothing: the caller checks first, and announces
 * once its transaction has committed.
 *
 * @param db - The database, or a transaction open on it.
 * @param write - The graph.
 * @returns The graph's row.
 */
export async function writeGraph(db: Database, write: GraphWrite): Promise<GraphRow> {
  const values = { name: write.name, ...write.owner };
  const [written] =
    write.existingId === null
      ? await db.insert(graphs).values(values).returning()
      : await db.update(graphs).set(values).where(eq(graphs.id, write.existingId)).returning();
  if (written === undefined) {
    throw new Error('The graph write returned no row.');
  }
  await db.delete(graphUpstreams).where(eq(graphUpstreams.graphId, written.id));
  if (write.upstreamIds.length > 0) {
    const members = write.upstreamIds.map((upstreamId) => ({ graphId: written.id, upstreamId }));
    await db.insert(graphUpstreams).values(members);
  }
  return written;
}

/**
 * Removes a graph; its upstreams, its concepts and the wiring overrides in its scope go with it. It checks nothing and
 * announces nothing: the caller checks that no module reads it first, and announces once its transaction has
 * committed, which is what clears the overrides named for it in other scopes.
 *
 * @param db - The database, or a transaction open on it.
 * @param id - The graph's id.
 * @returns Whether there was one to remove.
 */
export async function removeGraph(db: Database, id: string): Promise<boolean> {
  const removed = await db.delete(graphs).where(eq(graphs.id, id)).returning({ id: graphs.id });
  return removed.length > 0;
}

/**
 * Builds the graph service.
 *
 * @param deps - The database, the upstreams and the feed.
 * @returns The service.
 */
export function createGraphService(deps: GraphServiceDeps): GraphService {
  const { db } = deps;

  const list = async (): Promise<Graph[]> => {
    const [rows, members] = await Promise.all([
      db.select().from(graphs).orderBy(asc(graphs.createdAt), asc(graphs.id)),
      db.select().from(graphUpstreams).orderBy(graphUpstreams.upstreamId),
    ]);
    return rows.map((row) => ({
      ...row,
      upstreamIds: members.filter((member) => member.graphId === row.id).map((member) => member.upstreamId),
    }));
  };

  const find = async (idOrName: string): Promise<Graph | null> => {
    const isId = UUID_PATTERN.test(idOrName);
    return (await list()).find((graph) => (isId ? graph.id : graph.name) === idOrName) ?? null;
  };

  const resolve = async (idOrName?: string): Promise<Graph> => {
    const all = await list();
    const names = all.map((graph) => graph.name).join(', ');
    if (idOrName === undefined) {
      const [only, ...others] = all;
      if (only === undefined) {
        throw badInput('There are no graphs yet. Add a graph with the upstreams that share concepts first.');
      }
      if (others.length > 0) {
        throw badInput(`Say which graph: ${names}.`);
      }
      return only;
    }
    const graph = all.find((one) => one.id === idOrName || one.name === idOrName);
    if (graph === undefined) {
      throw notFound(`There is no graph "${idOrName}".${names === '' ? '' : ` The graphs: ${names}.`}`);
    }
    return graph;
  };

  /**
   * Checks a graph's name: a slug that no upstream, and no other graph, has.
   *
   * @param name - The name, trimmed.
   * @param ownId - The graph being changed, when one is.
   * @throws BAD_USER_INPUT, CONFLICT.
   */
  const checkName = async (name: string, ownId: string | null): Promise<void> => {
    const isValid = GRAPH_NAME.test(name) && name.length <= GRAPH_DEFAULTS.maxNameChars;
    if (isValid === false) {
      throw badInput(
        `A graph's name is 1–${GRAPH_DEFAULTS.maxNameChars} lowercase letters, digits or dashes, starting with a letter.`,
      );
    }
    if (name === UNIFIED_UPSTREAM_NAME) {
      throw badInput(`"${UNIFIED_UPSTREAM_NAME}" is the name of the built-in unified API; pick another name.`);
    }
    const namesake = await find(name);
    const isTaken = namesake !== null && namesake.id !== ownId;
    if (isTaken) {
      throw conflict(`A graph named "${name}" already exists.`);
    }
    const isUpstream = (await deps.upstreams.find(name)) !== null;
    if (isUpstream) {
      throw conflict(
        `An upstream is named "${name}". Modules name graphs and upstreams the same way; pick another name.`,
      );
    }
  };

  /**
   * Resolves the upstreams a graph is given.
   *
   * @param idsOrNames - Either.
   * @returns Their ids, each once.
   * @throws NOT_FOUND.
   */
  const upstreamIdsOf = async (idsOrNames: readonly string[]): Promise<string[]> => {
    const found = await Promise.all(
      idsOrNames.map(async (idOrName) => {
        const upstream = await deps.upstreams.find(idOrName);
        if (upstream === null) {
          throw notFound(`There is no upstream "${idOrName}".`);
        }
        return upstream.id;
      }),
    );
    return [...new Set(found)];
  };

  /**
   * Writes a graph and its upstreams together.
   *
   * @param input - Its name and upstreams.
   * @param existing - The graph to change, or null for a new one.
   * @returns The graph.
   */
  const write = async (input: GraphInput, existing: Graph | null): Promise<Graph> => {
    const name = input.name.trim();
    await checkName(name, existing?.id ?? null);
    const upstreamIds = await upstreamIdsOf(input.upstreams);
    const row = await db.transaction((tx) => writeGraph(tx, { name, upstreamIds, existingId: existing?.id ?? null }));
    const change = existing === null ? GraphChange.Added : GraphChange.Updated;
    console.log(`[graphs] ${name}: ${change}`);
    await deps.events?.emit({ change, id: row.id, name, previousName: existing?.name ?? name });
    return { ...row, upstreamIds };
  };

  return {
    list,
    find,
    resolve,

    add: (input) => write(input, null),

    update: async (id, input) => write(input, await resolve(id)),

    save: async (input) => {
      const name = input.name.trim();
      const namesake = (await list()).find((graph) => graph.name === name) ?? null;
      return write(input, namesake);
    },

    remove: async (id) => {
      const graph = await find(id);
      if (graph === null) {
        return false;
      }
      const reading = db
        .select({ moduleId: moduleUpstreams.moduleId })
        .from(moduleUpstreams)
        .where(eq(moduleUpstreams.upstreamId, graph.id));
      const readers = await db.select({ name: modules.name }).from(modules).where(inArray(modules.id, reading));
      if (readers.length > 0) {
        const names = readers.map((module) => module.name).join(', ');
        throw conflict(`Modules are written against the graph "${graph.name}": ${names}. Delete or move them first.`);
      }
      await db.transaction((tx) => removeGraph(tx, graph.id));
      console.log(`[graphs] ${graph.name}: removed`);
      await deps.events?.emit({
        change: GraphChange.Removed,
        id: graph.id,
        name: graph.name,
        previousName: graph.name,
      });
      return true;
    },
  };
}
