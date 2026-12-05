// The tools that read an upstream (what there is, its schema, and real data from it) and refresh its schema.

import type { McpServer } from '@cubicecho/mcp-host';
import { badInput } from '@cubicecho/server-kit/graphql';
import { z } from 'zod';
import { MCP_ANSWER_DEFAULTS } from '../core/defaults.ts';
import type { Services, Upstream } from '../core/services.ts';
import { isSubscriptionRequest } from '../upstreams/upstream-service.ts';
import { jsonResult, textResult } from './answers.ts';
import { printTypeWithNeighbours, searchSchema } from './schema-text.ts';
import { guard, requireSchema, requireUpstream } from './tool-kit.ts';

/** The `upstream` argument every upstream tool takes. */
const upstreamArg = z.string().min(1).describe("The upstream's name (from `list_upstreams`), or its id.");

/**
 * Refuses a subscription: a tool call can't hold a stream open.
 *
 * @param query - The document.
 * @param operationName - Which operation runs, when it holds several.
 * @throws BAD_USER_INPUT pointing at the snapshot pattern, for a subscription. A document that doesn't parse goes
 * on, so the upstream service reports where.
 */
function refuseSubscription(query: string, operationName: string | undefined): void {
  if (isSubscriptionRequest({ query, operationName: operationName ?? null })) {
    throw badInput(
      "run_query can't run a subscription: a tool call can't hold a stream open. Look in the schema (`search_schema`) for a query that returns what has happened so far, such as a list of events after a sequence number (Task Server's `run_events(runId, afterSeq)`), and run that instead. A module follows the subscription live with `useSubscription`.",
    );
  }
}

/**
 * Refuses refreshing a graph or the unified API, naming the upstreams to refresh instead.
 *
 * @param services - The shared services.
 * @param upstream - The built-in upstream asked for.
 * @throws BAD_USER_INPUT, always.
 */
async function refuseBuiltInRefresh(services: Services, upstream: Upstream): Promise<never> {
  const stored = (await services.upstreams.list()).filter((one) => one.builtIn !== true);
  const graph = await services.graphs.find(upstream.id);
  const members = graph === null ? stored : stored.filter((one) => graph.upstreamIds.includes(one.id));
  const names = members.map((one) => one.name).join(', ');
  const what = graph === null ? 'the unified API' : 'a graph';
  const refreshThese =
    members.length === 0 ? 'It has no upstreams yet.' : `Refresh the upstreams in it instead: ${names}.`;
  throw badInput(
    `"${upstream.name}" is ${what}: its schema is composed from its upstreams' schemas and follows them on its own. ${refreshThese}`,
  );
}

/**
 * Registers list_upstreams, get_schema, search_schema, run_query and refresh_schema.
 *
 * @param server - The MCP server.
 * @param services - The shared services.
 */
export function registerUpstreamTools(server: McpServer, services: Services): void {
  server.registerTool(
    'list_upstreams',
    {
      title: 'List upstreams',
      description:
        'Lists the APIs (upstreams) Symphony wraps: name, kind (`graphql`, or `openapi` for a REST API Symphony serves as GraphQL from its OpenAPI document), url, whether its schema is cached, its type count and when it was fetched. Every module is written against one of them; start here. The built-in ones (builtIn: true) are composed: each graph (`list_graphs`) is a few upstreams that share concepts, and `unified` is everything. Prefer the smallest one that has what the module needs.',
      annotations: { readOnlyHint: true },
    },
    guard('list_upstreams', async () => {
      const upstreams = await services.upstreams.list();
      const rows = upstreams.map((upstream) => ({
        name: upstream.name,
        id: upstream.id,
        kind: upstream.kind,
        url: upstream.url,
        ...(upstream.specUrl === null ? {} : { specUrl: upstream.specUrl }),
        schemaCached: upstream.schema !== null,
        typeCount: upstream.schema?.typeCount ?? 0,
        fetchedAt: upstream.schema?.fetchedAt.toISOString() ?? null,
        builtIn: upstream.builtIn === true,
      }));
      return jsonResult(rows, 'There are more upstreams than fit; ask for one by name with `get_schema`.');
    }),
  );

  server.registerTool(
    'get_schema',
    {
      title: 'Get an upstream schema',
      description:
        "Returns an upstream's cached GraphQL schema as SDL. Without `type`, the whole schema (large APIs get cut: then ask per type or use `search_schema`). With `type`, that type and the types its fields and arguments reference directly; `Query` and `Mutation` give the entry points.",
      inputSchema: z.object({
        upstream: upstreamArg,
        type: z
          .string()
          .min(1)
          .optional()
          .describe('One type name, such as `Query`, `Mutation` or `Order`. Left out for the whole schema.'),
      }),
      annotations: { readOnlyHint: true },
    },
    guard('get_schema', async ({ upstream, type }) => {
      const { schema } = await requireSchema(services, upstream);
      if (type === undefined) {
        return textResult(schema.sdl, 'Pass `type` (start with `Query`) or use `search_schema` to read one part.');
      }
      return textResult(
        printTypeWithNeighbours(schema.schema, type),
        'The type references many others; ask for them one at a time.',
      );
    }),
  );

  server.registerTool(
    'search_schema',
    {
      title: 'Search an upstream schema',
      description: `Finds types, fields, arguments and enum values whose name or description contains a text (any case), one line each, like \`Query.orders(first: Int, status: OrderStatus): [Order!]!  — Newest first.\`. At most ${MCP_ANSWER_DEFAULTS.maxSearchResults} lines; \`get_schema\` with a \`type\` gives the full definition.`,
      inputSchema: z.object({
        upstream: upstreamArg,
        text: z.string().min(1).describe('A word or part of one: `order`, `status`, `createdAt`.'),
      }),
      annotations: { readOnlyHint: true },
    },
    guard('search_schema', async ({ upstream, text }) => {
      const { schema } = await requireSchema(services, upstream);
      const { lines, omitted } = searchSchema(schema.schema, text, MCP_ANSWER_DEFAULTS.maxSearchResults);
      if (lines.length === 0) {
        return textResult(
          `Nothing in the schema mentions "${text}". Try a shorter word, or \`get_schema\` with type \`Query\`.`,
          '',
        );
      }
      const more =
        omitted === 0 ? [] : ['', `${omitted} more matches left out: search for a longer, more specific text.`];
      return textResult([...lines, ...more].join('\n'), 'Search for a more specific text.');
    }),
  );

  server.registerTool(
    'run_query',
    {
      title: 'Run a GraphQL operation',
      description:
        "Runs one GraphQL document against an upstream through Symphony (with its stored credentials) and returns the JSON response, `errors` included. Use it to try a query and see real data before writing a module. It refuses subscriptions: run a query that returns the same events so far instead. A mutation changes the upstream's real data: run one only when the person asked for it.",
      inputSchema: z.object({
        upstream: upstreamArg,
        query: z.string().min(1).describe('The GraphQL document.'),
        variables: z
          .record(z.string(), z.unknown())
          .optional()
          .describe("The operation's variables, as a JSON object."),
        operation_name: z.string().optional().describe('Which operation to run, when the document holds several.'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
    guard('run_query', async ({ upstream, query, variables, operation_name }) => {
      refuseSubscription(query, operation_name);
      const { id } = await requireUpstream(services, upstream);
      const body = await services.upstreams.execute(id, {
        query,
        variables: variables ?? null,
        operationName: operation_name ?? null,
      });
      return jsonResult(body, 'Select fewer fields, or pass a smaller page size (`first`, `limit`) in the query.');
    }),
  );

  server.registerTool(
    'refresh_schema',
    {
      title: 'Refresh an upstream schema',
      description:
        "Introspects an upstream again and caches the schema it answers, so `get_schema`, `search_schema`, `check_module` and the graphs that hold it see its current types. Use it when the API has changed since `fetchedAt` (`list_upstreams`), or when it has no cached schema yet. Returns its type count, when it was fetched, and whether the schema changed. A graph or `unified` can't be refreshed: refresh the upstreams in it, and it follows.",
      inputSchema: z.object({ upstream: upstreamArg }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    guard('refresh_schema', async ({ upstream }) => {
      const found = await requireUpstream(services, upstream);
      if (found.builtIn === true) {
        return refuseBuiltInRefresh(services, found);
      }
      const before = found.schema?.hash ?? null;
      const refreshed = await services.upstreams.refresh(found.id);
      const after = refreshed.schema?.hash ?? null;
      return jsonResult(
        {
          name: refreshed.name,
          typeCount: refreshed.schema?.typeCount ?? 0,
          fetchedAt: refreshed.schema?.fetchedAt.toISOString() ?? null,
          changed: before !== after,
        },
        '',
      );
    }),
  );
}
