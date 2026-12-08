// The ai-workspace example package planned against agent-router, llm-router and mcp-router as their committed
// schemas describe them (tests/fixtures/ai-router). The slots bind and their requirements hold, the module's
// documents for each service compile, and the Workspace concept validates, so the package installs. Its graph can't
// serve the concept yet: these tests pin where the wiring and the graphs fall short of the three routers, and are
// the ones to change once they don't.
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

  it("compiles the module: each service's documents against its schema, and the graph's parsed until it composes", () => {
    const [module] = plan.modules;
    expect(module?.compile.errors).toEqual([]);
    expect(module?.upstreams.map((upstream) => [upstream.alias, upstream.graphKey])).toEqual([
      ['ai', 'ai'],
      ['agents', null],
      ['llm', null],
      ['mcp', null],
    ]);
  });

  it("compiles the module's graph documents against the API the concept generates", async () => {
    const [concept, module] = [plan.concepts[0], plan.modules[0]];
    const routerSchemas = new Map(ROUTERS.map((router) => [router.name, buildSchema(sdls.get(router.name) ?? '')]));
    // Generating reads the documents without validating them, so it names what the concept would serve.
    const conceptApi = buildSchema(generateConceptSdl([conceptSchema.parse(concept?.definition)], routerSchemas));
    const result = await compileModule({
      source: module?.source ?? '',
      fileName: 'workspaces',
      upstreams: [
        { alias: 'ai', schema: conceptApi },
        ...ROUTERS.map((router) => ({ alias: router.slot, schema: routerSchemas.get(router.name) ?? null })),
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

  it('installs, though its graph cannot serve the concept yet (the gaps below)', async () => {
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

// Gap: the concept serves createWorkspace, updateWorkspace and deleteWorkspace, as every router does, with other
// arguments and results. Wiring renames a member's lookup out of the way, but never its mutations.
describe("the Workspace concept's API", () => {
  it("shares three mutation names with each router's", () => {
    const schemas = routerSchemas();
    const conceptApi = buildSchema(generateConceptSdl([conceptSchema.parse(plan.concepts[0]?.definition)], schemas));
    const conceptMutations = Object.keys(conceptApi.getMutationType()?.getFields() ?? {});
    const shared = ROUTERS.map((router) => {
      const routerMutations = schemas.get(router.name)?.getMutationType()?.getFields() ?? {};
      return conceptMutations.filter((name) => name in routerMutations);
    });
    expect(shared).toEqual(ROUTERS.map(() => ['createWorkspace', 'updateWorkspace', 'deleteWorkspace']));
  });
});

// The three routers share generated names that mean different things (Provider, deleteProvider, saveWorkspace), and
// the concept's API shares theirs (createWorkspace). A graph prefixes a clash with its router's name, as the unified
// API does between graphs (name-clashes.ts), and leaves the Workspace the concept merges, and its lookups, alone.
describe('the three routers in one graph', () => {
  let routerSources: Source[];
  let conceptSource: Source;

  beforeAll(() => {
    const concept = conceptSchema.parse(plan.concepts[0]?.definition);
    const schemas = new Map(ROUTERS.map((router) => [router.name, buildSchema(sdls.get(router.name) ?? '')]));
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
    expect(mutations).toEqual(
      expect.arrayContaining(['agentRouterCreateWorkspace', 'llmRouterCreateWorkspace', 'mcpRouterCreateWorkspace']),
    );
    expect(mutations).not.toContain('createWorkspace');
    // The oldest router keeps a name; a newer one's is prefixed.
    expect(mutations).toEqual(
      expect.arrayContaining(['deleteProvider', 'llmRouterDeleteProvider', 'saveWorkspace', 'mcpRouterSaveWorkspace']),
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
