// The `graph` argument the concept, wiring and proposal tools take.
import { z } from 'zod';
import type { GraphScope, Services } from '../core/services.ts';

/** A graph, by name or id. Each tool says what leaving it out means. */
export const graphArg = z.string().min(1).describe("The graph's name (from `list_graphs`), or its id.");

/**
 * Reads a `graph` argument that means every graph when it is left out.
 *
 * @param services - The shared services.
 * @param graph - What the agent passed.
 * @returns The filter; empty when it is left out.
 * @throws NOT_FOUND.
 */
export async function graphFilter(services: Services, graph: string | undefined): Promise<{ graphId?: string }> {
  return graph === undefined ? {} : { graphId: (await services.graphs.resolve(graph)).id };
}

/**
 * Reads a `graph` argument that means the unified API when it is left out.
 *
 * @param services - The shared services.
 * @param graph - What the agent passed.
 * @returns The scope.
 * @throws NOT_FOUND.
 */
export async function scopeOf(services: Services, graph: string | undefined): Promise<GraphScope> {
  return graph === undefined ? null : (await services.graphs.resolve(graph)).id;
}
