// What each API is composed from: a graph from its upstreams, and the unified API from the graphs and the upstreams
// in none of them. A graph is described as a built-in upstream, whose schema is the one it serves.
import {
  type CachedSchema,
  type Graph,
  type GraphScope,
  type GraphService,
  type Upstream,
  UpstreamKind,
  type UpstreamService,
} from '../core/services.ts';
import { graphEndpoint } from './unified-names.ts';

/** What the scopes are read from. */
export interface ScopesDeps {
  /** The stored upstreams. */
  upstreams: UpstreamService;
  graphs: GraphService;
  /** The schema a graph is serving; null until it has composed. */
  servedSchema: (graphId: string) => CachedSchema | null;
}

/** Reads what each API is composed from. */
export interface Scopes {
  /**
   * Lists what an API is composed from, with or without a cached schema.
   *
   * @param scope - The graph, or the unified API.
   * @returns Its upstreams; a graph that is gone has none.
   */
  upstreamsOf(scope: GraphScope): Promise<Upstream[]>;
  /**
   * Describes a graph as a built-in upstream.
   *
   * @param graph - The graph.
   * @returns The upstream: its id and name are the graph's.
   */
  graphUpstream(graph: Graph): Upstream;
}

/**
 * Builds the scopes.
 *
 * @param deps - The upstreams, the graphs and what they serve.
 * @returns The scopes.
 */
export function createScopes(deps: ScopesDeps): Scopes {
  const graphUpstream = (graph: Graph): Upstream => ({
    id: graph.id,
    name: graph.name,
    kind: UpstreamKind.GraphQL,
    url: graphEndpoint(graph.name),
    specUrl: null,
    headers: [],
    schema: deps.servedSchema(graph.id),
    builtIn: true,
    createdAt: graph.createdAt,
  });

  return {
    graphUpstream,

    upstreamsOf: async (scope) => {
      const [upstreams, graphs] = await Promise.all([deps.upstreams.list(), deps.graphs.list()]);
      if (scope !== null) {
        const members = graphs.find((graph) => graph.id === scope)?.upstreamIds ?? [];
        return upstreams.filter((upstream) => members.includes(upstream.id));
      }
      const grouped = new Set(graphs.flatMap((graph) => graph.upstreamIds));
      return [...graphs.map(graphUpstream), ...upstreams.filter((upstream) => grouped.has(upstream.id) === false)];
    },
  };
}
