// Symphony's tables: the upstream APIs it wraps and their cached schemas, the modules written against
// them, the pages modules are placed on, the graphs upstreams are grouped in, and the concepts and wiring each graph
// is composed from.
import { id, moment, timestamps } from '@cubicecho/server-kit/columns';
import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, pgTable, primaryKey, text, unique, uuid } from 'drizzle-orm/pg-core';
import type { ConceptProblem } from '../concepts/validate.ts';
import type { PageLayout, UpstreamKind } from '../core/services.ts';
import type { WiringOverride } from '../gateway/wiring.ts';

/**
 * One header sent with every request to an upstream. A secret one's value is sealed (upstreams/secret-box.ts);
 * any other's may hold `${env:NAME}` references.
 */
export interface StoredHeader {
  name: string;
  value: string;
  /** Sealed at rest and never served. Absent on headers stored before secrets existed. */
  secret?: boolean;
}

/** One problem a module's compile found, kept with the module. */
export interface StoredCompileError {
  stage: string;
  message: string;
  line: number | null;
  column: number | null;
}

/** An API Symphony wraps: GraphQL, or REST described by an OpenAPI document. */
export const upstreams = pgTable(
  'upstreams',
  {
    id: id(),
    name: text('name').notNull().unique(),
    kind: text('kind').$type<UpstreamKind>().notNull().default('graphql'),
    /** A GraphQL endpoint, or a REST API's base URL. */
    url: text('url').notNull(),
    /** Where an OpenAPI upstream's document is fetched from. */
    specUrl: text('spec_url'),
    headers: jsonb('headers').$type<StoredHeader[]>().notNull().default(sql`'[]'::jsonb`),
    /** The LAN discovery key (`<mDNS instance>/<service name>`) it was added from, so a moved API's URL can follow it. */
    discoveredKey: text('discovered_key').unique(),
    createdAt: moment('created_at').notNull().defaultNow(),
  },
  (table) => [
    check('ck_upstreams_kind', sql`${table.kind} in ('graphql', 'openapi')`),
    check('ck_upstreams_spec_url', sql`(${table.kind} = 'openapi') = (${table.specUrl} is not null)`),
  ],
);

/** The last introspection of an upstream. One row per upstream, replaced on refresh. */
export const upstreamSchemas = pgTable('upstream_schemas', {
  upstreamId: uuid('upstream_id')
    .primaryKey()
    .references(() => upstreams.id, { onDelete: 'cascade' }),
  /** The raw introspection result (`__schema` and below), from which the schema is rebuilt. */
  introspection: jsonb('introspection').notNull(),
  /** The same schema printed as SDL, which is what agents read. */
  sdl: text('sdl').notNull(),
  /** sha256 of the SDL, so a refresh can tell whether anything changed. */
  hash: text('hash').notNull(),
  typeCount: integer('type_count').notNull(),
  fetchedAt: moment('fetched_at').notNull().defaultNow(),
});

/**
 * A package installed from a git repository or a local directory: its manifest, where it came from and which upstream
 * each of its slots is bound to. The modules, pages, graphs and concepts it made carry its id (server/packages/).
 */
export const packages = pgTable('packages', {
  id: id(),
  name: text('name').notNull().unique(),
  version: text('version').notNull(),
  /** Where it was installed from, as given: a git URL with an optional path, or `file:<dir>`. */
  source: text('source').notNull(),
  /** The ref asked for (a branch, tag or commit); null for a local directory. */
  ref: text('ref'),
  /** The commit the ref resolved to when it was installed; null for a local directory. */
  commit: text('commit'),
  manifest: jsonb('manifest').notNull(),
  /** Each slot's bound upstream, by slot key: `{ [slot]: upstreamId }`. */
  bindings: jsonb('bindings').$type<Record<string, string>>().notNull().default(sql`'{}'::jsonb`),
  ...timestamps(),
});

/** The columns that mark an entity as made by a package: the package, and the entity's key in its manifest. */
function packageColumns() {
  return {
    packageId: uuid('package_id').references(() => packages.id, { onDelete: 'set null' }),
    packageKey: text('package_key'),
  };
}

/** A UI module: one TSX file over one or more upstreams (`module_upstreams`), and what its last compile made of it. */
export const modules = pgTable(
  'modules',
  {
    id: id(),
    /** Unique and stable, so a module can be saved again by it instead of by id. */
    slug: text('slug').notNull().unique(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    source: text('source').notNull(),
    /** The compiled browser code, or null while the source does not compile. */
    compiled: text('compiled'),
    /** `READY` when `compiled` matches `source`, `FAILED` when the last compile found errors. */
    status: text('status').notNull(),
    errors: jsonb('errors').$type<StoredCompileError[]>().notNull().default(sql`'[]'::jsonb`),
    /** Goes up by one on every save, so the browser's copy of the code can be cached by version. */
    version: integer('version').notNull().default(1),
    ...packageColumns(),
    /** sha256 of the source a package installed, so a later local edit can be told apart from it. */
    packageSourceHash: text('package_source_hash'),
    ...timestamps(),
  },
  (table) => [
    check('ck_modules_status', sql`${table.status} in ('READY', 'FAILED')`),
    unique('uq_modules_package_key').on(table.packageId, table.packageKey),
  ],
);

/** The upstreams a module reads, in order: position 0 is the default, which a plain `gql` document goes to. */
export const moduleUpstreams = pgTable(
  'module_upstreams',
  {
    moduleId: uuid('module_id')
      .notNull()
      .references(() => modules.id, { onDelete: 'cascade' }),
    /**
     * The upstream's id. No foreign key: the built-in unified upstream has no row. Removing an upstream deletes the
     * modules that list it in the same transaction (upstreams/upstream-service.ts).
     */
    upstreamId: uuid('upstream_id').notNull(),
    position: integer('position').notNull(),
    /**
     * The name the module's source calls this upstream by, in `gql.from('<alias>')`. Defaults to the upstream's name
     * when the module is saved, and stays put when the upstream is renamed.
     */
    alias: text('alias').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.moduleId, table.upstreamId] }),
    unique('uq_module_upstreams_alias').on(table.moduleId, table.alias),
    index('ix_module_upstreams_upstream').on(table.upstreamId),
  ],
);

/**
 * A graph: some of the upstreams, composed with their own concepts into one API. The unified API is composed from
 * the graphs, oldest first, and the upstreams in none of them.
 */
export const graphs = pgTable(
  'graphs',
  {
    id: id(),
    name: text('name').notNull().unique(),
    ...packageColumns(),
    createdAt: moment('created_at').notNull().defaultNow(),
  },
  (table) => [unique('uq_graphs_package_key').on(table.packageId, table.packageKey)],
);

/** The upstreams in each graph. One upstream may be in several. */
export const graphUpstreams = pgTable(
  'graph_upstreams',
  {
    graphId: uuid('graph_id')
      .notNull()
      .references(() => graphs.id, { onDelete: 'cascade' }),
    upstreamId: uuid('upstream_id')
      .notNull()
      .references(() => upstreams.id, { onDelete: 'cascade' }),
  },
  (table) => [
    primaryKey({ columns: [table.graphId, table.upstreamId] }),
    index('ix_graph_upstreams_upstream').on(table.upstreamId),
  ],
);

/**
 * A concept: one entity read and written across its member upstreams, which are all in its graph. The definition is
 * kept as submitted, so a concept an upstream's schema change has broken stays visible with its problems.
 */
export const concepts = pgTable(
  'concepts',
  {
    id: id(),
    graphId: uuid('graph_id')
      .notNull()
      .references(() => graphs.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    definition: jsonb('definition').notNull(),
    ...packageColumns(),
    ...timestamps(),
  },
  (table) => [
    unique('uq_concepts_graph_name').on(table.graphId, table.name),
    unique('uq_concepts_package_key').on(table.packageId, table.packageKey),
  ],
);

/**
 * A user's edit to one source's wiring in one graph, or in the unified API (no graph), by the source's name: an
 * upstream's, the concept subgraph's, or in the unified API a graph's. It follows its source through a rename and
 * goes when the source is removed (gateway/wiring-service.ts). A package may write one for its own graph.
 */
export const wiringOverrides = pgTable(
  'wiring_overrides',
  {
    id: id(),
    /** Null for the unified API's own wiring. */
    graphId: uuid('graph_id').references(() => graphs.id, { onDelete: 'cascade' }),
    source: text('source').notNull(),
    override: jsonb('override').$type<WiringOverride>().notNull(),
    ...packageColumns(),
    updatedAt: moment('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    unique('uq_wiring_overrides_graph_source').on(table.graphId, table.source).nullsNotDistinct(),
    unique('uq_wiring_overrides_package_key').on(table.packageId, table.packageKey),
  ],
);

/** A page of modules. */
export const pages = pgTable(
  'pages',
  {
    slug: text('slug').primaryKey(),
    title: text('title').notNull(),
    position: integer('position').notNull(),
    /** How the page shows its modules: `grid` side by side, or `tabs` one at a time. */
    layout: text('layout').$type<PageLayout>().notNull().default('grid'),
    ...packageColumns(),
    createdAt: moment('created_at').notNull().defaultNow(),
  },
  (table) => [
    unique('uq_pages_package_key').on(table.packageId, table.packageKey),
    check('ck_pages_layout', sql`${table.layout} in ('grid', 'tabs')`),
  ],
);

/** A module placed on a page. */
export const items = pgTable(
  'items',
  {
    id: id(),
    pageSlug: text('page_slug')
      .notNull()
      .references(() => pages.slug, { onDelete: 'cascade' }),
    moduleId: uuid('module_id')
      .notNull()
      .references(() => modules.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    columnSpan: integer('column_span').notNull(),
    fullWidth: boolean('full_width').notNull().default(false),
  },
  (table) => [
    index('ix_items_page').on(table.pageSlug),
    index('ix_items_module').on(table.moduleId),
    check('ck_items_column_span', sql`${table.columnSpan} >= 1`),
  ],
);

/**
 * A concept someone proposed, waiting for a person to accept it as a concept or reject it. The definition is kept
 * as submitted, with the problems its last submit found (gateway/proposal-service.ts).
 */
export const conceptProposals = pgTable(
  'concept_proposals',
  {
    id: id(),
    /** The graph accepting it saves the concept in. */
    graphId: uuid('graph_id')
      .notNull()
      .references(() => graphs.id, { onDelete: 'cascade' }),
    /** The definition's name, or empty when it has none. */
    name: text('name').notNull(),
    definition: jsonb('definition').notNull(),
    /** `pending` until a person accepts or rejects it. */
    status: text('status').notNull().default('pending'),
    problems: jsonb('problems').$type<ConceptProblem[]>().notNull().default(sql`'[]'::jsonb`),
    /** Who drafted it: `generated` by the proposer, an `agent` over MCP, or a `user` in the web app. */
    source: text('source').notNull(),
    /** What the submitter said about it. */
    note: text('note'),
    /** Why a person rejected it. */
    reason: text('reason'),
    /** The concept accepting it saved. */
    conceptId: uuid('concept_id').references(() => concepts.id, { onDelete: 'set null' }),
    ...timestamps(),
  },
  (table) => [
    index('ix_concept_proposals_status').on(table.status),
    index('ix_concept_proposals_graph').on(table.graphId),
    index('ix_concept_proposals_concept').on(table.conceptId),
    check('ck_concept_proposals_status', sql`${table.status} in ('pending', 'accepted', 'rejected')`),
    check('ck_concept_proposals_source', sql`${table.source} in ('generated', 'agent', 'user')`),
  ],
);
