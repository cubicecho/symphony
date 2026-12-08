// The tools that set an instance up: an upstream and a graph, each saved by name so saving again changes nothing.

import type { McpServer } from '@cubicecho/mcp-host';
import { z } from 'zod';
import { type HeaderInput, type Services, type Upstream, UpstreamKind } from '../core/services.ts';
import { graphEndpoint } from '../gateway/unified-names.ts';
import { jsonResult } from './answers.ts';
import { guard } from './tool-kit.ts';

/** One header to send to an upstream. Its value goes in and is never answered back. */
const headerArg = z.object({
  name: z.string().min(1).describe('The header, such as `authorization`.'),
  value: z.string().optional().describe('Its value. For a secret one left blank, the stored value is kept.'),
  secret: z.boolean().optional().describe('Seal the value at rest and never show it. Use it for tokens.'),
});

/**
 * Describes a saved upstream without any header value.
 *
 * @param upstream - The upstream.
 * @returns What the agent is told.
 */
function upstreamRow(upstream: Upstream): Record<string, unknown> {
  return {
    id: upstream.id,
    name: upstream.name,
    kind: upstream.kind,
    url: upstream.url,
    ...(upstream.specUrl === null ? {} : { specUrl: upstream.specUrl }),
    headers: upstream.headers.map((header) => ({ name: header.name, secret: header.secret === true })),
    schemaCached: upstream.schema !== null,
    typeCount: upstream.schema?.typeCount ?? 0,
  };
}

/**
 * Picks the headers an upstream is saved with.
 *
 * @param services - The shared services.
 * @param name - The upstream's name.
 * @param headers - What the agent passed, if anything.
 * @returns Those headers; left out, the stored upstream's own, which keeps its sealed secrets.
 */
async function headersFor(
  services: Services,
  name: string,
  headers: HeaderInput[] | undefined,
): Promise<HeaderInput[]> {
  if (headers !== undefined) {
    return headers;
  }
  return (await services.upstreams.find(name.trim()))?.headers ?? [];
}

/**
 * Registers save_upstream and save_graph.
 *
 * @param server - The MCP server.
 * @param services - The shared services.
 */
export function registerSetupTools(server: McpServer, services: Services): void {
  server.registerTool(
    'save_upstream',
    {
      title: 'Save an upstream',
      description:
        'Adds the upstream with this name, or updates the one that has it. A new one is introspected; after changing a URL, call `refresh_schema`. Header values are never shown back: mark tokens `secret`. Headers left out keep the stored ones.',
      inputSchema: z.object({
        name: z.string().min(1).describe('Says which upstream. Letters, digits, spaces, dots, dashes, underscores.'),
        url: z.string().min(1).describe('The GraphQL endpoint, or a REST API base URL.'),
        kind: z.enum([UpstreamKind.GraphQL, UpstreamKind.OpenAPI]).optional().describe('Left out: graphql.'),
        spec_url: z.string().min(1).optional().describe('The OpenAPI document, for kind openapi.'),
        headers: z.array(headerArg).optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    guard('save_upstream', async ({ name, url, kind, spec_url, headers }) => {
      const saved = await services.upstreams.save({
        name,
        url,
        headers: await headersFor(services, name, headers),
        ...(kind === undefined ? {} : { kind }),
        ...(spec_url === undefined ? {} : { specUrl: spec_url }),
      });
      return jsonResult(upstreamRow(saved), '');
    }),
  );

  server.registerTool(
    'save_graph',
    {
      title: 'Save a graph',
      description:
        'Adds the graph with this name, or replaces the upstreams of the one that has it. A graph groups upstreams that share concepts.',
      inputSchema: z.object({
        name: z.string().min(1).describe('Says which graph: lowercase letters, digits and dashes.'),
        upstreams: z.array(z.string().min(1)).describe('The upstreams in it, by name or id.'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    guard('save_graph', async ({ name, upstreams }) => {
      const graph = await services.graphs.save({ name, upstreams });
      const all = await services.upstreams.list();
      const row = {
        id: graph.id,
        name: graph.name,
        endpoint: graphEndpoint(graph.name),
        upstreams: all.filter((one) => graph.upstreamIds.includes(one.id)).map((one) => one.name),
      };
      return jsonResult(row, '');
    }),
  );
}
