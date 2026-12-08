// The ai-workspace example package planned against agent-router, llm-router and mcp-router as their committed
// schemas describe them (tests/fixtures/ai-router). The slots bind and their requirements hold, the Workspace concept
// validates, the module compiles against the API the concept generates and against agent-router's, llm-router's and
// mcp-router's own APIs (its pickers and keys), and the routers and the concept compose as one graph, so the package installs and serves a
// Workspace across the three.
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { buildSchema, type GraphQLSchema, isObjectType } from 'graphql';
import { createSchema, createYoga } from 'graphql-yoga';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conceptSchema } from '../../server/concepts/concept.ts';
import { generateConceptSdl } from '../../server/concepts/generate.ts';
import type { PackageService } from '../../server/core/services.ts';
import type { OpenedDatabase } from '../../server/db/client.ts';
import { composeSupergraph } from '../../server/gateway/compose.ts';
import type { GraphGateways } from '../../server/gateway/graph-gateways.ts';
import { graphClashWiring } from '../../server/gateway/name-clashes.ts';
import type { Source } from '../../server/gateway/sources.ts';
import {
  applyWiringOverrides,
  CONCEPT_SOURCE_NAME,
  deriveWiring,
  sourceWiringFields,
} from '../../server/gateway/wiring.ts';
import { createApp } from '../../server/http/app.ts';
import { loadAllowedImports } from '../../server/modules/allowlist.ts';
import { compileModule } from '../../server/modules/compile.ts';
import { createPackageFetcher } from '../../server/packages/fetch.ts';
import { createPackageService } from '../../server/packages/package-service.ts';
import { PackageAction, PackageBindingSource, type PackagePlan } from '../../server/packages/plan.ts';
import { createUpstreamService } from '../../server/upstreams/upstream-service.ts';
import { openTestDatabase } from '../db.ts';

/** The example, installed from its directory as a developer would. */
const SOURCE = `file:${fileURLToPath(new URL('../../examples/ai-workspace', import.meta.url))}`;

/** Each router: the name the example suggests, its slot, and its committed schema's file. */
const ROUTERS = [
  { name: 'agent-router', slot: 'agents', file: 'agent-router.graphql' },
  { name: 'llm-router', slot: 'llm', file: 'llm-router.graphql' },
  { name: 'mcp-router', slot: 'mcp', file: 'mcp-router.graphql' },
] as const;

/**
 * Reads one router's committed schema.
 *
 * @param file - Its file under tests/fixtures/ai-router.
 * @returns The SDL.
 */
function routerSdl(file: string): Promise<string> {
  return readFile(new URL(`../fixtures/ai-router/${file}`, import.meta.url), 'utf-8');
}

/** One router's workspaces, by id. */
type WorkspaceRows = Map<string, Record<string, unknown>>;

/** drizzle-graphql's filter on one column, as much of it as the example's documents send. */
interface WorkspaceFilters {
  id?: { eq?: string };
}

/**
 * Resolves the root fields the example's documents use, over one router's workspaces in memory. Like drizzle-graphql,
 * `where: { id: { eq } }` finds one, and the scalars (`UUID`, `DateTime`) pass through as they are.
 *
 * @param rows - The router's workspaces; the mutations change it.
 * @returns Query and Mutation resolvers.
 */
function workspaceResolvers(rows: WorkspaceRows) {
  const find = (where: WorkspaceFilters | undefined) => rows.get(where?.id?.eq ?? '') ?? null;
  return {
    Query: {
      workspace: (_parent: unknown, args: { where?: WorkspaceFilters }) => find(args.where),
      workspaces: (_parent: unknown, args: { limit?: number | null; offset?: number | null }) => {
        const start = args.offset ?? 0;
        const ordered = [...rows.values()].sort((left, right) => String(left.id).localeCompare(String(right.id)));
        return ordered.slice(start, args.limit === undefined || args.limit === null ? undefined : start + args.limit);
      },
    },
    Mutation: {
      createWorkspace: (_parent: unknown, args: { values: Record<string, unknown> }) => {
        const { id } = args.values;
        if (typeof id !== 'string') {
          throw new Error('The example always creates a workspace under its shared UUID.');
        }
        const row = { enabled: true, ...args.values };
        rows.set(id, row);
        return row;
      },
      updateWorkspace: (_parent: unknown, args: { where: WorkspaceFilters; set: Record<string, unknown> }) => {
        const row = find(args.where);
        if (row !== null) {
          Object.assign(row, args.set);
        }
        return row;
      },
      deleteWorkspace: (_parent: unknown, args: { where: WorkspaceFilters }) => {
        const row = find(args.where);
        rows.delete(String(row?.id));
        return row;
      },
    },
  };
}

/**
 * Serves each router's schema at `http://<name>.test/graphql`, over its workspaces in memory, so adding it caches
 * its schema and the graph can read and write through it.
 *
 * @param sdls - Each router's SDL, by name.
 * @param rowsOf - Each router's workspaces, by name; a router left out starts empty.
 * @returns A fetch that routes by host name.
 */
function routerFetch(sdls: ReadonlyMap<string, string>, rowsOf = new Map<string, WorkspaceRows>()): typeof fetch {
  const servers = new Map(
    [...sdls].map(([name, sdl]) => {
      const resolvers = workspaceResolvers(rowsOf.get(name) ?? new Map());
      return [`${name}.test`, createYoga({ schema: createSchema({ typeDefs: sdl, resolvers }), logging: false })];
    }),
  );
  return async (input, init) => {
    const request = new Request(input, init);
    const server = servers.get(new URL(request.url).hostname);
    if (server === undefined) {
      throw new Error(`No fixture router at ${request.url}.`);
    }
    return server.fetch(request);
  };
}

let opened: OpenedDatabase;
let packages: PackageService;
let sdls: Map<string, string>;
let plan: PackagePlan;

beforeAll(async () => {
  sdls = new Map(
    await Promise.all(ROUTERS.map(async (router) => [router.name, await routerSdl(router.file)] as const)),
  );
  opened = await openTestDatabase();
  const upstreams = createUpstreamService({ db: opened.db, fetch: routerFetch(sdls) });
  for (const router of ROUTERS) {
    await upstreams.add({ name: router.name, url: `http://${router.name}.test/graphql`, headers: [] });
  }
  // The components Symphony really has, read from web/src/components, as a running server reads them.
  packages = createPackageService({
    db: opened.db,
    upstreams,
    fetcher: createPackageFetcher({ allowLocal: true }),
  });
  plan = await packages.plan({ source: SOURCE });
});
afterAll(async () => {
  await opened.close();
});

describe('planning the ai-workspace example', () => {
  it('binds each slot to the router it suggests, which has every coordinate it requires', () => {
    const slots = plan.slots.map((slot) => [slot.key, slot.upstream?.name, slot.bindingSource, slot.problems]);
    expect(slots).toEqual(ROUTERS.map((router) => [router.slot, router.name, PackageBindingSource.Suggested, []]));
  });

  it('makes the graph, the concept, the modules and the page', () => {
    const made = [...plan.graphs, ...plan.concepts, ...plan.modules, ...plan.pages].map((one) => [
      one.name,
      one.action,
    ]);
    expect(made).toEqual([
      ['ai-workspace-ai', PackageAction.Create],
      ['Workspace', PackageAction.Create],
      ['Workspaces', PackageAction.Create],
      ['Models', PackageAction.Create],
      ['Tools', PackageAction.Create],
      ['Agents', PackageAction.Create],
      ['AI workspaces', PackageAction.Create],
    ]);
  });

  it('shows the four modules as tabs, Workspaces first', () => {
    const [page] = plan.pages;
    expect(page?.layout).toBe('tabs');
  });

  it('compiles the setup modules against their own router', () => {
    const setup = plan.modules
      .slice(1)
      .map((one) => [one.name, one.upstreams.map((upstream) => upstream.alias), one.compile.errors]);
    expect(setup).toEqual([
      ['Models', ['llm'], []],
      ['Tools', ['mcp'], []],
      ['Agents', ['agents'], []],
    ]);
  });

  it('compiles the module against the graph, its default, and the llm, mcp and agents slots', () => {
    const [module] = plan.modules;
    expect(module?.compile.errors).toEqual([]);
    expect(module?.upstreams.map((upstream) => upstream.alias)).toEqual(['ai', 'llm', 'mcp', 'agents']);
  });

  it("compiles the module's documents against the API the concept generates and each picker's router", async () => {
    const [concept, module] = [plan.concepts[0], plan.modules[0]];
    // Generating reads the documents without validating them, so it names what the concept would serve.
    const conceptApi = buildSchema(generateConceptSdl([conceptSchema.parse(concept?.definition)], routerSchemas()));
    expect(Object.keys(conceptApi.getQueryType()?.getFields() ?? {})).toContain('workspaceList');
    const result = await compileModule({
      source: module?.source ?? '',
      fileName: 'workspaces',
      upstreams: [
        { alias: 'ai', schema: conceptApi },
        { alias: 'llm', schema: buildSchema(sdls.get('llm-router') ?? '') },
        { alias: 'mcp', schema: buildSchema(sdls.get('mcp-router') ?? '') },
        { alias: 'agents', schema: buildSchema(sdls.get('agent-router') ?? '') },
      ],
      allowedImports: await loadAllowedImports(),
    });
    expect(result.errors).toEqual([]);
  });

  it('validates the concept: every document declares $id as the routers type it, UUID!', () => {
    const [concept] = plan.concepts;
    expect(concept?.problems).toEqual([]);
    expect(plan.problems).toEqual([]);
  });

  it('installs', async () => {
    const installed = await packages.install({ source: SOURCE });
    expect(installed.package.name).toBe('ai-workspace');
  });
});

/**
 * Reads the three routers' schemas.
 *
 * @returns Each router's schema, by name.
 */
function routerSchemas(): Map<string, GraphQLSchema> {
  return new Map(ROUTERS.map((router) => [router.name, buildSchema(sdls.get(router.name) ?? '')]));
}

// The routers look a workspace up through a filter, `workspace(where: { id: { eq: $id } })`; the gateway merges
// through it with the merge key's keyArg the path to the id.
describe("the Workspace concept's wiring", () => {
  it('merges every member through its filter lookup, keyed on where.id.eq', () => {
    const definition = conceptSchema.parse(plan.concepts[0]?.definition);
    const { problems } = deriveWiring([definition], routerSchemas());
    expect(problems).toEqual([]);
  });
});

// The concept's root fields put the noun first (workspaceCreate, workspaceList), which drizzle-graphql never
// generates, so they clash with none of the routers' createWorkspace, updateWorkspace, deleteWorkspace and
// workspaces.
describe("the concept's generated API beside the routers", () => {
  it('shares no list or mutation name with any of them', () => {
    const schemas = routerSchemas();
    const conceptApi = buildSchema(generateConceptSdl([conceptSchema.parse(plan.concepts[0]?.definition)], schemas));
    const conceptQuery = conceptApi.getQueryType()?.getFields() ?? {};
    const conceptFields = [
      // workspace(id:) is left out: wiring renames each member's lookup of that name out of its way.
      ...Object.keys(conceptQuery).filter((name) => name !== 'workspace'),
      ...Object.keys(conceptApi.getMutationType()?.getFields() ?? {}),
    ];
    for (const schema of schemas.values()) {
      const routerFields = new Set([
        ...Object.keys(schema.getQueryType()?.getFields() ?? {}),
        ...Object.keys(schema.getMutationType()?.getFields() ?? {}),
      ]);
      expect(conceptFields.filter((name) => routerFields.has(name))).toEqual([]);
    }
  });
});

// The three routers share generated names that mean different things (Provider, deleteProvider, saveWorkspace), and
// the same generic workspace fields (createWorkspace). A graph prefixes a clash with its router's name, as the
// unified API does between graphs (name-clashes.ts), and leaves the Workspace the concept merges, and its lookups,
// alone.
describe('the three routers in one graph', () => {
  let routerSources: Source[];
  let conceptSource: Source;

  beforeAll(() => {
    const concept = conceptSchema.parse(plan.concepts[0]?.definition);
    const schemas = routerSchemas();
    const derived = deriveWiring([concept], schemas);
    expect(derived.problems).toEqual([]);
    const conceptShape = buildSchema(generateConceptSdl([concept], schemas));
    const upstreams = [...schemas].map(([name, schema], index) => ({ name, schema, createdAt: new Date(index) }));
    const wiring = applyWiringOverrides(graphClashWiring(upstreams, conceptShape, derived.wiring), []);
    const wiringOf = (name: string) => {
      const found = wiring.find((one) => one.upstream === name);
      if (found === undefined) {
        throw new Error(`No wiring for ${name}.`);
      }
      return sourceWiringFields(found);
    };
    routerSources = ROUTERS.map((router) => ({
      name: router.name,
      kind: 'graphql',
      endpoint: `http://${router.name}.test/graphql`,
      sdl: sdls.get(router.name) ?? '',
      ...wiringOf(router.name),
    }));
    conceptSource = {
      name: CONCEPT_SOURCE_NAME,
      kind: 'schema',
      schema: conceptShape,
      ...wiringOf(CONCEPT_SOURCE_NAME),
    };
  });

  it('compose, merging their Workspace and prefixing the names they share', async () => {
    const supergraph = await composeSupergraph(routerSources);

    const served = buildSchema(supergraph.sdl, { assumeValidSDL: true });
    const queries = Object.keys(served.getQueryType()?.getFields() ?? {});
    const mutations = Object.keys(served.getMutationType()?.getFields() ?? {});
    expect(queries).toEqual(expect.arrayContaining(['agentsWorkspace', 'llmWorkspace', 'mcpWorkspace']));
    expect(queries).not.toContain('workspace');
    // The oldest router keeps a name; a newer one's is prefixed.
    expect(mutations).toEqual(
      expect.arrayContaining([
        'createWorkspace',
        'llmRouterCreateWorkspace',
        'mcpRouterCreateWorkspace',
        'deleteProvider',
        'llmRouterDeleteProvider',
        'saveWorkspace',
        'mcpRouterSaveWorkspace',
      ]),
    );
    expect(served.getType('Workspace')).toBeDefined();
  });

  it('compose with the concept, whose Workspace.id is UUID! like theirs', async () => {
    const supergraph = await composeSupergraph([...routerSources, conceptSource]);
    const served = buildSchema(supergraph.sdl, { assumeValidSDL: true });
    const workspace = served.getType('Workspace');
    expect(isObjectType(workspace) ? String(workspace.getFields().id?.type) : null).toBe('UUID!');
  });
});

// The whole app, as a server runs it: the routers added as upstreams, the package installed from its directory, and
// a Workspace created and listed through the graph the package made.
describe('the installed package, served', () => {
  const rowsOf = new Map<string, WorkspaceRows>(ROUTERS.map((router) => [router.name, new Map()]));
  let served: OpenedDatabase;
  let gateways: GraphGateways;
  let base = '';
  let close: () => void = () => {};

  /**
   * Posts one operation to the graph the package made.
   *
   * @param query - The document.
   * @param [variables] - Its variables.
   * @returns The response body.
   */
  async function postGraph(query: string, variables: Record<string, unknown> = {}) {
    const response = await fetch(`${base}/unified/ai-workspace-ai/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
    return response.json();
  }

  beforeAll(async () => {
    served = await openTestDatabase();
    const built = createApp({
      db: served.db,
      mcpKey: '',
      fetch: routerFetch(sdls, rowsOf),
      packageFetcher: createPackageFetcher({ allowLocal: true }),
    });
    gateways = built.gateways;
    for (const router of ROUTERS) {
      await built.services.upstreams.add({ name: router.name, url: `http://${router.name}.test/graphql`, headers: [] });
    }
    const server = built.app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
    gateways.start();
    await built.services.packages.install({ source: SOURCE });
    await gateways.whenIdle();
  });
  afterAll(async () => {
    await gateways.dispose();
    close();
    await served.close();
  });

  it('creates a workspace in all three routers under one id, and lists it present in each', async () => {
    const created = await postGraph(
      /* GraphQL */ `
        mutation ($shared: WorkspaceShared!, $agents: WorkspaceAgentsOwn, $llm: WorkspaceLlmOwn) {
          workspaceCreate(shared: $shared, agents: $agents, llm: $llm) { id partial results { app ok error } }
        }
      `,
      {
        shared: { name: 'Research', slug: 'research', description: 'Papers and notes' },
        agents: { maxConcurrentRuns: 3 },
        llm: { llmEnabled: false },
      },
    );
    expect(created.errors).toBeUndefined();
    const { id, partial, results } = created.data.workspaceCreate;
    expect(partial).toBe(false);
    expect(results).toEqual(ROUTERS.map((router) => ({ app: router.slot, ok: true, error: null })));

    const stored = ROUTERS.map((router) => rowsOf.get(router.name)?.get(id));
    expect(stored.map((row) => [row?.id, row?.name, row?.slug])).toEqual(
      ROUTERS.map(() => [id, 'Research', 'research']),
    );
    expect([stored[0]?.maxConcurrentRuns, stored[1]?.enabled, stored[2]?.enabled]).toEqual([3, false, true]);

    const listed = await postGraph(
      '{ workspaceList(limit: 10) { id name slug description maxConcurrentRuns presence { app status } } }',
    );
    expect(listed.errors).toBeUndefined();
    expect(listed.data.workspaceList).toEqual([
      {
        id,
        name: 'Research',
        slug: 'research',
        description: 'Papers and notes',
        maxConcurrentRuns: 3,
        presence: ROUTERS.map((router) => ({ app: router.slot.toUpperCase(), status: 'PRESENT' })),
      },
    ]);
  });
});
