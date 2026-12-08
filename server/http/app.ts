import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { errorMessage, graphqlLogger, REQUEST_ID, useOperationLimits } from '@cubicecho/server-kit/graphql';
import { checkHealth, createStaticHandler, HTTP_DEFAULTS } from '@cubicecho/server-kit/http';
import express, { type Express } from 'express';
import { createYoga } from 'graphql-yoga';
import { createComponentCatalog } from '../catalog/catalog.ts';
import { githubToken, isProduction, lanDiscover, subscriptionSettings, trustProxy, version } from '../core/config.ts';
import type { SubscriptionSettings } from '../core/defaults.ts';
import { createEventFeed } from '../core/events.ts';
import {
  type GraphEvent,
  type GraphQLRequest,
  type Services,
  type SourcesChange,
  UpstreamChange,
  type UpstreamEvent,
} from '../core/services.ts';
import { HttpStatus } from '../core/wire.ts';
import type { Database } from '../db/client.ts';
import { createLanUpstreamService, type LanUpstreams } from '../discovery/lan-upstreams.ts';
import { createConceptService } from '../gateway/concept-service.ts';
import { createGraphGateways, type GraphGateways, type ServedSchemaChange } from '../gateway/graph-gateways.ts';
import { createGraphService } from '../gateway/graph-service.ts';
import { withGraphUpstreams } from '../gateway/graph-upstreams.ts';
import { createProposalService } from '../gateway/proposal-service.ts';
import { createScopes } from '../gateway/scopes.ts';
import { GRAPH_ENDPOINT_PATTERN, UNIFIED_ENDPOINT } from '../gateway/unified-names.ts';
import { createWiringService } from '../gateway/wiring-service.ts';
import { buildSchema, type Context } from '../graphql/schema.ts';
import { createMcpHandler, MCP_ENDPOINT, type McpDoor } from '../mcp/endpoint.ts';
import { createModuleService } from '../modules/module-service.ts';
import { createPackageFetcher, type PackageFetcher } from '../packages/fetch.ts';
import { createPackageService } from '../packages/package-service.ts';
import { createPageService } from '../pages/page-service.ts';
import { createUpstreamService, isSubscriptionRequest } from '../upstreams/upstream-service.ts';
import { createStreamProxy, type StreamProxy, wantsStream } from './stream-proxy.ts';

const GRAPHQL_ENDPOINT = '/graphql';
/** Every path but the server's own, so the web app's routes load index.html. */
const WEB_ROUTES =
  /^(?!\/(graphql|healthz|mcp|unified\/(?:[^/]+\/)?graphql)$)(?!\/proxy\/|\/modules\/[^/]+\/[^/]+\.js$).*/;
/** Where `npm run build` puts the web app. */
export const WEB_DIST = fileURLToPath(new URL('../../dist', import.meta.url));
/** Compiled module code never changes under one URL, since the version is in it. */
const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';

/**
 * What the app is built from. Services left out are built over `db`; the gateways always are. A given `upstreams` is
 * the stored upstreams only: the app adds the unified API and the graphs to what it hands out.
 */
export interface AppDeps extends Partial<Omit<Services, 'unified' | 'lanUpstreams'>> {
  db: Database;
  /** LAN discovery. Default: watching only when `LAN_DISCOVER` is on, and only once boot calls `start`. */
  lanUpstreams?: LanUpstreams;
  /** The key MCP clients send. Empty shuts /mcp. */
  mcpKey: string;
  /** Where packages are loaded from. Default: GitHub, and local directories outside production. */
  packageFetcher?: PackageFetcher;
  /** How upstream requests leave. Tests pass the fixture's fetch. */
  fetch?: typeof fetch;
  /** The built web app's directory. Left out in tests. */
  dist?: string;
  /** Stream limits to replace, over the environment's. Tests shorten the idle timeout. */
  subscriptions?: Partial<SubscriptionSettings>;
}

/** What createApp builds. */
export interface BuiltApp {
  /** The Express app, not listening. */
  app: Express;
  services: Services;
  /** The graphs and the unified API, not composing until `start`; boot starts and disposes them. */
  gateways: GraphGateways;
  /** The proxy's subscription streams; shutdown closes them at the drain deadline. */
  streams: StreamProxy;
  /** LAN discovery; boot starts it after listen and stops it on shutdown. */
  lanUpstreams: LanUpstreams;
  /** The /mcp door; shutdown closes it before the gateways and the database. */
  mcp: McpDoor;
}

/**
 * Reads a proxied request's body.
 *
 * @param body - What express.json parsed.
 * @returns The GraphQL request, or null when it has no `query` string.
 */
function graphqlRequestOf(body: unknown): GraphQLRequest | null {
  const isObject = typeof body === 'object' && body !== null;
  if (isObject === false || 'query' in body === false || typeof body.query !== 'string') {
    return null;
  }
  const variables = 'variables' in body && typeof body.variables === 'object' ? body.variables : null;
  const operationName = 'operationName' in body && typeof body.operationName === 'string' ? body.operationName : null;
  return { query: body.query, variables: variables as Record<string, unknown> | null, operationName };
}

/**
 * Builds the Express app: /graphql for the web app, /mcp for agents, /unified/graphql for the unified API and
 * /unified/<name>/graphql for the graphs, /proxy
 * to the upstreams (subscriptions streamed over SSE), the compiled module code, /healthz, and
 * the built web app when there is one. It does not listen.
 *
 * @param deps - The database, the MCP key, and any services a test replaces.
 * @returns The app, the services it was built with, and the gateways.
 */
export function createApp({ db, mcpKey, dist, subscriptions, ...deps }: AppDeps): BuiltApp {
  const fetchDeps = deps.fetch ? { fetch: deps.fetch } : {};
  // Upstream and graph changes are followed in subscription order: concepts follow renames and wiring moves overrides
  // first, then the gateways recompose.
  const upstreamEvents = createEventFeed<UpstreamEvent>('[upstreams]');
  const graphEvents = createEventFeed<GraphEvent>('[graphs]');
  const changes = createEventFeed<SourcesChange>('[gateway]');
  const servedSchemas = createEventFeed<ServedSchemaChange>('[gateway]');
  // The gateways compose from the stored upstreams; everything else sees them with the unified API and the graphs.
  const stored = deps.upstreams ?? createUpstreamService({ db, events: upstreamEvents, ...fetchDeps });
  const graphs = deps.graphs ?? createGraphService({ db, upstreams: stored, events: graphEvents });
  const scopes = createScopes({
    upstreams: stored,
    graphs,
    servedSchema: (graphId) => gateways.find(graphId)?.servedSchema() ?? null,
  });
  const concepts = deps.concepts ?? createConceptService({ db, scopes, graphs, changes, upstreamEvents });
  const wiring = deps.wiring ?? createWiringService({ db, concepts, scopes, changes, upstreamEvents, graphEvents });
  const gateways: GraphGateways = createGraphGateways({
    upstreams: stored,
    graphs,
    scopes,
    concepts,
    wiring,
    changes,
    upstreamEvents,
    graphEvents,
    servedSchemas,
    ...fetchDeps,
  });
  const upstreams = withGraphUpstreams({ upstreams: stored, graphs, scopes, gateways });
  const modules = deps.modules ?? createModuleService({ db, upstreams });
  // Found APIs become stored upstreams, so it works on those, but may not take a built-in one's name.
  const lanUpstreams =
    deps.lanUpstreams ??
    createLanUpstreamService({ upstreams: { ...stored, add: upstreams.add }, isWanted: lanDiscover });
  // A schema that changed under its modules re-checks them, so a page shows a module that broke as failing. So does a
  // rename, since `gql.from('<name>')` names an upstream by its name.
  const recheckRenamed = async (event: { id: string; name: string; previousName: string }): Promise<void> => {
    const isRenamed = event.name !== event.previousName;
    if (isRenamed) {
      await modules.recheck(event.id);
    }
  };
  upstreamEvents.subscribe(async (event) => {
    if (event.change === UpstreamChange.Refreshed) {
      await modules.recheck(event.id);
    }
  });
  upstreamEvents.subscribe(recheckRenamed);
  graphEvents.subscribe(recheckRenamed);
  servedSchemas.subscribe(async ({ upstreamId }) => {
    await modules.recheck(upstreamId);
  });
  const services: Services = {
    upstreams,
    lanUpstreams,
    modules,
    pages: deps.pages ?? createPageService({ db }),
    catalog: deps.catalog ?? createComponentCatalog(),
    graphs,
    concepts,
    // Drafts come from the stored upstreams only: the built-in ones already serve the concepts.
    conceptProposals:
      deps.conceptProposals ?? createProposalService({ db, upstreams: stored, scopes, graphs, concepts }),
    wiring,
    unified: gateways,
    packages:
      deps.packages ??
      createPackageService({
        db,
        upstreams,
        fetcher:
          deps.packageFetcher ??
          createPackageFetcher({ githubToken: githubToken(), allowLocal: isProduction() === false }),
        graphEvents,
        changes,
      }),
  };

  const streams = createStreamProxy(upstreams, { ...subscriptionSettings(), ...subscriptions });

  const yoga = createYoga<object, Context>({
    schema: buildSchema(),
    graphqlEndpoint: GRAPHQL_ENDPOINT,
    logging: graphqlLogger,
    requestId: REQUEST_ID,
    graphiql: isProduction() === false,
    plugins: [useOperationLimits()],
    context: () => services,
  });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', trustProxy());
  const json = express.json({ limit: HTTP_DEFAULTS.bodyLimit });

  app.get('/healthz', async (_req, res) => {
    const health = await checkHealth(db, version());
    res.status(health.ok ? HttpStatus.Ok : HttpStatus.ServiceUnavailable).json(health);
  });
  app.use(GRAPHQL_ENDPOINT, json);
  app.all(GRAPHQL_ENDPOINT, (req, res) => yoga(req, res));
  // Open like /graphql: both are the operator's, on the network Symphony listens on.
  app.use(UNIFIED_ENDPOINT, json);
  app.all(UNIFIED_ENDPOINT, gateways.unified.handler);
  app.use(GRAPH_ENDPOINT_PATTERN, json);
  app.all(GRAPH_ENDPOINT_PATTERN, gateways.handler);
  const mcp = createMcpHandler(services, { key: mcpKey, version: version() });
  app.all(MCP_ENDPOINT, json, mcp);

  // The browser's door to an upstream. Every document is checked against the cached schema first. A subscription
  // that asks for `text/event-stream` streams; a query or a mutation is answered once, as JSON, whatever it accepts.
  app.post('/proxy/:upstreamId', json, async (req, res) => {
    const request = graphqlRequestOf(req.body);
    if (request === null) {
      res.status(HttpStatus.BadRequest).json({ errors: [{ message: 'Send JSON with a "query" string.' }] });
      return;
    }
    if (isSubscriptionRequest(request) && wantsStream(req)) {
      await streams.handle(req.params.upstreamId, request, res);
      return;
    }
    try {
      res.json(await services.upstreams.execute(req.params.upstreamId, request));
    } catch (error) {
      res.status(HttpStatus.NotFound).json({ errors: [{ message: errorMessage(error) }] });
    }
  });

  app.get('/modules/:moduleId/:file', async (req, res) => {
    const module = await services.modules.find(req.params.moduleId);
    const isCurrent = module !== null && req.params.file === `${module.version}.js` && module.compiled !== null;
    if (isCurrent === false) {
      res.status(HttpStatus.NotFound).type('text/plain').send('No compiled code for that module version.');
      return;
    }
    res
      .set('cache-control', IMMUTABLE_CACHE)
      .type('application/javascript')
      .send(module?.compiled ?? '');
  });

  const hasWebBuild = dist !== undefined && existsSync(dist);
  if (hasWebBuild) {
    app.get(WEB_ROUTES, createStaticHandler(dist));
  }
  return { app, services, gateways, streams, lanUpstreams, mcp };
}
