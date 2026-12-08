// The unified API and the graphs as upstreams modules can be written against. They are built in: they have no
// upstream row, so they are added by decorating the upstream service the admin API, /mcp, /proxy and the modules see.
// The gateways themselves compose from the undecorated service, so none composes from its own output.
import { badInput, conflict, errorMessage } from '@cubicecho/server-kit/graphql';
import { GraphQLError } from 'graphql';
import { ErrorCode } from '../core/errors.ts';
import {
  type Graph,
  type GraphQLResponseBody,
  type GraphService,
  type Upstream,
  type UpstreamInput,
  UpstreamKind,
  type UpstreamService,
} from '../core/services.ts';
import { errorBody, isSubscriptionRequest, ProxyTransport, refusalOf } from '../upstreams/upstream-service.ts';
import type { GraphGateways } from './graph-gateways.ts';
import type { Scopes } from './scopes.ts';
import type { ServedGraph } from './served-graph.ts';
import { UNIFIED_ENDPOINT, UNIFIED_UPSTREAM_ID, UNIFIED_UPSTREAM_NAME } from './unified-names.ts';

/** What the decorator reads. */
export interface GraphUpstreamsDeps {
  /** The upstreams as stored, which the gateways compose from. */
  upstreams: UpstreamService;
  graphs: GraphService;
  scopes: Pick<Scopes, 'graphUpstream'>;
  gateways: Pick<GraphGateways, 'find'> & { unified: Pick<ServedGraph, 'servedSchema' | 'execute' | 'subscribe'> };
}

/** A built-in upstream and what answers for it; nothing does for a graph that is not served yet. */
interface BuiltIn {
  upstream: Upstream;
  gateway: Pick<ServedGraph, 'execute' | 'subscribe'> | null;
}

/**
 * Whether an id or name means the unified API.
 *
 * @param idOrName - What the caller passed.
 * @returns True for its id or its name.
 */
export function isUnifiedUpstream(idOrName: string): boolean {
  return idOrName === UNIFIED_UPSTREAM_ID || idOrName === UNIFIED_UPSTREAM_NAME;
}

/** Refuses a subscription to the unified API, which doesn't stream them; the graphs do. */
const UNIFIED_SUBSCRIPTION_REFUSAL: GraphQLResponseBody = errorBody(
  `The ${UNIFIED_UPSTREAM_NAME} API does not stream subscriptions yet. Subscribe through the graph or upstream that serves the field: tag the document gql.from('<graph or upstream>').`,
  ErrorCode.BadUserInput,
);

/**
 * Says that a built-in upstream has nothing to check a request against yet.
 *
 * @param name - The upstream's name.
 * @returns The body.
 */
function noSchemaBody(name: string): GraphQLResponseBody {
  return errorBody(
    `The ${name} API has no schema yet: no composition has succeeded. Its status in the admin API says why.`,
    ErrorCode.UpstreamFailed,
  );
}

/**
 * Adds the unified API and every graph to an upstream service. A built-in upstream's schema is its served
 * supergraph's, and its requests are validated against it, then run in-process on its gateway. It can't be added,
 * updated, refreshed or removed here.
 *
 * @param deps - The stored upstreams, the graphs, and what serves them.
 * @returns The same service with the unified API and the graphs first in every list.
 */
export function withGraphUpstreams(deps: GraphUpstreamsDeps): UpstreamService {
  const { upstreams, gateways } = deps;
  const unified = (): Upstream => ({
    id: UNIFIED_UPSTREAM_ID,
    name: UNIFIED_UPSTREAM_NAME,
    kind: UpstreamKind.GraphQL,
    url: UNIFIED_ENDPOINT,
    specUrl: null,
    headers: [],
    schema: gateways.unified.servedSchema(),
    builtIn: true,
  });
  const graphUpstream = (graph: Graph) => deps.scopes.graphUpstream(graph);

  /**
   * Finds a built-in upstream.
   *
   * @param idOrName - What the caller passed.
   * @returns It and its gateway, or null when nothing built in has that id or name.
   */
  const findBuiltIn = async (idOrName: string): Promise<BuiltIn | null> => {
    if (isUnifiedUpstream(idOrName)) {
      return { upstream: unified(), gateway: gateways.unified };
    }
    const graph = await deps.graphs.find(idOrName);
    return graph === null ? null : { upstream: graphUpstream(graph), gateway: gateways.find(graph.id) };
  };

  /**
   * Refuses a write to a built-in upstream.
   *
   * @param idOrName - What the caller passed.
   * @param what - The refused action, as in `edited`.
   * @throws BAD_USER_INPUT when it is built in.
   */
  const refuseBuiltIn = async (idOrName: string, what: string): Promise<void> => {
    if (isUnifiedUpstream(idOrName)) {
      throw badInput(
        `"${UNIFIED_UPSTREAM_NAME}" is the built-in unified API and can't be ${what}: it follows the graphs and the other upstreams.`,
      );
    }
    const graph = await deps.graphs.find(idOrName);
    if (graph !== null) {
      throw badInput(`"${graph.name}" is a graph and can't be ${what} as an upstream. Change the graph instead.`);
    }
  };

  /**
   * Refuses a built-in upstream's name for any other upstream.
   *
   * @param input - What adding or updating an upstream takes.
   * @throws BAD_USER_INPUT for the unified API's name, CONFLICT for a graph's.
   */
  const refuseReservedName = async (input: UpstreamInput): Promise<void> => {
    const name = input.name.trim();
    if (name === UNIFIED_UPSTREAM_NAME) {
      throw badInput(`"${UNIFIED_UPSTREAM_NAME}" is the name of the built-in unified API; pick another name.`);
    }
    const namesake = await deps.graphs.find(name);
    if (namesake !== null) {
      throw conflict(`A graph is named "${name}". Modules name graphs and upstreams the same way; pick another name.`);
    }
  };

  return {
    list: async () => {
      const [graphs, stored] = await Promise.all([deps.graphs.list(), upstreams.list()]);
      return [unified(), ...graphs.map(graphUpstream), ...stored];
    },

    find: async (idOrName) => (await findBuiltIn(idOrName))?.upstream ?? upstreams.find(idOrName),

    add: async (input) => {
      await refuseReservedName(input);
      return upstreams.add(input);
    },

    update: async (id, input) => {
      await refuseBuiltIn(id, 'edited');
      await refuseReservedName(input);
      return upstreams.update(id, input);
    },

    save: async (input) => {
      await refuseReservedName(input);
      return upstreams.save(input);
    },

    remove: async (id) => {
      await refuseBuiltIn(id, 'removed');
      return upstreams.remove(id);
    },

    refresh: async (id) => {
      await refuseBuiltIn(id, 'refreshed');
      return upstreams.refresh(id);
    },

    subscribe: async (id, request, options) => {
      const builtIn = await findBuiltIn(id);
      if (builtIn === null) {
        return upstreams.subscribe(id, request, options);
      }
      const { upstream, gateway } = builtIn;
      if (isUnifiedUpstream(upstream.id)) {
        return { isOpen: false, body: UNIFIED_SUBSCRIPTION_REFUSAL };
      }
      if (upstream.schema === null || gateway === null) {
        return { isOpen: false, body: noSchemaBody(upstream.name) };
      }
      const refusal = refusalOf(upstream.name, upstream.schema, request, ProxyTransport.Stream);
      if (refusal !== null) {
        return { isOpen: false, body: refusal };
      }
      try {
        return await gateway.subscribe(request, options);
      } catch (error) {
        const code = error instanceof GraphQLError ? String(error.extensions.code) : ErrorCode.UpstreamFailed;
        return { isOpen: false, body: errorBody(errorMessage(error), code) };
      }
    },

    execute: async (id, request) => {
      const builtIn = await findBuiltIn(id);
      if (builtIn === null) {
        return upstreams.execute(id, request);
      }
      const { upstream, gateway } = builtIn;
      // Refused the same way whether it came as JSON or as a stream, so the caller isn't sent to SSE in vain. A graph's
      // subscription sent as JSON is refused by refusalOf, which says to stream it.
      if (isUnifiedUpstream(upstream.id) && isSubscriptionRequest(request)) {
        return UNIFIED_SUBSCRIPTION_REFUSAL;
      }
      if (upstream.schema === null || gateway === null) {
        return noSchemaBody(upstream.name);
      }
      return refusalOf(upstream.name, upstream.schema, request) ?? gateway.execute(request);
    },
  };
}
