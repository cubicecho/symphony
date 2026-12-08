// One MCP server over the shared services: every tool and resource an agent gets.
import { createMcpServer, type McpServerFactory } from '@cubicecho/mcp-host';
import type { Services } from '../core/services.ts';
import { registerComponentTools } from './component-tools.ts';
import { registerModuleTools } from './module-tools.ts';
import { registerPackageTools } from './package-tools.ts';
import { registerPageTools } from './page-tools.ts';
import { registerProposalTools } from './proposal-tools.ts';
import { registerResources } from './resources.ts';
import { registerSetupTools } from './setup-tools.ts';
import { registerUnifiedTools } from './unified-tools.ts';
import { registerUpstreamTools } from './upstream-tools.ts';

/** The name this server gives itself to MCP clients. */
const SERVER_NAME = 'symphony';

/** What a client is told on connecting, so an agent knows where to start. */
const INSTRUCTIONS = [
  'Symphony wraps GraphQL APIs (upstreams) and shows React modules written against them on pages.',
  'To write a module: `get_module_contract`, then `list_upstreams` and `get_schema` / `search_schema`, `run_query` to see real data',
  "(`refresh_schema` when an upstream's API has changed or its schema is missing),",
  '`list_components` and `get_component_docs` for the UI, then `submit_module` and resubmit with the returned id until ok is true.',
  "Graphs group the upstreams that share concepts, and each is an upstream of its own by name: write a module against the smallest graph that has its data (`list_graphs`). Concepts merge one entity across a graph's upstreams: `list_concepts`, `save_concept`, `get_wiring`, `get_unified_status`.",
  'To propose one: `propose_concepts`, refine a draft, then `submit_concept` and resubmit with the returned id until ok is true; a person accepts it.',
  'To set an instance up: `save_upstream`, `save_graph`, `save_page`, then `place_module` (`move_item`, `remove_item` to rearrange). Each save is by name or slug, so repeating it changes nothing.',
  'Packages install modules, concepts and pages from a git repository against these upstreams: `plan_package`, then `install_package`; `export_package` makes one from what is here.',
].join(' ');

/**
 * Describes Symphony's MCP server once: the factory each request's instance is built from. Call it once per door.
 *
 * @param services - The shared services.
 * @param version - Symphony's version, as clients see it.
 * @returns The factory; every instance it builds has the same tools and resources.
 */
export function createSymphonyMcpServer(services: Services, version: string): McpServerFactory {
  return createMcpServer({
    name: SERVER_NAME,
    version,
    instructions: INSTRUCTIONS,
    register: (server) => {
      registerUpstreamTools(server, services);
      registerComponentTools(server, services);
      registerModuleTools(server, services);
      registerUnifiedTools(server, services);
      registerProposalTools(server, services);
      registerPackageTools(server, services);
      registerSetupTools(server, services);
      registerPageTools(server, services);
      registerResources(server, services);
    },
  });
}
