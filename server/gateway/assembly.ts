// What a graph, or the unified API, is composed from: its sources with their wiring, and what had to be left out.

import { errorMessage } from '@cubicecho/server-kit/graphql';
import type { Concept } from '../concepts/concept.ts';
import { ConceptValidationError, createConceptSubgraph } from '../concepts/subgraph.ts';
import { UPSTREAM_DEFAULTS } from '../core/defaults.ts';
import {
  type CachedSchema,
  type ConceptService,
  type GraphQLRequest,
  type GraphQLResponseBody,
  type GraphScope,
  type UnifiedProblem,
  UnifiedProblemKind,
  type Upstream,
  UpstreamKind,
  type UpstreamService,
  type WiringService,
} from '../core/services.ts';
import { createSecretResolver } from '../upstreams/secrets.ts';
import { schemasByName } from './concept-service.ts';
import { type FieldConflict, hiddenFieldsOf, isWarned } from './field-conflicts.ts';
import type { Scopes } from './scopes.ts';
import type { Source } from './sources.ts';
import { CONCEPT_SOURCE_NAME, type EffectiveWiring } from './wiring.ts';

/** What assembling reads. */
export interface AssemblyDeps {
  /** The stored upstreams, which the concept subgraph's requests go to. */
  upstreams: UpstreamService;
  scopes: Pick<Scopes, 'upstreamsOf'>;
  concepts: ConceptService;
  wiring: WiringService;
  /** Runs one request on a served graph. */
  executeGraph: (graphId: string, request: GraphQLRequest) => Promise<GraphQLResponseBody>;
  /** Where header `${env:…}` references are read. Default: `process.env`. */
  env?: Readonly<Record<string, string | undefined>>;
}

/** Why a graph is missing from the unified API. */
const NOT_COMPOSED =
  "The graph has not composed yet, so the unified API is without it. The graph's own status says why.";

/** What one attempt built: the sources to compose, and what was left out on the way. */
export interface Assembly {
  sources: Source[];
  problems: UnifiedProblem[];
  warnings: FieldConflict[];
}

/**
 * Turns a concept problem into a unified one.
 *
 * @param problem - From validateConcepts or ConceptValidationError.
 * @returns The same, as the status lists it.
 */
function conceptProblem(problem: ConceptValidationError['problems'][number]): UnifiedProblem {
  return {
    kind: UnifiedProblemKind.Concept,
    source: problem.member,
    concept: problem.concept,
    operation: problem.operation,
    message: problem.message,
    line: problem.line,
    column: problem.column,
  };
}

/**
 * Makes a problem about one source as a whole.
 *
 * @param kind - Wiring or source.
 * @param source - The source's name.
 * @param message - What is wrong.
 * @param [concept] - The concept it came from, when one.
 * @returns The problem.
 */
function sourceProblem(kind: UnifiedProblemKind, source: string, message: string, concept: string | null = null) {
  return { kind, source, concept, operation: null, message, line: null, column: null };
}

/**
 * Reads everything a composition needs and builds its sources.
 *
 * @param deps - What it reads.
 * @param scope - The graph, or the unified API.
 * @returns The sources, by Symphony name, and what was left out.
 */
export async function assemble(deps: AssemblyDeps, scope: GraphScope): Promise<Assembly> {
  const [upstreams, records, wiringState] = await Promise.all([
    deps.scopes.upstreamsOf(scope),
    scope === null ? [] : deps.concepts.list(scope),
    deps.wiring.effective(scope),
  ]);
  const wiringOf = (name: string) => wiringState.wiring.find((one) => one.upstream === name);
  const problems: UnifiedProblem[] = [
    ...records.flatMap((record) => record.problems.map(conceptProblem)),
    ...wiringState.problems.map((problem) =>
      sourceProblem(UnifiedProblemKind.Wiring, problem.upstream, problem.message, problem.concept),
    ),
  ];
  const sources: Source[] = [];
  for (const upstream of upstreams) {
    const isGraph = upstream.builtIn === true;
    if (upstream.schema === null) {
      if (isGraph) {
        problems.push(sourceProblem(UnifiedProblemKind.Source, upstream.name, NOT_COMPOSED));
      }
      continue;
    }
    try {
      const wiring = wiringOf(upstream.name);
      sources.push(
        isGraph
          ? graphSource(deps, upstream, upstream.schema, wiring)
          : upstreamSource(deps, upstream, upstream.schema, wiring),
      );
    } catch (error) {
      problems.push(sourceProblem(UnifiedProblemKind.Source, upstream.name, errorMessage(error)));
    }
  }
  const servable = records.flatMap((record) =>
    record.concept !== null && record.problems.length === 0 ? [record.concept] : [],
  );
  if (servable.length > 0) {
    try {
      sources.push(conceptSource(deps, servable, upstreams, wiringOf(CONCEPT_SOURCE_NAME)));
    } catch (error) {
      if (error instanceof ConceptValidationError === false) {
        throw error;
      }
      problems.push(...error.problems.map(conceptProblem));
    }
  }
  // A field is hidden only for a server that made it into the composition, so a source left out above never takes
  // a field away from the others.
  const included = new Set(sources.map((source) => source.name));
  const settled = wiringState.conflicts.filter(
    (conflict) => conflict.servedBy !== null && included.has(conflict.servedBy),
  );
  return {
    sources: sources.map((source) => ({ ...source, hiddenFields: hiddenFieldsOf(settled, source.name) })),
    problems,
    warnings: wiringState.conflicts.filter(isWarned),
  };
}

/**
 * Takes the renames and merge keys a source is composed with from its wiring.
 *
 * @param wiring - Its effective wiring, when it has any.
 * @returns The fields to spread into the source.
 */
function wiringFields(wiring: EffectiveWiring | undefined): Pick<Source, 'renames' | 'mergeKeys'> {
  return wiring === undefined ? {} : { renames: wiring.renames, mergeKeys: wiring.mergeKeys };
}

/**
 * Describes one upstream as a gateway source, its secrets resolved here so they never leave the server.
 *
 * @param deps - Where secrets are read.
 * @param upstream - The upstream.
 * @param schema - Its cached schema.
 * @param wiring - Its effective wiring, when it has any.
 * @returns The source.
 * @throws UPSTREAM_FAILED naming a header secret that can't be resolved.
 */
function upstreamSource(
  deps: AssemblyDeps,
  upstream: Upstream,
  schema: CachedSchema,
  wiring: EffectiveWiring | undefined,
): Source {
  const secrets = createSecretResolver(deps.env ?? process.env, UPSTREAM_DEFAULTS.secretEnvPrefix);
  const headers = Object.fromEntries(upstream.headers.map((header) => [header.name, secrets.resolve(header.value)]));
  // An OpenAPI upstream is loaded from its document again: the cached schema has lost the directives that say which
  // REST call each field makes.
  if (upstream.kind === UpstreamKind.OpenAPI) {
    return {
      kind: 'openapi',
      name: upstream.name,
      endpoint: upstream.url,
      specUrl: upstream.specUrl ?? '',
      headers,
      ...wiringFields(wiring),
    };
  }
  return {
    kind: 'graphql',
    name: upstream.name,
    endpoint: upstream.url,
    sdl: schema.sdl,
    headers,
    ...wiringFields(wiring),
  };
}

/**
 * Describes a graph as a source of the unified API.
 *
 * @param deps - What runs its requests.
 * @param graph - The graph, as an upstream.
 * @param schema - The schema it serves.
 * @param wiring - Its effective wiring in the unified API, when it has any.
 * @returns The source.
 */
function graphSource(
  deps: AssemblyDeps,
  graph: Upstream,
  schema: CachedSchema,
  wiring: EffectiveWiring | undefined,
): Source {
  return {
    kind: 'graph',
    name: graph.name,
    schema: schema.schema,
    execute: (request) => deps.executeGraph(graph.id, request),
    ...wiringFields(wiring),
  };
}

/**
 * Builds the concept subgraph's source over the servable concepts.
 *
 * @param deps - Where its requests go.
 * @param concepts - Concepts with no problems.
 * @param upstreams - The graph's upstreams; requests go to them by id.
 * @param wiring - The concept subgraph's effective wiring, when it has any.
 * @returns The source.
 * @throws ConceptValidationError when the concepts can't be served together.
 */
function conceptSource(
  deps: AssemblyDeps,
  concepts: Concept[],
  upstreams: readonly Upstream[],
  wiring: EffectiveWiring | undefined,
): Source {
  const schemas = schemasByName(upstreams);
  const idsByName = new Map(upstreams.map((upstream) => [upstream.name, upstream.id]));
  const schema = createConceptSubgraph(concepts, schemas, (name, request) =>
    deps.upstreams.execute(idsByName.get(name) ?? name, request),
  );
  return { kind: 'schema', name: CONCEPT_SOURCE_NAME, schema, ...wiringFields(wiring) };
}
