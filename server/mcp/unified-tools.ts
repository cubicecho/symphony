// The tools that shape the graphs and the unified API: the graphs, their concepts, the wiring that lines sources up,
// and how composing went.

import type { McpServer } from '@cubicecho/mcp-host';
import { notFound } from '@cubicecho/server-kit/graphql';
import { z } from 'zod';
import type { ConceptRecord, Services } from '../core/services.ts';
import { conceptWarnings } from '../gateway/field-conflicts.ts';
import { graphEndpoint, UNIFIED_ENDPOINT } from '../gateway/unified-names.ts';
import { CONCEPT_SOURCE_NAME } from '../gateway/wiring.ts';
import { didYouMean, jsonResult } from './answers.ts';
import { graphArg, graphFilter, scopeOf } from './graph-args.ts';
import { guard } from './tool-kit.ts';

/** How to get a smaller concept answer. */
const NARROW_CONCEPTS = 'Ask for one concept by name with `get_concept`.';
/** How to get a smaller wiring answer. */
const NARROW_WIRING = 'Pass `source` to read one source at a time.';

/** The `graph` argument that says whose wiring is meant. */
const wiringGraphArg = graphArg.optional().describe('The graph whose wiring it is. Left out for the unified API.');

/** The `concept` argument the concept tools take. */
const conceptArg = z.string().min(1).describe("The concept's name (from `list_concepts`), or its id.");

/** The `graph` argument that says which graph a concept's name is looked up in. */
const conceptGraphArg = graphArg.optional().describe('The graph it is in. Needed only for a name several graphs have.');

/** The `source` argument the wiring tools take. */
const sourceArg = z
  .string()
  .min(1)
  .describe(
    `An upstream's name (from \`list_upstreams\`), "${CONCEPT_SOURCE_NAME}" for the concept subgraph, or in the unified API a graph's name.`,
  );

/**
 * Finds a concept by id or name.
 *
 * @param services - The shared services.
 * @param idOrName - What the agent passed.
 * @param [graph] - The graph to look in; every graph when left out.
 * @returns The concept.
 * @throws NOT_FOUND, naming close concept names, when there is none.
 */
async function requireConcept(services: Services, idOrName: string, graph?: string): Promise<ConceptRecord> {
  const { graphId } = await graphFilter(services, graph);
  const concept = await services.concepts.find(idOrName, graphId);
  if (concept !== null) {
    return concept;
  }
  const names = (await services.concepts.list(graphId)).map((one) => one.name);
  throw notFound(`No concept "${idOrName}".${didYouMean(idOrName, names)} \`list_concepts\` names them.`);
}

/**
 * Shapes a concept for an answer.
 *
 * @param concept - The stored concept.
 * @returns Its id, graph, name, whether it is served, its problems and its definition.
 */
function conceptAnswer(concept: ConceptRecord) {
  return {
    id: concept.id,
    graphId: concept.graphId,
    name: concept.name,
    servable: concept.problems.length === 0,
    problems: concept.problems,
    definition: concept.definition,
  };
}

/**
 * Registers list_graphs, list_concepts, get_concept, save_concept, remove_concept, get_wiring, set_wiring_override,
 * clear_wiring_override and get_unified_status.
 *
 * @param server - The MCP server.
 * @param services - The shared services.
 */
export function registerUnifiedTools(server: McpServer, services: Services): void {
  server.registerTool(
    'list_graphs',
    {
      title: 'List graphs',
      description: `Lists the graphs: groups of upstreams, each composed with its own concepts into one API. A graph is also an upstream (builtIn) by its name, so a module written against it sees only that graph. The unified API at ${UNIFIED_ENDPOINT} is every graph plus the upstreams in none; where two graphs use the same name, the older keeps it and the newer's is prefixed with its graph's name.`,
      annotations: { readOnlyHint: true },
    },
    guard('list_graphs', async () => {
      const [graphs, upstreams] = await Promise.all([services.graphs.list(), services.upstreams.list()]);
      const rows = graphs.map((graph) => ({
        id: graph.id,
        name: graph.name,
        endpoint: graphEndpoint(graph.name),
        upstreams: upstreams.filter((one) => graph.upstreamIds.includes(one.id)).map((one) => one.name),
        state: services.unified.status(graph.id).state,
      }));
      return jsonResult(rows, 'There are more graphs than fit.');
    }),
  );

  server.registerTool(
    'list_concepts',
    {
      title: 'List concepts',
      description: `Lists the concepts: entities (a Team, say) read and written across several upstreams of a graph as one, served by that graph. Each row says whether it is served now and how many problems stop it; \`get_concept\` gives one in full.`,
      inputSchema: z.object({ graph: graphArg.optional().describe("Only this graph's. Left out for every graph's.") }),
      annotations: { readOnlyHint: true },
    },
    guard('list_concepts', async ({ graph }) => {
      const { graphId } = await graphFilter(services, graph);
      const [concepts, graphs] = await Promise.all([services.concepts.list(graphId), services.graphs.list()]);
      const rows = concepts.map((concept) => ({
        id: concept.id,
        graph: graphs.find((one) => one.id === concept.graphId)?.name ?? concept.graphId,
        name: concept.name,
        servable: concept.problems.length === 0,
        problemCount: concept.problems.length,
        members: concept.concept?.members.map((member) => member.upstream) ?? [],
      }));
      return jsonResult(rows, NARROW_CONCEPTS);
    }),
  );

  server.registerTool(
    'get_concept',
    {
      title: 'Get a concept',
      description:
        "Returns one concept: its definition as saved, the problems that stop it being served now, each placed in a member's document (`member`, `operation`, `line`, `column`) when it has a place, and its `warnings`: fields of its type that several sources provide (`sources`), with the member its `priority` picks and the source that serves it (`servedBy`, null when the gateway picks). An upstream's schema change can break a saved concept.",
      inputSchema: z.object({ concept: conceptArg, graph: conceptGraphArg }),
      annotations: { readOnlyHint: true },
    },
    guard('get_concept', async ({ concept, graph }) => {
      const found = await requireConcept(services, concept, graph);
      const warnings = await conceptWarnings(services.wiring, found);
      return jsonResult({ ...conceptAnswer(found), warnings }, 'The definition is long; read it in Symphony.');
    }),
  );

  server.registerTool(
    'save_concept',
    {
      title: 'Save a concept',
      description:
        "Stores a concept in a graph, replacing the one with the same name there, and recomposes the graph. Its members must be upstreams of the graph. The definition is checked against every member upstream's cached schema first: a refusal lists each problem with where it is, so fix those and save again.",
      inputSchema: z.object({
        definition: z
          .record(z.string(), z.unknown())
          .describe(
            'The concept as JSON: its name, fields and members, each member with its four documents (and optionally a `list` document, a query that may take $limit: Int and selects the id of each entity, which the `<name>List` query of the concept reads) and optionally `app` (its name in the API) and `createByDefault` (false to leave it out of creates that name no apps), plus an optional `priority` map of field name to the member that serves it.',
          ),
        graph: graphArg.optional().describe('The graph to save it in. May be left out while there is only one.'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    guard('save_concept', async ({ definition, graph }) => {
      const { id: graphId } = await services.graphs.resolve(graph);
      const saved = await services.concepts.save(graphId, definition);
      return jsonResult(
        { saved: conceptAnswer(saved), next: '`get_unified_status` with its graph shows when it is served.' },
        NARROW_CONCEPTS,
      );
    }),
  );

  server.registerTool(
    'remove_concept',
    {
      title: 'Remove a concept',
      description:
        'Deletes a concept and recomposes its graph without it. The upstreams and their data are not touched.',
      inputSchema: z.object({ concept: conceptArg, graph: conceptGraphArg }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    guard('remove_concept', async ({ concept, graph }) => {
      const { id, name } = await requireConcept(services, concept, graph);
      await services.concepts.remove(id);
      return jsonResult({ removed: name }, '');
    }),
  );

  server.registerTool(
    'get_wiring',
    {
      title: 'Get source wiring',
      description:
        'Returns the wiring a graph, or the unified API, composes each source with: type and field renames and merge keys, as generated (in a graph from its concepts and from names its upstreams share, in the unified API from names graphs share) and with any override applied, plus where each entry came from (`origins`).',
      inputSchema: z.object({
        source: sourceArg.optional().describe('One source. Left out for every source that has wiring.'),
        graph: wiringGraphArg,
      }),
      annotations: { readOnlyHint: true },
    },
    guard('get_wiring', async ({ source, graph }) => {
      const scope = await scopeOf(services, graph);
      if (source === undefined) {
        return jsonResult(await services.wiring.effective(scope), NARROW_WIRING);
      }
      const wiring = await services.wiring.find(scope, source);
      if (wiring === null) {
        throw notFound(`"${source}" has no wiring here: nothing generates any for it and it has no override.`);
      }
      return jsonResult(wiring, NARROW_WIRING);
    }),
  );

  server.registerTool(
    'set_wiring_override',
    {
      title: 'Set a wiring override',
      description:
        "Stores a source's wiring override, replacing any earlier one, and recomposes the graph or the unified API. `renames.types` and `renames.fields` (keyed `SourceType.field`) map to the new name, or to null to drop a generated rename; `mergeKeys` replace generated keys for the same type; `removeMergeKeys` drops generated keys by type.",
      inputSchema: z.object({
        source: sourceArg,
        override: z.record(z.string(), z.unknown()).describe('The override as JSON; `upstream` may be left out.'),
        graph: wiringGraphArg,
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    guard('set_wiring_override', async ({ source, override, graph }) =>
      jsonResult(await services.wiring.setOverride(await scopeOf(services, graph), source, override), NARROW_WIRING),
    ),
  );

  server.registerTool(
    'clear_wiring_override',
    {
      title: 'Clear a wiring override',
      description: "Deletes a source's wiring override, so it is composed with its generated wiring alone.",
      inputSchema: z.object({ source: sourceArg, graph: wiringGraphArg }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    guard('clear_wiring_override', async ({ source, graph }) => {
      const wasSet = await services.wiring.clearOverride(await scopeOf(services, graph), source);
      return jsonResult({ source, cleared: wasSet }, '');
    }),
  );

  server.registerTool(
    'get_unified_status',
    {
      title: 'Get unified API status',
      description: `Says whether a graph, or the unified API at ${UNIFIED_ENDPOINT} when no graph is given, is serving (\`starting\`, \`ready\` or \`failed\`), when it was last composed, its sources, the concept and wiring problems that left things out, the field-conflict \`warnings\` (a field several sources provide, and which serves it), and the last failed composition with its issues. A failed recompose keeps the last good one serving.`,
      inputSchema: z.object({
        graph: graphArg.optional().describe('The graph to ask about. Left out for the unified API.'),
      }),
      annotations: { readOnlyHint: true },
    },
    guard('get_unified_status', async ({ graph }) => {
      const found = graph === undefined ? null : await services.graphs.resolve(graph);
      const endpoint = found === null ? UNIFIED_ENDPOINT : graphEndpoint(found.name);
      return jsonResult({ endpoint, ...services.unified.status(found?.id ?? null) }, 'Fix the listed problems first.');
    }),
  );
}
