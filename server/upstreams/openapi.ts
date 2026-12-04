// REST APIs described by an OpenAPI 3 document, as upstreams. Their schema is generated from the document, and their
// requests run on a small gateway of their own, which turns each GraphQL field into the REST call it stands for.
import { errorMessage } from '@cubicecho/server-kit/graphql';
import { loadOpenAPISubgraph } from '@omnigraph/openapi';
import { type IntrospectionQuery, introspectionFromSchema } from 'graphql';
import { upstreamFailed } from '../core/errors.ts';
import type { GraphQLRequest, GraphQLResponseBody } from '../core/services.ts';
import { composeSupergraph } from '../gateway/compose.ts';
import { createUnifiedGateway, type UnifiedGateway } from '../gateway/gateway.ts';
import { type LoadContext, meshLogger } from '../gateway/logger.ts';
import type { OpenAPISource } from '../gateway/sources.ts';

/** Where an OpenAPI upstream's own gateway is asked, in-process: the host is never resolved. */
const IN_PROCESS_URL = 'http://openapi.in-process/graphql';

/**
 * Checks that a fetched body is an OpenAPI (or Swagger) document, so a 404 page that happens to be JSON fails here
 * with its reason instead of later as an empty schema.
 *
 * @param name - The upstream's name, for the message.
 * @param text - The body.
 * @throws UPSTREAM_FAILED when it is not JSON, or JSON without an `openapi` or `swagger` version.
 */
export function assertOpenAPIDocument(name: string, text: string): void {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    throw upstreamFailed(`${name}'s OpenAPI document is not JSON.`);
  }
  const isDocument =
    typeof document === 'object' && document !== null && ('openapi' in document || 'swagger' in document);
  if (isDocument === false) {
    throw upstreamFailed(
      `${name}'s spec URL answered JSON that is not an OpenAPI document (it has no "openapi" field).`,
    );
  }
}

/**
 * Generates the GraphQL schema an OpenAPI document describes, as an introspection result the schema cache stores.
 *
 * @param source - The upstream as a source: its name, base URL and spec URL.
 * @param document - The document, already fetched from `source.specUrl`.
 * @param send - Fetches anything else the document references.
 * @returns The introspection.
 * @throws UPSTREAM_FAILED when the document can't be turned into a schema.
 */
export async function introspectOpenAPI(
  source: OpenAPISource,
  document: string,
  send: typeof fetch,
): Promise<IntrospectionQuery> {
  const context: LoadContext = {
    // The document was fetched (and checked) already; anything it references goes out as usual.
    fetch: async (url, init) =>
      url === source.specUrl
        ? new Response(document, { headers: { 'content-type': 'application/json' } })
        : send(url, init),
    cwd: process.cwd(),
    logger: meshLogger,
  };
  try {
    const schema = await loadOpenAPISubgraph(source.name, { source: source.specUrl, endpoint: source.endpoint })(
      context,
    ).schema$;
    return introspectionFromSchema(schema, { descriptions: true, inputValueDeprecation: true });
  } catch (error) {
    throw upstreamFailed(`${source.name}'s OpenAPI document could not be turned into a schema: ${errorMessage(error)}`);
  }
}

/** Runs requests on OpenAPI upstreams, each on a gateway of its own that is built once per schema. */
export interface OpenAPIExecutors {
  /**
   * Runs one request, already validated against the upstream's cached schema.
   *
   * @param id - The upstream's id, which its gateway is kept under.
   * @param source - The upstream as a source, its headers resolved.
   * @param schemaHash - Its cached schema's hash: a new one builds the gateway again.
   * @param request - The request.
   * @param signal - Aborts it.
   * @returns The response body.
   * @throws UPSTREAM_FAILED when the gateway can't be built.
   */
  execute(
    id: string,
    source: OpenAPISource,
    schemaHash: string,
    request: GraphQLRequest,
    signal: AbortSignal,
  ): Promise<GraphQLResponseBody>;
  /**
   * Closes an upstream's gateway, once it is removed.
   *
   * @param id - The upstream's id.
   */
  forget(id: string): Promise<void>;
}

/** One upstream's gateway, and what it was built from. */
interface Built {
  /** Changes whenever anything the gateway was built from does. */
  key: string;
  gateway: Promise<UnifiedGateway>;
}

/**
 * Builds the executors.
 *
 * @param send - How the gateways fetch documents and call the REST APIs.
 * @returns The executors.
 */
export function createOpenAPIExecutors(send: typeof fetch): OpenAPIExecutors {
  const built = new Map<string, Built>();

  /**
   * Finds or builds the gateway for an upstream as it is now. One built from anything older is closed.
   *
   * @param id - The upstream's id.
   * @param source - The upstream as a source.
   * @param schemaHash - Its cached schema's hash.
   * @returns The gateway.
   */
  const gatewayOf = (id: string, source: OpenAPISource, schemaHash: string): Promise<UnifiedGateway> => {
    const key = JSON.stringify([schemaHash, source.endpoint, source.specUrl, source.headers ?? {}]);
    const known = built.get(id);
    if (known?.key === key) {
      return known.gateway;
    }
    const gateway = composeSupergraph([source], { fetch: send }).then((supergraph) =>
      createUnifiedGateway({ supergraph, fetch: send }),
    );
    built.set(id, { key, gateway });
    // A failed build is forgotten, so the next request tries again.
    gateway.catch(() => {
      if (built.get(id)?.gateway === gateway) {
        built.delete(id);
      }
    });
    if (known !== undefined) {
      void known.gateway.then((old) => old.dispose()).catch(() => undefined);
    }
    return gateway;
  };

  return {
    execute: async (id, source, schemaHash, request, signal) => {
      let gateway: UnifiedGateway;
      try {
        gateway = await gatewayOf(id, source, schemaHash);
      } catch (error) {
        throw upstreamFailed(`${source.name}'s gateway could not be built: ${errorMessage(error)}`);
      }
      const response = await gateway.runtime.fetch(IN_PROCESS_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(request),
        signal,
      });
      return (await response.json()) as GraphQLResponseBody;
    },
    forget: async (id) => {
      const known = built.get(id);
      built.delete(id);
      await known?.gateway.then((gateway) => gateway.dispose()).catch(() => undefined);
    },
  };
}
