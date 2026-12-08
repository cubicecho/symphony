// The ai-workspace example package planned against agent-router, llm-router and mcp-router as their committed
// schemas describe them (tests/fixtures/ai-router). The slots bind and their requirements hold, the Workspace concept
// validates, the module compiles against the API the concept generates, and the routers and the concept compose as
// one graph, so the package installs and serves a Workspace across the three.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { buildSchema, type GraphQLSchema, isObjectType } from 'graphql';
import { createSchema, createYoga } from 'graphql-yoga';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conceptSchema } from '../../server/concepts/concept.ts';
import { generateConceptSdl } from '../../server/concepts/generate.ts';
import type { PackageService } from '../../server/core/services.ts';
import type { OpenedDatabase } from '../../server/db/client.ts';
import { composeSupergraph } from '../../server/gateway/compose.ts';
import { graphClashWiring } from '../../server/gateway/name-clashes.ts';
import type { Source } from '../../server/gateway/sources.ts';
import {
  applyWiringOverrides,
  CONCEPT_SOURCE_NAME,
  deriveWiring,
  sourceWiringFields,
} from '../../server/gateway/wiring.ts';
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

/**
 * Serves each router's schema, with no data, at `http://<name>.test/graphql`, so adding it caches its schema.
 *
 * @param sdls - Each router's SDL, by name.
 * @returns A fetch that routes by host name.
 */
function routerFetch(sdls: ReadonlyMap<string, string>): typeof fetch {
  const servers = new Map(
    [...sdls].map(([name, sdl]) => [`${name}.test`, createYoga({ schema: createSchema({ typeDefs: sdl }) })]),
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

  it('makes the graph, the concept, the module and the page', () => {
    const made = [...plan.graphs, ...plan.concepts, ...plan.modules, ...plan.pages].map((one) => [
      one.name,
      one.action,
    ]);
    expect(made).toEqual([
      ['ai-workspace-ai', PackageAction.Create],
      ['Workspace', PackageAction.Create],
      ['AI workspaces', PackageAction.Create],
      ['AI workspaces', PackageAction.Create],
    ]);
  });

  it('compiles the module, whose documents all go to the graph and are parsed until it composes', () => {
    const [module] = plan.modules;
    expect(module?.compile.errors).toEqual([]);
    expect(module?.upstreams.map((upstream) => [upstream.alias, upstream.graphKey])).toEqual([['ai', 'ai']]);
  });

  it("compiles the module's documents against the API the concept generates, its list query included", async () => {
    const [concept, module] = [plan.concepts[0], plan.modules[0]];
    // Generating reads the documents without validating them, so it names what the concept would serve.
    const conceptApi = buildSchema(generateConceptSdl([conceptSchema.parse(concept?.definition)], routerSchemas()));
    expect(Object.keys(conceptApi.getQueryType()?.getFields() ?? {})).toContain('workspaceList');
    const result = await compileModule({
      source: module?.source ?? '',
      fileName: 'workspaces',
      upstreams: [{ alias: 'ai', schema: conceptApi }],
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
