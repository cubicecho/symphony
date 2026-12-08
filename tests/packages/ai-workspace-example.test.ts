// The ai-workspace example package planned against agent-router, llm-router and mcp-router as their committed
// schemas describe them (tests/fixtures/ai-router). The slots bind and their requirements hold, and the module's
// documents compile against the concept's API. The Workspace concept does not validate yet, so the package cannot
// install: these tests pin where the concept engine and the graphs fall short of the three routers, and are the ones
// to change once they don't.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { buildSchema } from 'graphql';
import { createSchema, createYoga } from 'graphql-yoga';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conceptSchema } from '../../server/concepts/concept.ts';
import { generateConceptSdl } from '../../server/concepts/generate.ts';
import type { PackageService } from '../../server/core/services.ts';
import type { OpenedDatabase } from '../../server/db/client.ts';
import { composeSupergraph, SupergraphCompositionError } from '../../server/gateway/compose.ts';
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
    const routerSchemas = new Map(ROUTERS.map((router) => [router.name, buildSchema(sdls.get(router.name) ?? '')]));
    // Generating reads the documents without validating them, so it names what the concept would serve.
    const conceptApi = buildSchema(generateConceptSdl([conceptSchema.parse(concept?.definition)], routerSchemas));
    expect(Object.keys(conceptApi.getQueryType()?.getFields() ?? {})).toContain('workspaceList');
    const result = await compileModule({
      source: module?.source ?? '',
      fileName: 'workspaces',
      upstreams: [{ alias: 'ai', schema: conceptApi }],
      allowedImports: await loadAllowedImports(),
    });
    expect(result.errors).toEqual([]);
  });

  // Gap: the routers take a workspace's id as their UUID scalar, and a member document must declare $id ID! or
  // String! (server/concepts/validate.ts), which GraphQL won't pass where a UUID goes.
  it('refuses the concept: every document declares $id as the routers type it, UUID!', () => {
    const [concept] = plan.concepts;
    const messages = new Set(concept?.problems.map((problem) => problem.message));
    // Four documents per router: the list declares no $id.
    expect(concept?.problems).toHaveLength(ROUTERS.length * 4);
    expect([...messages].every((message) => message.startsWith('$id is declared ID! or String!'))).toBe(true);
    expect(plan.problems).toEqual([expect.stringMatching(/^Concept "workspace":/)]);
  });

  it('so it does not install', async () => {
    await expect(packages.install({ source: SOURCE })).rejects.toThrow(/Concept "workspace"/);
  });
});

// The concept's root fields put the noun first (workspaceCreate, workspaceList), which drizzle-graphql never
// generates, so they no longer clash with the routers' createWorkspace, updateWorkspace, deleteWorkspace and
// workspaces.
describe("the concept's generated API beside the routers", () => {
  it('shares no list or mutation name with any of them', () => {
    const [concept] = plan.concepts;
    const routerSchemas = new Map(ROUTERS.map((router) => [router.name, buildSchema(sdls.get(router.name) ?? '')]));
    const conceptApi = buildSchema(generateConceptSdl([conceptSchema.parse(concept?.definition)], routerSchemas));
    const conceptQuery = conceptApi.getQueryType()?.getFields() ?? {};
    const conceptFields = [
      // workspace(id:) is left out: wiring renames each member's lookup of that name out of its way.
      ...Object.keys(conceptQuery).filter((name) => name !== 'workspace'),
      ...Object.keys(conceptApi.getMutationType()?.getFields() ?? {}),
    ];
    for (const schema of routerSchemas.values()) {
      const routerFields = new Set([
        ...Object.keys(schema.getQueryType()?.getFields() ?? {}),
        ...Object.keys(schema.getMutationType()?.getFields() ?? {}),
      ]);
      expect(conceptFields.filter((name) => routerFields.has(name))).toEqual([]);
    }
  });
});

// Gap: a graph composes its upstreams as they are, and the three routers share generated names that clash
// (Provider, deleteProvider, saveWorkspace). In the unified API a clash is prefixed (name-clashes.ts); in a graph it
// needs a wiring override, which a package can't carry.
describe('the three routers in one graph', () => {
  it('do not compose without renames', async () => {
    const sources = ROUTERS.map((router) => ({
      name: router.slot,
      kind: 'graphql' as const,
      endpoint: `http://${router.name}.test/graphql`,
      sdl: sdls.get(router.name) ?? '',
    }));
    const composing = composeSupergraph(sources);
    await expect(composing).rejects.toBeInstanceOf(SupergraphCompositionError);
    await expect(composing).rejects.toThrow(/Mutation\.deleteProvider/);
  });
});
