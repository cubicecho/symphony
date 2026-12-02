import type { createGatewayRuntime } from '@graphql-hive/gateway-runtime';
import { createDefaultExecutor } from '@graphql-mesh/transport-common';
import httpTransport from '@graphql-mesh/transport-http';
import restTransport from '@graphql-mesh/transport-rest';
import { print } from 'graphql';
import { meshLogger } from './logger.ts';
import { type GraphSource, IN_PROCESS_TRANSPORT, type Source } from './sources.ts';

/** The gateway's `transports` option: a transport per kind a supergraph's `@transport` directive names. */
type Transports = NonNullable<Parameters<typeof createGatewayRuntime>[0]['transports']>;
type TransportsGetter = Extract<Transports, (kind: string) => unknown>;
type Transport = Extract<Awaited<ReturnType<TransportsGetter>>, { getSubgraphExecutor: unknown }>;

type Executor = ReturnType<typeof createDefaultExecutor>;
type RestOptions = Parameters<typeof restTransport.getSubgraphExecutor>[0];

/** The REST transport, given the logger it still takes; gateway-runtime 3 no longer hands one to its transports. */
const restWithLogger: Transport = {
  getSubgraphExecutor: (options) =>
    // Its types are transport-common 1's, whose `log` is another major of the same logger class. It reads no `log`.
    restTransport.getSubgraphExecutor({ ...options, logger: meshLogger } as unknown as RestOptions),
};

/**
 * Executes a graph on its own gateway.
 *
 * @param source - The graph.
 * @returns The executor.
 */
function graphExecutor(source: GraphSource): Executor {
  const execute = async ({ document, variables, operationName }: Parameters<Executor>[0]) =>
    source.execute({
      query: print(document),
      variables: variables ?? null,
      operationName: operationName ?? null,
    });
  // An executor is generic over the data its caller expects, which no runtime value can promise.
  return execute as Executor;
}

/**
 * Executes an in-process source's schema, or a graph's own gateway, directly with no network.
 *
 * @param getSources - Reads the sources being served, so a swap reaches executors built later.
 * @returns The transport.
 */
function inProcessTransport(getSources: () => readonly Source[]): Transport {
  return {
    getSubgraphExecutor: ({ subgraphName }) => {
      const source = getSources().find((one) => one.name === subgraphName);
      if (source?.kind === 'graph') {
        return graphExecutor(source);
      }
      if (source?.kind !== 'schema') {
        throw new Error(`No in-process source ${subgraphName}.`);
      }
      return createDefaultExecutor(source.schema);
    },
  };
}

/**
 * Builds the gateway's transports: HTTP for GraphQL sources, REST for OpenAPI sources, in-process for schemas and graphs.
 *
 * Subscriptions to a GraphQL source go over SSE only: the HTTP transport's executor asks for `text/event-stream`
 * whenever a supergraph's `@transport` carries no `subscriptions` option, and composition never adds one. That
 * option is where `graphql-ws` would go, for upstreams that only stream over a WebSocket.
 *
 * @param getSources - Reads the sources being served.
 * @returns The `transports` option.
 * @throws {Error} From the getter, for a kind no source produces.
 */
export function createTransports(getSources: () => readonly Source[]): TransportsGetter {
  const byKind: Readonly<Record<string, Transport>> = {
    http: httpTransport,
    rest: restWithLogger,
    [IN_PROCESS_TRANSPORT]: inProcessTransport(getSources),
  };
  return (kind) => {
    const transport = byKind[kind];
    if (transport === undefined) {
      throw new Error(`The gateway has no transport for kind "${kind}".`);
    }
    return transport;
  };
}
