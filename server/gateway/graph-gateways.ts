// Every API Symphony serves: one served graph per stored graph, and the unified API composed from them and the
// upstreams in no graph. A change recomposes only the APIs it touches. A graph whose served schema changed recomposes
// the unified API after it.
import type { RequestHandler } from 'express';
import { GATEWAY_DEFAULTS, type GatewaySettings } from '../core/defaults.ts';
import { ErrorCode } from '../core/errors.ts';
import type { EventFeed } from '../core/events.ts';
import {
  type Graph,
  GraphChange,
  type GraphEvent,
  type GraphService,
  type SourcesChange,
  type UnifiedService,
  type UpstreamEvent,
} from '../core/services.ts';
import { HttpStatus } from '../core/wire.ts';
import { errorBody } from '../upstreams/upstream-service.ts';
import { type AssemblyDeps, assemble } from './assembly.ts';
import { createServedGraph, type ServedGraph, STARTING_STATUS } from './served-graph.ts';
import { GRAPH_ENDPOINT_PATTERN, UNIFIED_ENDPOINT, UNIFIED_UPSTREAM_ID } from './unified-names.ts';

/** A served schema that changed. */
export interface ServedSchemaChange {
  /** The upstream id modules know it by: the graph's id, or the unified API's. */
  upstreamId: string;
}

/** What the gateways read, follow and send through. */
export interface GraphGatewaysDeps extends Omit<AssemblyDeps, 'executeGraph'> {
  graphs: GraphService;
  /** Concept and override changes, each recomposing its scope. */
  changes?: EventFeed<SourcesChange>;
  /** Upstream changes, each recomposing the APIs the upstream is in. */
  upstreamEvents?: EventFeed<UpstreamEvent>;
  /** Graph changes: a new one is served, a changed one recomposed, a removed one closed. */
  graphEvents?: EventFeed<GraphEvent>;
  /** Told whenever an API's served schema changes. */
  servedSchemas?: EventFeed<ServedSchemaChange>;
  /** How the gateways reach upstreams. Default: the global fetch. */
  fetch?: typeof fetch;
}

/** The served graphs and the unified API. */
export interface GraphGateways extends UnifiedService {
  /** The unified API. */
  unified: ServedGraph;
  /**
   * Finds a served graph.
   *
   * @param graphId - The graph's id.
   * @returns The graph as served, or null for one that is not served yet or is gone.
   */
  find(graphId: string): ServedGraph | null;
  /** Serves the graphs over HTTP at GRAPH_ENDPOINT_PATTERN. Mount it behind express.json. */
  handler: RequestHandler<{ graph: string }>;
  /** Composes every graph in the background, then the unified API; changes recompose from then on. */
  start(): void;
  /** Resolves once no composition is waiting or running anywhere. */
  whenIdle(): Promise<void>;
  /** Stops recomposing and closes every gateway. */
  dispose(): Promise<void>;
}

/**
 * Builds the gateways. Nothing is composed until `start`.
 *
 * @param deps - The services they compose from, the feeds they follow, and how they reach upstreams.
 * @param [overrides] - Gateway settings to replace.
 * @returns The gateways.
 */
export function createGraphGateways(deps: GraphGatewaysDeps, overrides: Partial<GatewaySettings> = {}): GraphGateways {
  const settings = { ...GATEWAY_DEFAULTS, ...overrides };
  const fetchDeps = deps.fetch ? { fetch: deps.fetch } : {};
  const served = new Map<string, ServedGraph>();
  /** The upstreams each graph had when last looked at: an upstream's removal has already left the graph's row. */
  let memberships = new Map<string, readonly string[]>();
  const assembly: AssemblyDeps = {
    ...deps,
    executeGraph: async (graphId, request) => {
      const gateway = served.get(graphId);
      return gateway?.execute(request) ?? errorBody('The graph that serves this is gone.', ErrorCode.UpstreamFailed);
    },
  };
  let starting: Promise<void> | null = null;
  let isDisposed = false;

  const unified = createServedGraph(
    {
      label: 'The unified API',
      graphqlEndpoint: UNIFIED_ENDPOINT,
      assemble: () => assemble(assembly, null),
      onServed: async () => deps.servedSchemas?.emit({ upstreamId: UNIFIED_UPSTREAM_ID }),
      ...fetchDeps,
    },
    settings,
  );

  /**
   * Starts serving a graph.
   *
   * @param graph - The graph.
   * @returns It, as served.
   */
  const serve = (graph: Pick<Graph, 'id' | 'name'>): ServedGraph => {
    const gateway = createServedGraph(
      {
        label: `The graph "${graph.name}"`,
        graphqlEndpoint: GRAPH_ENDPOINT_PATTERN,
        assemble: () => assemble(assembly, graph.id),
        onServed: async () => {
          unified.requestRecompose(`graph ${graph.name} changed`);
          await deps.servedSchemas?.emit({ upstreamId: graph.id });
        },
        ...fetchDeps,
      },
      settings,
    );
    served.set(graph.id, gateway);
    gateway.start();
    return gateway;
  };

  /**
   * Reads which upstreams each graph has now.
   *
   * @returns The memberships before, and now.
   */
  const refreshMemberships = async () => {
    const before = memberships;
    memberships = new Map((await deps.graphs.list()).map((graph) => [graph.id, graph.upstreamIds]));
    return { before, now: memberships };
  };

  const startAll = async (): Promise<void> => {
    const graphs = await deps.graphs.list();
    memberships = new Map(graphs.map((graph) => [graph.id, graph.upstreamIds]));
    await Promise.all(graphs.map((graph) => serve(graph).whenIdle()));
    // After the graphs, so the unified API's first schema already has them and no module is checked against less.
    if (isDisposed === false) {
      unified.start();
    }
  };

  deps.changes?.subscribe((change) => {
    const target = change.scope === null ? unified : served.get(change.scope);
    target?.requestRecompose(change.reason);
  });

  deps.upstreamEvents?.subscribe(async (event) => {
    const reason = `upstream ${event.name} ${event.change}`;
    const { before, now } = await refreshMemberships();
    const holders = [...served.keys()].filter(
      (id) => before.get(id)?.includes(event.id) === true || now.get(id)?.includes(event.id) === true,
    );
    if (holders.length === 0) {
      unified.requestRecompose(reason);
      return;
    }
    for (const id of holders) {
      served.get(id)?.requestRecompose(reason);
    }
  });

  deps.graphEvents?.subscribe(async (event) => {
    const isRunning = starting !== null && isDisposed === false;
    if (isRunning === false) {
      return;
    }
    await refreshMemberships();
    const gateway = served.get(event.id);
    if (event.change === GraphChange.Removed) {
      served.delete(event.id);
      await gateway?.dispose();
    } else if (gateway === undefined) {
      serve(event);
    } else {
      gateway.requestRecompose(`graph ${event.name} ${event.change}`);
    }
    // Its upstreams join or leave the unified API whatever its own schema does.
    unified.requestRecompose(`graph ${event.name} ${event.change}`);
  });

  return {
    unified,

    find: (graphId) => served.get(graphId) ?? null,

    status: (scope) => (scope === null ? unified.status() : (served.get(scope)?.status() ?? STARTING_STATUS)),

    handler: async (request, response, next) => {
      const graph = await deps.graphs.find(request.params.graph);
      if (graph === null) {
        const message = `There is no graph "${request.params.graph}".`;
        response.status(HttpStatus.NotFound).json({ errors: [{ message }] });
        return;
      }
      const gateway = served.get(graph.id);
      if (gateway === undefined) {
        const message = `The graph "${graph.name}" is still starting. Try again shortly.`;
        response.status(HttpStatus.ServiceUnavailable).json({ errors: [{ message }] });
        return;
      }
      return gateway.handler(request as Parameters<RequestHandler>[0], response, next);
    },

    start: () => {
      starting ??= startAll();
    },

    whenIdle: async () => {
      await starting;
      await Promise.all([...served.values()].map((gateway) => gateway.whenIdle()));
      // Graphs feed the unified API and nothing feeds them back, so it is idle last.
      await unified.whenIdle();
    },

    dispose: async () => {
      isDisposed = true;
      await starting;
      await Promise.all([...served.values(), unified].map((gateway) => gateway.dispose()));
    },
  };
}
