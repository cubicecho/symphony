// One composed API: a graph, or the unified API. Its sources are composed into a supergraph and served by one Hive
// Gateway runtime that is hot-swapped on every change. What the sources are is assembly.ts; which graphs there are,
// and what asks them to recompose, is graph-gateways.ts.
//
// Recomposes asked for within the debounce are coalesced, and compositions never overlap. A failed composition keeps
// the last good supergraph serving. The served schema is introspected in-process after each composition, so the API
// can be handed out as an upstream (graph-upstreams.ts) and validated against like any cached upstream schema.
import { setTimeout as delay } from 'node:timers/promises';
import { errorMessage } from '@cubicecho/server-kit/graphql';
import type { RequestHandler } from 'express';
import { getIntrospectionQuery, type IntrospectionQuery } from 'graphql';
import { GATEWAY_DEFAULTS, type GatewaySettings } from '../core/defaults.ts';
import { ErrorCode } from '../core/errors.ts';
import {
  type CachedSchema,
  type GraphQLRequest,
  type GraphQLResponseBody,
  type SubscribeOptions,
  type UnifiedError,
  type UnifiedProblem,
  UnifiedState,
  type UnifiedStatus,
  type UpstreamStream,
} from '../core/services.ts';
import { HttpStatus } from '../core/wire.ts';
import { withSameOriginRedirects } from '../upstreams/redirects.ts';
import { EVENT_STREAM } from '../upstreams/sse.ts';
import { describeIntrospection, errorBody, followResults } from '../upstreams/upstream-service.ts';
import type { Assembly } from './assembly.ts';
import { type CompositionIssue, composeSupergraph, type Supergraph, SupergraphCompositionError } from './compose.ts';
import type { FieldConflict } from './field-conflicts.ts';
import { createUnifiedGateway, type UnifiedGateway } from './gateway.ts';

/** The tag on this service's log lines. */
const LOG_TAG = '[gateway]';

/** What a served graph is built from. */
export interface ServedGraphDeps {
  /** What to call it, at the start of a sentence: `The unified API`. */
  label: string;
  /** The path it answers on, as mounted. It may be a pattern. */
  graphqlEndpoint: string;
  /** Reads everything a composition needs and builds its sources. Run once per composition. */
  assemble: () => Promise<Assembly>;
  /** How the gateway reaches upstreams. Default: the global fetch. */
  fetch?: typeof fetch;
  /** Told the new served schema whenever a composition changes its SDL, before that composition counts as done. */
  onServed?: (schema: CachedSchema) => Promise<void>;
}

/** One composed API, with what the app and boot need besides its status. */
export interface ServedGraph {
  status(): UnifiedStatus;
  /** Starts the first composition in the background; changes recompose from then on. */
  start(): void;
  /**
   * Asks for a recompose, coalesced with any asked for within the debounce. Nothing happens before `start`.
   *
   * @param reason - For the log.
   */
  requestRecompose(reason: string): void;
  /** Resolves once no composition is waiting or running. */
  whenIdle(): Promise<void>;
  /** The schema being served, as introspected from it; null until the first composition succeeds. */
  servedSchema(): CachedSchema | null;
  /**
   * Runs one request on the served supergraph in-process, through the gateway runtime, with no HTTP round trip.
   * It is not validated here: graph-upstreams.ts does that against `servedSchema`.
   *
   * @param request - The request.
   * @returns The response body; a body with `errors` while nothing is served.
   */
  execute(request: GraphQLRequest): Promise<GraphQLResponseBody>;
  /**
   * Opens one subscription on the served supergraph in-process, over SSE. The gateway follows each member upstream's
   * subscription over SSE too. It is not validated here: graph-upstreams.ts does that against `servedSchema`.
   *
   * A recomposition cuts open streams once the old gateway generation has drained (`swapDrainMs`): they end without
   * completing, so a client reconnects to the new one.
   *
   * @param request - The subscription.
   * @param options - The signal that closes it, and the largest event read.
   * @returns The open stream, or the gateway's refusal when it answered without streaming.
   */
  subscribe(request: GraphQLRequest, options: SubscribeOptions): Promise<UpstreamStream>;
  /** Serves it over HTTP: 503 until the first composition succeeds. Mount it behind express.json. */
  handler: RequestHandler;
  /** Stops recomposing and closes the gateway. */
  dispose(): Promise<void>;
}

/** A status before anything has composed. */
export const STARTING_STATUS: Readonly<UnifiedStatus> = Object.freeze({
  state: UnifiedState.Starting,
  composedAt: null,
  sources: [],
  problems: [],
  warnings: [],
  lastError: null,
});

/** Where in-process requests are addressed: the runtime routes on the path only, so the host is never reached. */
const IN_PROCESS_ORIGIN = 'http://unified.internal';
/** A named segment of an endpoint pattern, and what fills it in-process, where only the pattern is matched. */
const PATTERN_SEGMENT = /:\w+/;
const IN_PROCESS_SEGMENT = 'graph';

/** A GraphQL name, which a subgraph name must be to appear in the supergraph as it is. */
const GRAPHQL_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** What a character a GraphQL name can't hold becomes in a subgraph name. */
const NAME_FILLER = '_';
/** Prefixed to a subgraph name that would otherwise start with a digit. */
const NAME_PREFIX = 'u_';

/**
 * Names a subgraph after a Symphony source, deterministically: a GraphQL name stays as it is, anything else has its
 * other characters replaced, and a clash with a name already taken gets a numbered suffix.
 *
 * @param name - The upstream's (or the concept subgraph's) name.
 * @param taken - Subgraph names given so far; this adds to it.
 * @returns The subgraph name.
 */
function subgraphNameOf(name: string, taken: Set<string>): string {
  const filled = name.replace(/[^A-Za-z0-9_]/g, NAME_FILLER);
  const base = GRAPHQL_NAME.test(filled) ? filled : `${NAME_PREFIX}${filled}`;
  let candidate = base;
  for (let suffix = 2; taken.has(candidate); suffix += 1) {
    candidate = `${base}_${suffix}`;
  }
  taken.add(candidate);
  return candidate;
}

/**
 * Builds a served graph. Nothing is composed until `start`.
 *
 * @param deps - What it is called, where it answers, how its sources are read, and how it reaches upstreams.
 * @param [overrides] - Gateway settings to replace.
 * @returns The served graph.
 */
export function createServedGraph(deps: ServedGraphDeps, overrides: Partial<GatewaySettings> = {}): ServedGraph {
  const settings = { ...GATEWAY_DEFAULTS, ...overrides };
  // Each source's headers ride on its requests, so a redirect may not take them to another origin.
  const fetchFn = withSameOriginRedirects(deps.fetch ?? globalThis.fetch);
  const { label, graphqlEndpoint } = deps;

  let gateway: UnifiedGateway | null = null;
  let served: CachedSchema | null = null;
  let status: UnifiedStatus = STARTING_STATUS;
  /** Symphony's name for each subgraph of the served supergraph. */
  let sourceNames = new Map<string, string>();
  let timer: NodeJS.Timeout | null = null;
  let running: Promise<void> | null = null;
  let isRerunAsked = false;
  let isStarted = false;
  let isDisposed = false;
  let reasons: string[] = [];

  /**
   * Composes and swaps once, recording how it went.
   *
   * @param why - What asked for it, for the log.
   */
  const composeOnce = async (why: string): Promise<void> => {
    let problems: UnifiedProblem[] = [];
    let warnings: FieldConflict[] = [];
    let names = new Map<string, string>();
    try {
      const assembly = await deps.assemble();
      problems = assembly.problems;
      warnings = assembly.warnings;
      if (assembly.sources.length === 0) {
        throw new Error('There is nothing to compose: no source has a cached schema.');
      }
      const taken = new Set<string>();
      const sources = assembly.sources.map((source) => ({ ...source, name: subgraphNameOf(source.name, taken) }));
      names = new Map(sources.map((source, index) => [source.name, assembly.sources[index]?.name ?? source.name]));
      const supergraph: Supergraph = await composeSupergraph(sources, { fetch: fetchFn });
      if (gateway === null) {
        gateway = createUnifiedGateway({
          supergraph,
          fetch: fetchFn,
          graphqlEndpoint,
        });
        await gateway.runtime.getSchema();
      } else {
        await gateway.swap(supergraph);
      }
      sourceNames = names;
      status = {
        state: UnifiedState.Ready,
        composedAt: new Date(),
        sources: sources.map((source) => ({ name: sourceNames.get(source.name) ?? source.name, kind: source.kind })),
        problems,
        warnings,
        lastError: null,
      };
      console.log(LOG_TAG, `${label}: composed ${sources.length} source(s) (${why})`);
    } catch (error) {
      recordFailure(error, why, names, problems, warnings);
      return;
    }
    await introspectServed(why);
  };

  /**
   * Records a failed composition; the last good supergraph, if any, keeps serving.
   *
   * @param error - What the attempt threw.
   * @param why - What asked for it, for the log.
   * @param names - Symphony's name for each subgraph the attempt named.
   * @param problems - What the attempt left out.
   * @param warnings - The field conflicts the attempt found.
   */
  const recordFailure = (
    error: unknown,
    why: string,
    names: ReadonlyMap<string, string>,
    problems: UnifiedProblem[],
    warnings: FieldConflict[],
  ): void => {
    const issues: CompositionIssue[] =
      error instanceof SupergraphCompositionError
        ? error.issues.map((issue) =>
            issue.source === undefined ? issue : { ...issue, source: names.get(issue.source) ?? issue.source },
          )
        : [];
    const lastError: UnifiedError = { message: errorMessage(error), issues, at: new Date() };
    const state = gateway === null ? UnifiedState.Failed : UnifiedState.Ready;
    status = { ...status, state, problems, warnings, lastError };
    console.warn(
      LOG_TAG,
      `${label}: composition failed (${why}); ${gateway === null ? 'nothing is served' : 'the last good supergraph keeps serving'}: ${lastError.message}`,
    );
  };

  /** @returns The body answered while nothing is served. */
  const notServingBody = (): GraphQLResponseBody =>
    errorBody(
      `${label} is not serving yet: no composition has succeeded. Its status in the admin API says why.`,
      ErrorCode.UpstreamFailed,
    );

  /**
   * Sends one request to the served supergraph through the runtime's fetch handler.
   *
   * @param serving - The gateway serving now.
   * @param request - The request.
   * @param accept - What the answer may be: JSON, or an event stream for a subscription.
   * @param [signal] - Aborting it ends the request, and a stream with it.
   * @returns The runtime's response.
   */
  const sendInProcess = async (
    serving: UnifiedGateway,
    request: GraphQLRequest,
    accept: string,
    signal?: AbortSignal,
  ): Promise<Response> =>
    serving.runtime.fetch(`${IN_PROCESS_ORIGIN}${graphqlEndpoint.replace(PATTERN_SEGMENT, IN_PROCESS_SEGMENT)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept },
      body: JSON.stringify(request),
      ...(signal ? { signal } : {}),
    });

  /**
   * Runs one request on the served supergraph and reads its JSON answer.
   *
   * @param request - The request.
   * @returns The response body.
   */
  const executeInProcess = async (request: GraphQLRequest): Promise<GraphQLResponseBody> => {
    if (gateway === null) {
      return notServingBody();
    }
    const response = await sendInProcess(gateway, request, 'application/json');
    return (await response.json()) as GraphQLResponseBody;
  };

  /**
   * Opens one subscription on the served supergraph.
   *
   * @param request - The subscription.
   * @param options - The signal that closes it, and the largest event read.
   * @returns The open stream, or the gateway's refusal.
   */
  const subscribeInProcess = async (request: GraphQLRequest, options: SubscribeOptions): Promise<UpstreamStream> => {
    if (gateway === null) {
      return { isOpen: false, body: notServingBody() };
    }
    const response = await sendInProcess(gateway, request, EVENT_STREAM, options.signal);
    const isStream = response.ok && (response.headers.get('content-type') ?? '').startsWith(EVENT_STREAM);
    if (isStream === false || response.body === null) {
      return { isOpen: false, body: (await response.json()) as GraphQLResponseBody };
    }
    return { isOpen: true, events: followResults(label, response.body, options) };
  };

  /**
   * Introspects what is now served and, when its SDL changed, keeps it and tells the followers. A failure keeps
   * the schema introspected before.
   *
   * @param why - What asked for the composition, for the log.
   */
  const introspectServed = async (why: string): Promise<void> => {
    let next: CachedSchema;
    try {
      const query = getIntrospectionQuery({ descriptions: true, inputValueDeprecation: true });
      const body = await executeInProcess({ query });
      const hasErrors = (body.errors?.length ?? 0) > 0;
      if (hasErrors || body.data === undefined || body.data === null) {
        throw new Error(body.errors?.map((one) => one.message).join(' ') ?? 'no data');
      }
      next = { ...describeIntrospection(body.data as IntrospectionQuery), fetchedAt: new Date() };
    } catch (error) {
      console.warn(LOG_TAG, `${label}: could not introspect the served supergraph (${why}): ${errorMessage(error)}`);
      return;
    }
    if (served?.hash === next.hash) {
      return;
    }
    served = next;
    await deps.onServed?.(next);
  };

  /** Runs a composition now, or once the running one is done. */
  const fire = (): void => {
    timer = null;
    if (running !== null) {
      isRerunAsked = true;
      return;
    }
    const why = reasons.length === 0 ? 'start' : [...new Set(reasons)].join(', ');
    reasons = [];
    running = composeOnce(why).finally(() => {
      running = null;
      if (isRerunAsked && isDisposed === false) {
        isRerunAsked = false;
        fire();
      }
    });
  };

  const requestRecompose = (reason: string): void => {
    const isListening = isStarted && isDisposed === false;
    if (isListening === false) {
      return;
    }
    reasons.push(reason);
    if (timer !== null) {
      clearTimeout(timer);
    }
    timer = setTimeout(fire, settings.recomposeDebounceMs);
    timer.unref();
  };

  return {
    status: () => status,

    start: () => {
      if (isStarted) {
        return;
      }
      isStarted = true;
      fire();
    },

    requestRecompose,

    servedSchema: () => served,

    execute: executeInProcess,

    subscribe: subscribeInProcess,

    whenIdle: async () => {
      while (timer !== null || running !== null) {
        await (running ?? delay(settings.recomposeDebounceMs));
      }
    },

    handler: (request, response) => {
      if (gateway === null) {
        const message =
          status.state === UnifiedState.Failed
            ? `${label} is not available: ${status.lastError?.message ?? 'its composition failed.'} Its status in the admin API says more.`
            : `${label} is still starting: its first composition has not finished. Try again shortly.`;
        response.status(HttpStatus.ServiceUnavailable).json({ errors: [{ message }] });
        return;
      }
      return gateway.runtime(request, response);
    },

    dispose: async () => {
      isDisposed = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      await running;
      await gateway?.dispose();
    },
  };
}
