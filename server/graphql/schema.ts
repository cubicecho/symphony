// The admin API's resolvers over the shared services. Agents reach the same services through /mcp.

import { badInput, notFound } from '@cubicecho/server-kit/graphql';
import { GraphQLScalarType, type GraphQLSchema, valueFromASTUntyped } from 'graphql';
import { createSchema } from 'graphql-yoga';
import { LAYOUT_DEFAULTS, MODULE_DEFAULTS } from '../core/defaults.ts';
import {
  type ConceptRecord,
  type DiscoveredUpstream,
  type Graph,
  type GraphScope,
  type ModuleRecord,
  ModuleStatus,
  type Page,
  type PageItem,
  PageLayout,
  type Services,
  UnifiedProblemKind,
  UnifiedState,
  type UnifiedStatus,
  type Upstream,
  UpstreamKind,
} from '../core/services.ts';
import type { StoredHeader } from '../db/schema.ts';
import { conceptWarnings } from '../gateway/field-conflicts.ts';
import { graphEndpoint, UNIFIED_ENDPOINT } from '../gateway/unified-names.ts';
import type { EffectiveWiring, SourceWiring } from '../gateway/wiring.ts';
import { MIN_SECRET_KEY_CHARS, secretBoxOf } from '../upstreams/secret-box.ts';
import { PACKAGE_TYPE_DEFS, withPackageResolvers } from './package-schema.ts';
import { PROPOSAL_TYPE_DEFS, withProposalResolvers } from './proposal-schema.ts';
import { TYPE_DEFS } from './type-defs.ts';

/** What every resolver reads. */
export type Context = Services;

/**
 * Where the browser loads a module's compiled code. The version is in the path, so it caches forever.
 *
 * @param module - The module.
 * @returns The path, or null while it does not compile.
 */
export function codeUrlOf(module: ModuleRecord): string | null {
  const isReady = module.status === ModuleStatus.Ready && module.compiled !== null;
  return isReady ? `/modules/${module.id}/${module.version}.js` : null;
}

/**
 * Where the browser sends an upstream's queries.
 *
 * @param upstreamId - The upstream.
 * @returns The proxy path.
 */
export function proxyPathOf(upstreamId: string): string {
  return `/proxy/${upstreamId}`;
}

/** Any JSON value, passed through as it is: concept definitions and wiring overrides. */
const JsonScalar = new GraphQLScalarType({
  name: 'JSON',
  description: 'Any JSON value.',
  serialize: (value) => value,
  parseValue: (value) => value,
  parseLiteral: (node, variables) => valueFromASTUntyped(node, variables),
});

/**
 * Lists a rename map's entries, as the API shows them.
 *
 * @param renames - Source name to unified name.
 * @returns One `{ from, to }` per rename.
 */
function renameList(renames: Readonly<Record<string, string>>): { from: string; to: string }[] {
  return Object.entries(renames).map(([from, to]) => ({ from, to }));
}

/** The resolvers Wiring and SourceWiring share, since an effective wiring is a wiring too. */
const WIRING_FIELDS = {
  source: (wiring: SourceWiring) => wiring.upstream,
  renames: (wiring: SourceWiring) => ({
    types: renameList(wiring.renames.types),
    fields: renameList(wiring.renames.fields),
  }),
};

/**
 * Finds a module a page item or a query names.
 *
 * @param ctx - The services.
 * @param id - The module.
 * @returns The module.
 * @throws NOT_FOUND.
 */
async function requireModule(ctx: Context, id: string): Promise<ModuleRecord> {
  const module = await ctx.modules.find(id);
  if (module === null) {
    throw notFound(`There is no module ${id}.`);
  }
  return module;
}

/**
 * Reads a `graph` argument that means the unified API when it is left out.
 *
 * @param ctx - The services.
 * @param graph - The graph's id or name.
 * @returns The scope.
 * @throws NOT_FOUND.
 */
async function scopeOf(ctx: Context, graph: string | null | undefined): Promise<GraphScope> {
  return graph == null ? null : (await ctx.graphs.resolve(graph)).id;
}

/**
 * Finds one of a module's upstreams.
 *
 * @param ctx - The services.
 * @param module - The module.
 * @param upstreamId - The upstream's id.
 * @returns The upstream.
 * @throws NOT_FOUND when it is gone.
 */
async function requireUpstream(ctx: Context, module: ModuleRecord, upstreamId: string): Promise<Upstream> {
  const upstream = await ctx.upstreams.find(upstreamId);
  if (upstream === null) {
    throw notFound(`Module ${module.name}'s upstream ${upstreamId} is gone.`);
  }
  return upstream;
}

/** What adding or changing a graph takes, as the API names it. */
interface GraphArgs {
  name: string;
  upstreamIds: string[];
}

/**
 * Builds the admin schema.
 *
 * @returns The executable schema; its context is the services.
 */
export function buildSchema(): GraphQLSchema {
  return createSchema<Context>({
    typeDefs: [TYPE_DEFS, PROPOSAL_TYPE_DEFS, PACKAGE_TYPE_DEFS],
    resolvers: withPackageResolvers(
      withProposalResolvers({
        Query: {
          upstreams: (_: unknown, _args: unknown, ctx: Context) => ctx.upstreams.list(),
          upstream: (_: unknown, args: { id: string }, ctx: Context) => ctx.upstreams.find(args.id),
          modules: (_: unknown, _args: unknown, ctx: Context) => ctx.modules.list(),
          module: (_: unknown, args: { id: string }, ctx: Context) => ctx.modules.find(args.id),
          pages: (_: unknown, _args: unknown, ctx: Context) => ctx.pages.list(),
          page: (_: unknown, args: { slug: string }, ctx: Context) => ctx.pages.find(args.slug),
          limits: () => ({
            columns: LAYOUT_DEFAULTS.columns,
            maxColumns: LAYOUT_DEFAULTS.maxColumns,
            newItemColumns: LAYOUT_DEFAULTS.newItemColumns,
            maxSourceChars: MODULE_DEFAULTS.maxSourceChars,
          }),
          serverStatus: () => ({
            secretsAvailable: secretBoxOf(process.env) !== null,
            secretKeyMinChars: MIN_SECRET_KEY_CHARS,
          }),
          graphs: (_: unknown, _args: unknown, ctx: Context) => ctx.graphs.list(),
          graph: (_: unknown, args: { idOrName: string }, ctx: Context) => ctx.graphs.find(args.idOrName),
          concepts: async (_: unknown, args: { graph?: string | null }, ctx: Context) =>
            ctx.concepts.list((await scopeOf(ctx, args.graph)) ?? undefined),
          concept: async (_: unknown, args: { idOrName: string; graph?: string | null }, ctx: Context) =>
            ctx.concepts.find(args.idOrName, (await scopeOf(ctx, args.graph)) ?? undefined),
          sourceWiring: async (_: unknown, args: { graph?: string | null }, ctx: Context) =>
            (await ctx.wiring.effective(await scopeOf(ctx, args.graph))).wiring,
          unifiedStatus: (_: unknown, _args: unknown, ctx: Context) => ({
            ...ctx.unified.status(null),
            endpoint: UNIFIED_ENDPOINT,
          }),
          lanDiscovery: async (_: unknown, _args: unknown, ctx: Context) => ({
            enabled: ctx.lanUpstreams.enabled(),
            upstreams: await ctx.lanUpstreams.list(),
          }),
        },
        Mutation: {
          addUpstream: (_: unknown, args: { input: Parameters<Context['upstreams']['add']>[0] }, ctx: Context) =>
            ctx.upstreams.add(args.input),
          updateUpstream: (
            _: unknown,
            args: { input: { id: string } & Parameters<Context['upstreams']['add']>[0] },
            ctx: Context,
          ) => {
            const { id, ...input } = args.input;
            return ctx.upstreams.update(id, input);
          },
          saveUpstream: (_: unknown, args: { input: Parameters<Context['upstreams']['save']>[0] }, ctx: Context) =>
            ctx.upstreams.save(args.input),
          deleteUpstream: (_: unknown, args: { id: string }, ctx: Context) => ctx.upstreams.remove(args.id),
          refreshSchema: (_: unknown, args: { id: string }, ctx: Context) => ctx.upstreams.refresh(args.id),
          addDiscoveredUpstream: (
            _: unknown,
            args: { input: Parameters<Context['lanUpstreams']['add']>[0] },
            ctx: Context,
          ) => ctx.lanUpstreams.add(args.input),
          saveModule: async (
            _: unknown,
            args: {
              input: {
                id?: string | null;
                slug?: string | null;
                name: string;
                description?: string | null;
                upstreamIds?: string[] | null;
                upstreams?: { upstream: string; alias?: string | null }[] | null;
                source: string;
              };
            },
            ctx: Context,
          ) => {
            const { id, slug, description, upstreamIds, upstreams, ...rest } = args.input;
            const isBothGiven = upstreamIds != null && upstreams != null;
            if (isBothGiven) {
              throw badInput('Pass upstreamIds or upstreams, not both.');
            }
            const listed =
              upstreams?.map(({ upstream, alias }) => (alias == null ? upstream : { upstream, alias })) ??
              upstreamIds ??
              [];
            const saved = await ctx.modules.save({
              ...rest,
              upstreams: listed,
              ...(id == null ? {} : { id }),
              ...(slug == null ? {} : { slug }),
              ...(description == null ? {} : { description }),
            });
            return saved.module;
          },
          deleteModule: (_: unknown, args: { id: string }, ctx: Context) => ctx.modules.remove(args.id),
          addPage: (_: unknown, args: { input: { title: string } }, ctx: Context) => ctx.pages.add(args.input.title),
          savePage: (
            _: unknown,
            args: { input: { slug?: string | null; title: string; layout?: PageLayout | null } },
            ctx: Context,
          ) => {
            const { slug, title, layout } = args.input;
            return ctx.pages.save({
              title,
              ...(slug == null ? {} : { slug }),
              ...(layout == null ? {} : { layout }),
            });
          },
          deletePage: (_: unknown, args: { slug: string }, ctx: Context) => ctx.pages.remove(args.slug),
          addItem: (
            _: unknown,
            args: {
              input: { pageSlug: string; moduleId: string; columnSpan?: number | null; fullWidth?: boolean | null };
            },
            ctx: Context,
          ) => {
            const { columnSpan, fullWidth, ...rest } = args.input;
            return ctx.pages.addItem({
              ...rest,
              ...(columnSpan == null ? {} : { columnSpan }),
              ...(fullWidth == null ? {} : { fullWidth }),
            });
          },
          updateItem: (
            _: unknown,
            args: { input: { id: string; columnSpan: number; fullWidth: boolean } },
            ctx: Context,
          ) => ctx.pages.updateItem(args.input),
          moveItem: (_: unknown, args: { id: string; offset: number }, ctx: Context) =>
            ctx.pages.moveItem(args.id, args.offset),
          removeItem: (_: unknown, args: { id: string }, ctx: Context) => ctx.pages.removeItem(args.id),
          addGraph: (_: unknown, args: { input: GraphArgs }, ctx: Context) =>
            ctx.graphs.add({ name: args.input.name, upstreams: args.input.upstreamIds }),
          updateGraph: (_: unknown, args: { id: string; input: GraphArgs }, ctx: Context) =>
            ctx.graphs.update(args.id, { name: args.input.name, upstreams: args.input.upstreamIds }),
          saveGraph: (_: unknown, args: { input: { name: string; upstreams: string[] } }, ctx: Context) =>
            ctx.graphs.save(args.input),
          deleteGraph: (_: unknown, args: { id: string }, ctx: Context) => ctx.graphs.remove(args.id),
          saveConcept: async (_: unknown, args: { definition: unknown; graph?: string | null }, ctx: Context) => {
            const graph = await ctx.graphs.resolve(args.graph ?? undefined);
            return ctx.concepts.save(graph.id, args.definition);
          },
          removeConcept: (_: unknown, args: { id: string }, ctx: Context) => ctx.concepts.remove(args.id),
          setWiringOverride: async (
            _: unknown,
            args: { source: string; override: unknown; graph?: string | null },
            ctx: Context,
          ) => ctx.wiring.setOverride(await scopeOf(ctx, args.graph), args.source, args.override),
          clearWiringOverride: async (_: unknown, args: { source: string; graph?: string | null }, ctx: Context) =>
            ctx.wiring.clearOverride(await scopeOf(ctx, args.graph), args.source),
        },
        JSON: JsonScalar,
        Graph: {
          endpoint: (graph: Graph) => graphEndpoint(graph.name),
          upstreams: async (graph: Graph, _args: unknown, ctx: Context) => {
            const found = await Promise.all(graph.upstreamIds.map((id) => ctx.upstreams.find(id)));
            return found.filter((upstream) => upstream !== null);
          },
          status: (graph: Graph, _args: unknown, ctx: Context) => ({
            ...ctx.unified.status(graph.id),
            endpoint: graphEndpoint(graph.name),
          }),
          createdAt: (graph: Graph) => graph.createdAt.toISOString(),
        },
        Concept: {
          graph: (concept: ConceptRecord, _args: unknown, ctx: Context) => ctx.graphs.resolve(concept.graphId),
          servable: (concept: ConceptRecord) => concept.problems.length === 0,
          warnings: (concept: ConceptRecord, _args: unknown, ctx: Context) => conceptWarnings(ctx.wiring, concept),
          createdAt: (concept: ConceptRecord) => concept.createdAt.toISOString(),
          updatedAt: (concept: ConceptRecord) => concept.updatedAt.toISOString(),
        },
        Wiring: WIRING_FIELDS,
        SourceWiring: {
          ...WIRING_FIELDS,
          origins: (wiring: EffectiveWiring) =>
            Object.entries(wiring.origins).map(([entry, origin]) => ({ entry, origin })),
        },
        WiringOrigin: { GENERATED: 'generated', OVERRIDE: 'override' },
        Header: {
          value: (header: StoredHeader) => (header.secret === true ? '' : header.value),
          secret: (header: StoredHeader) => header.secret === true,
          valueSet: (header: StoredHeader) => header.value !== '',
        },
        UpstreamKind: { GRAPHQL: UpstreamKind.GraphQL, OPENAPI: UpstreamKind.OpenAPI },
        PageLayout: { GRID: PageLayout.Grid, TABS: PageLayout.Tabs },
        UnifiedState: { STARTING: UnifiedState.Starting, READY: UnifiedState.Ready, FAILED: UnifiedState.Failed },
        UnifiedProblemKind: {
          CONCEPT: UnifiedProblemKind.Concept,
          WIRING: UnifiedProblemKind.Wiring,
          SOURCE: UnifiedProblemKind.Source,
        },
        UnifiedStatus: {
          composedAt: (status: UnifiedStatus) => status.composedAt?.toISOString() ?? null,
        },
        UnifiedError: {
          at: (error: { at: Date }) => error.at.toISOString(),
        },
        Upstream: {
          proxyPath: (upstream: Upstream) => proxyPathOf(upstream.id),
          builtIn: (upstream: Upstream) => upstream.builtIn === true,
          discoveredKey: (upstream: Upstream) => upstream.discoveredKey ?? null,
        },
        DiscoveredUpstream: {
          upstream: (found: DiscoveredUpstream, _args: unknown, ctx: Context) =>
            found.upstreamId === null ? null : ctx.upstreams.find(found.upstreamId),
        },
        UpstreamSchema: {
          fetchedAt: (schema: { fetchedAt: Date }) => schema.fetchedAt.toISOString(),
        },
        Module: {
          upstreams: (module: ModuleRecord, _args: unknown, ctx: Context) =>
            Promise.all(module.upstreams.map(({ upstreamId }) => requireUpstream(ctx, module, upstreamId))),
          aliases: (module: ModuleRecord, _args: unknown, ctx: Context) =>
            Promise.all(
              module.upstreams.map(async ({ upstreamId, alias }) => ({
                alias,
                upstream: await requireUpstream(ctx, module, upstreamId),
              })),
            ),
          codeUrl: codeUrlOf,
          updatedAt: (module: ModuleRecord) => module.updatedAt.toISOString(),
        },
        Page: {
          items: (page: Page) => page.items,
        },
        Item: {
          module: (item: PageItem, _args: unknown, ctx: Context) => requireModule(ctx, item.moduleId),
        },
      }),
    ),
  });
}
