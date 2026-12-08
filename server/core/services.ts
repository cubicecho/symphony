// The services the two doors (/graphql for the web app, /mcp for agents) share. Each is built once in
// createApp and handed to both, so an agent and a person read and write the same things.
import type { GraphQLSchema } from 'graphql';
import type { Concept } from '../concepts/concept.ts';
import type { ConceptDraft, NotReadyConcept } from '../concepts/propose.ts';
import type { ConceptProblem } from '../concepts/validate.ts';
import type { StoredCompileError, StoredHeader } from '../db/schema.ts';
import type { CompositionIssue } from '../gateway/compose.ts';
import type { FieldConflict } from '../gateway/field-conflicts.ts';
import type { Source } from '../gateway/sources.ts';
import type { EffectiveWiring, WiringProblem } from '../gateway/wiring.ts';
import type { CompileResult } from '../modules/compile-result.ts';
import type { ExportedPackage, ExportInput } from '../packages/export.ts';
import type { Manifest } from '../packages/manifest.ts';
import type { PackagePlan } from '../packages/plan.ts';

/** An upstream's cached schema. */
export interface CachedSchema {
  /** Rebuilt from the stored introspection; it has no resolvers. */
  schema: GraphQLSchema;
  sdl: string;
  hash: string;
  typeCount: number;
  fetchedAt: Date;
}

/** What an upstream's API speaks, and so how its schema is fetched and its requests are sent. */
export const UpstreamKind = {
  /** A GraphQL API: introspected, and sent each request as it is. */
  GraphQL: 'graphql',
  /** A REST API described by an OpenAPI 3 document: its schema is generated from the document, and its requests run on a gateway that calls the REST endpoints. */
  OpenAPI: 'openapi',
} as const;
export type UpstreamKind = (typeof UpstreamKind)[keyof typeof UpstreamKind];

/** An API Symphony wraps: a GraphQL one, or a REST one described by OpenAPI. */
export interface Upstream {
  id: string;
  name: string;
  kind: UpstreamKind;
  /** A GraphQL API's endpoint, or a REST API's base URL. */
  url: string;
  /** Where an OpenAPI upstream's document is fetched from; null for a GraphQL one. */
  specUrl: string | null;
  /** As stored: `${env:…}` references unresolved. */
  headers: StoredHeader[];
  /** Null until an introspection succeeds. */
  schema: CachedSchema | null;
  /** True for one Symphony provides itself (the unified API, or a graph), which can't be edited, refreshed or removed here. */
  builtIn?: boolean;
  /** When it was added; absent for the unified API. */
  createdAt?: Date;
  /** The LAN discovery key it was added from, or null (or absent) for one added by hand. */
  discoveredKey?: string | null;
}

/** One header as a person or agent gives it. */
export interface HeaderInput {
  name: string;
  /**
   * The value. For a secret header, the secret itself, which is sealed before it is stored; left out, null or empty, an
   * update keeps the secret already stored under that name.
   */
  value?: string | null;
  /** Seal the value at rest and never serve it. Needs `SYMPHONY_SECRET_KEY` on the server. */
  secret?: boolean;
}

/** What adding or changing an upstream takes. */
export interface UpstreamInput {
  name: string;
  /** Left out: GraphQL when adding, the stored kind when updating. */
  kind?: UpstreamKind;
  url: string;
  /** Required for an OpenAPI upstream; must be left out or null for a GraphQL one. */
  specUrl?: string | null;
  headers: HeaderInput[];
  /** The LAN discovery key it comes from. Left out, an update keeps the stored one, unless it changes the URL. */
  discoveredKey?: string | null;
}

/** One GraphQL request, as a client sends it. */
export interface GraphQLRequest {
  query: string;
  variables?: Record<string, unknown> | null;
  operationName?: string | null;
}

/** A GraphQL response body, as it goes back to the client. */
export interface GraphQLResponseBody {
  data?: unknown;
  errors?: { message: string; [key: string]: unknown }[];
  [key: string]: unknown;
}

/** What happened to an upstream. */
export const UpstreamChange = {
  Added: 'added',
  Updated: 'updated',
  Removed: 'removed',
  /** A refresh succeeded; its schema may have changed. */
  Refreshed: 'refreshed',
} as const;
export type UpstreamChange = (typeof UpstreamChange)[keyof typeof UpstreamChange];

/** One change to an upstream, told to whoever follows them once the write is done. */
export interface UpstreamEvent {
  change: UpstreamChange;
  id: string;
  /** Its name now. */
  name: string;
  /** Its name before the change: differs from `name` only when an update renamed it. */
  previousName: string;
}

/** The upstreams, their cached schemas, and the proxy to them. */
export interface UpstreamService {
  list(): Promise<Upstream[]>;
  /**
   * Finds one upstream.
   *
   * @param idOrName - Its id, or its name (agents use names).
   * @returns The upstream, or null.
   */
  find(idOrName: string): Promise<Upstream | null>;
  /**
   * Adds an upstream, then tries to introspect it.
   *
   * @param input - Name, URL and headers.
   * @returns The upstream, with `schema` null when introspection failed.
   * @throws BAD_USER_INPUT for a bad name or URL, or a name in use.
   */
  add(input: UpstreamInput): Promise<Upstream>;
  /**
   * Replaces an upstream's name, URL and headers. The cached schema stays until the next refresh.
   *
   * @throws NOT_FOUND, BAD_USER_INPUT.
   */
  update(id: string, input: UpstreamInput): Promise<Upstream>;
  /**
   * Adds the upstream with this name, or updates the one that has it, so saving the same input again changes nothing.
   * Headers follow `update`'s rules: a secret left blank keeps the stored one.
   *
   * @param input - Name, URL and headers; the name says which upstream.
   * @returns The upstream. A new one is introspected, as `add` does; an updated one keeps its schema until a refresh.
   * @throws BAD_USER_INPUT, as `add` and `update` do.
   */
  save(input: UpstreamInput): Promise<Upstream>;
  /** Deletes an upstream with its schema and modules. @returns False when there was no such upstream. */
  remove(id: string): Promise<boolean>;
  /**
   * Introspects an upstream and replaces its cached schema.
   *
   * @throws NOT_FOUND, or UPSTREAM_FAILED with the reason the introspection failed (secrets redacted).
   */
  refresh(id: string): Promise<Upstream>;
  /**
   * Validates one request against the cached schema, then sends it to the upstream with its headers.
   *
   * @param id - The upstream's id or name.
   * @param request - The request.
   * @returns The upstream's response body, or a body with `errors` when validation refused it or the upstream
   * could not be reached. It never throws for those, so the proxy can answer as a GraphQL server would.
   * @throws NOT_FOUND when there is no such upstream.
   */
  execute(id: string, request: GraphQLRequest): Promise<GraphQLResponseBody>;
  /**
   * Validates one subscription against the cached schema, then opens it on the upstream over SSE with its headers.
   *
   * @param id - The upstream's id or name.
   * @param request - The subscription.
   * @param options - What ends the stream early, and the largest event read.
   * @returns The open stream, or the refusal when validation refused it or the upstream would not stream. Like
   * `execute`, it does not throw for those.
   * @throws NOT_FOUND when there is no such upstream.
   */
  subscribe(id: string, request: GraphQLRequest, options: SubscribeOptions): Promise<UpstreamStream>;
}

/** What `UpstreamService.subscribe` takes besides the request. */
export interface SubscribeOptions {
  /** Aborting it closes the upstream connection. */
  signal: AbortSignal;
  /** The largest event read; a longer one ends the stream with an error. */
  maxEventBytes: number;
}

/**
 * A subscription the upstream is streaming. `events` yields each execution result and returns when the upstream
 * completes. It throws UPSTREAM_FAILED when the upstream drops the connection without completing, sends an event over
 * the limit, or `signal` aborts.
 */
export interface OpenStream {
  isOpen: true;
  events: AsyncIterable<GraphQLResponseBody>;
}

/** A subscription refused before any stream opened. */
export interface RefusedStream {
  isOpen: false;
  /** The errors, as a GraphQL server answers them. */
  body: GraphQLResponseBody;
}

/** What opening a subscription gives. */
export type UpstreamStream = OpenStream | RefusedStream;

/** A module's status. */
export const ModuleStatus = {
  Ready: 'READY',
  Failed: 'FAILED',
} as const;
export type ModuleStatus = (typeof ModuleStatus)[keyof typeof ModuleStatus];

/** One upstream a module reads, and what its source calls it. */
export interface ModuleUpstream {
  upstreamId: string;
  /** What `gql.from('<alias>')` in the module's source calls it. Unique within the module. */
  alias: string;
}

/**
 * How a save names one upstream: by id or name, when the source calls it by its name, or with the alias the source
 * calls it by.
 */
export type ModuleUpstreamInput = string | { upstream: string; alias?: string | undefined };

/** A stored module. */
export interface ModuleRecord {
  id: string;
  /** Lower-case words joined by dashes; unique. A save without an id finds the module by it. */
  slug: string;
  name: string;
  description: string;
  /** The upstreams it reads, in order: the first is the default, which a plain `gql` document goes to. */
  upstreams: ModuleUpstream[];
  source: string;
  compiled: string | null;
  status: ModuleStatus;
  errors: StoredCompileError[];
  version: number;
  updatedAt: Date;
}

/** What saving a module takes. */
export interface SaveModuleInput {
  /** The module to update. Left out, the slug finds it, or a new one is made. */
  id?: string;
  /**
   * The module's slug. Without an id, the module with this slug is updated, or one is made with it. With an id, it
   * must be that module's slug. Left out of a new module, it is made from the name.
   */
  slug?: string;
  name: string;
  description?: string;
  /** The upstreams it reads, in order: the first is the default. At least one, none twice, no alias twice. */
  upstreams: ModuleUpstreamInput[];
  source: string;
}

/** What a save hands back: the stored module and the compile that ran on it. */
export interface SavedModule {
  module: ModuleRecord;
  compile: CompileResult;
}

/** The modules, compiled on every save. */
export interface ModuleService {
  list(): Promise<ModuleRecord[]>;
  find(id: string): Promise<ModuleRecord | null>;
  /**
   * Compiles and stores a module. A source that fails to compile is stored too, with its errors and no code.
   *
   * @throws NOT_FOUND for an unknown id or upstream, BAD_USER_INPUT for an empty name, a bad slug or one that is not
   * the id's, no upstreams, one listed twice, a bad or repeated alias, or a source over the limit.
   */
  save(input: SaveModuleInput): Promise<SavedModule>;
  /** @returns False when there was no such module. */
  remove(id: string): Promise<boolean>;
  /**
   * Compiles a source without storing it, against its upstreams' schemas.
   *
   * @param upstreams - By id or name, with their aliases, in order: the first is the default.
   * @param source - The TSX.
   * @throws As `save` does for the upstreams and the source.
   */
  check(upstreams: ModuleUpstreamInput[], source: string): Promise<CompileResult>;
  /**
   * Compiles every module that reads an upstream (in any position) again against its upstreams' schemas as they are
   * now, under the aliases it was saved with, storing the ones whose status or errors changed. Each of those goes up a version, since its compiled code may
   * have changed with it.
   *
   * @param upstream - The upstream's id or name.
   * @returns How many modules changed; 0 for an unknown upstream.
   */
  recheck(upstream: string): Promise<number>;
}

/** A module placed on a page. */
export interface PageItem {
  id: string;
  moduleId: string;
  columnSpan: number;
  fullWidth: boolean;
}

/** How a page shows its modules. */
export const PageLayout = {
  /** Side by side in a grid, each at its own width. */
  Grid: 'grid',
  /** One at a time, a tab each, full width, in the items' order. */
  Tabs: 'tabs',
} as const;
export type PageLayout = (typeof PageLayout)[keyof typeof PageLayout];

/** A page of modules. */
export interface Page {
  slug: string;
  title: string;
  layout: PageLayout;
  items: PageItem[];
}

/** What saving a page takes. */
export interface SavePageInput {
  /** Lower-case letters and digits joined by dashes. Left out, the slug is made from the title. */
  slug?: string;
  title: string;
  /** Left out, an existing page keeps its layout and a new one is a grid. */
  layout?: PageLayout;
}

/** What placing a module on a page takes. */
export interface AddItemInput {
  pageSlug: string;
  /** The module's id or slug. */
  moduleId: string;
  /** Left out: the layout's width for a new item. */
  columnSpan?: number;
  fullWidth?: boolean;
}

/** The slug of the page every instance has. */
export const HOME_SLUG = 'home';

/** The pages and what is placed on them. */
export interface PageService {
  /** Every page, Home first. */
  list(): Promise<Page[]>;
  find(slug: string): Promise<Page | null>;
  add(title: string): Promise<Page>;
  /**
   * Adds or retitles the page with a slug, and sets its layout when given, so saving the same input again changes
   * nothing.
   *
   * @param input - The title, the slug and the layout. Without a slug it adds a page, as `add` does.
   * @returns The page.
   * @throws BAD_USER_INPUT for a bad title or slug.
   */
  save(input: SavePageInput): Promise<Page>;
  /** @throws BAD_USER_INPUT for Home. @returns False when there was no such page. */
  remove(slug: string): Promise<boolean>;
  /** Places a module last on a page. @throws NOT_FOUND for an unknown page or module, BAD_USER_INPUT for a bad width. */
  addItem(input: AddItemInput): Promise<Page>;
  updateItem(input: { id: string; columnSpan: number; fullWidth: boolean }): Promise<Page>;
  moveItem(id: string, offset: number): Promise<Page>;
  removeItem(id: string): Promise<Page>;
}

/** One cubeui component an agent may import. */
export interface CatalogComponent {
  /** The import specifier, `@/components/card-layout`. */
  importPath: string;
  /** The names the file exports. */
  exports: string[];
  /** One line on what it is for, from the registry. Empty when the registry has none. */
  description: string;
}

/** The components modules may use, and their documentation. */
export interface ComponentCatalog {
  list(): Promise<CatalogComponent[]>;
  /**
   * The documentation for one component or topic.
   *
   * @param name - A component name (`CardLayout`), an import path or a registry name (`card-layout`).
   * @returns Markdown, or null when nothing matches.
   */
  docs(name: string): Promise<string | null>;
}

/** Some of the upstreams, composed with their own concepts into one API. */
export interface Graph {
  id: string;
  /** A slug: it is in the graph's endpoint, and modules name the graph by it. */
  name: string;
  /** The upstreams in it. One upstream may be in several graphs. */
  upstreamIds: string[];
  createdAt: Date;
}

/** What adding or changing a graph takes. */
export interface GraphInput {
  name: string;
  /** The upstreams in it, by id or name. */
  upstreams: readonly string[];
}

/** What happened to a graph. */
export const GraphChange = {
  Added: 'added',
  Updated: 'updated',
  Removed: 'removed',
} as const;
export type GraphChange = (typeof GraphChange)[keyof typeof GraphChange];

/** One change to a graph, told to whoever follows them once the write is done. */
export interface GraphEvent {
  change: GraphChange;
  id: string;
  /** Its name now. */
  name: string;
  /** Its name before the change: differs from `name` only when an update renamed it. */
  previousName: string;
}

/** The graphs people group upstreams in. */
export interface GraphService {
  /** Every graph, oldest first. */
  list(): Promise<Graph[]>;
  /**
   * Finds one graph.
   *
   * @param idOrName - Its id or its name.
   * @returns The graph, or null.
   */
  find(idOrName: string): Promise<Graph | null>;
  /**
   * Finds the graph a caller means.
   *
   * @param [idOrName] - Its id or its name. Left out, the only graph there is.
   * @returns The graph.
   * @throws NOT_FOUND for an unknown one, BAD_USER_INPUT when it is left out and there is not exactly one graph.
   */
  resolve(idOrName?: string): Promise<Graph>;
  /** @throws BAD_USER_INPUT for a bad name, NOT_FOUND for an unknown upstream, CONFLICT for a name in use. */
  add(input: GraphInput): Promise<Graph>;
  /** Replaces a graph's name and upstreams. @throws As `add`, and NOT_FOUND. */
  update(id: string, input: GraphInput): Promise<Graph>;
  /**
   * Adds the graph with this name, or replaces the upstreams of the one that has it.
   *
   * @param input - The name, which says which graph, and its upstreams by id or name.
   * @returns The graph.
   * @throws As `add`.
   */
  save(input: GraphInput): Promise<Graph>;
  /**
   * Deletes a graph with its concepts, proposals and wiring. Its upstreams stay.
   *
   * @returns False when there was no such graph.
   * @throws CONFLICT while modules are written against it.
   */
  remove(id: string): Promise<boolean>;
}

/** A stored concept, checked against its members' schemas as they are now. */
export interface ConceptRecord {
  id: string;
  graphId: string;
  name: string;
  /** The definition as it was submitted. */
  definition: unknown;
  /** The parsed definition, or null when it no longer parses. */
  concept: Concept | null;
  /** What stops it being served now: empty when it can be. */
  problems: ConceptProblem[];
  createdAt: Date;
  updatedAt: Date;
}

/** The concepts the graphs serve, stored as data. */
export interface ConceptService {
  /**
   * Every concept, by name, the broken ones included.
   *
   * @param [graphId] - Only this graph's.
   */
  list(graphId?: string): Promise<ConceptRecord[]>;
  /**
   * Finds one concept.
   *
   * @param idOrName - Its id or its name.
   * @param [graphId] - The graph to look in. Left out, every graph.
   * @returns The concept with its current problems, or null.
   * @throws BAD_USER_INPUT for a name several graphs have, when no graph is given.
   */
  find(idOrName: string, graphId?: string): Promise<ConceptRecord | null>;
  /**
   * Stores a concept in a graph, replacing the one with the same name there.
   *
   * @param graphId - The graph.
   * @param definition - The concept, as JSON.
   * @returns The stored concept, with no problems.
   * @throws BAD_USER_INPUT with `extensions.problems` (ConceptProblem[]) when it does not parse or does not fit its
   * members' schemas, including members that are not in the graph or have no cached schema.
   */
  save(graphId: string, definition: unknown): Promise<ConceptRecord>;
  /** @returns False when there was no such concept. */
  remove(id: string): Promise<boolean>;
}

/** Where a concept proposal is: waiting for a person, or decided. */
export const ProposalStatus = {
  Pending: 'pending',
  /** Saved as a concept. */
  Accepted: 'accepted',
  Rejected: 'rejected',
} as const;
export type ProposalStatus = (typeof ProposalStatus)[keyof typeof ProposalStatus];

/** Who drafted a concept proposal. */
export const ProposalSource = {
  /** Symphony's proposer, from the upstreams' schemas. */
  Generated: 'generated',
  /** An agent, over MCP. */
  Agent: 'agent',
  /** A person, in the web app. */
  User: 'user',
} as const;
export type ProposalSource = (typeof ProposalSource)[keyof typeof ProposalSource];

/** A concept the proposer drafted, with its reasons and what the concept validator says of it. */
export interface ProposedConcept extends ConceptDraft {
  /** What stops it being saved as it is: empty when it could be. */
  problems: ConceptProblem[];
}

/** What proposing found: drafts, and candidates that are not ready to be concepts. */
export interface ConceptProposalsFound {
  drafts: ProposedConcept[];
  notReady: NotReadyConcept[];
}

/** A stored concept proposal. */
export interface ConceptProposalRecord {
  id: string;
  /** The graph accepting it saves the concept in. */
  graphId: string;
  /** The definition's name, or empty when it has none. */
  name: string;
  /** The definition as it was submitted. */
  definition: unknown;
  status: ProposalStatus;
  source: ProposalSource;
  /** What its last submit found: empty when it can be accepted. */
  problems: ConceptProblem[];
  note: string | null;
  /** Why it was rejected. */
  reason: string | null;
  /** The concept accepting it saved; null until then, or once that concept is removed. */
  conceptId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** What submitting a concept proposal takes. */
export interface SubmitProposalInput {
  /** The graph it is for, by id or name. Left out, a revised proposal keeps its own, and a new one is for the only graph. */
  graph?: string;
  /** The concept, as JSON. */
  definition: unknown;
  /** A pending proposal's id, to revise it. Left out to make a new one. */
  id?: string;
  source: ProposalSource;
  note?: string;
}

/** Concepts drafted from the upstreams and proposed by agents and people; a person accepts them as concepts. */
export interface ConceptProposalService {
  /**
   * Drafts concepts from the upstreams' cached schemas, without storing anything.
   *
   * @param [options] - Which upstreams to draft from.
   * @param [options.graphId] - Only this graph's upstreams; every upstream when left out.
   * @param [options.upstreams] - Only these upstreams' names; every one with a cached schema when left out.
   * @throws NOT_FOUND for a name that is no such upstream, BAD_USER_INPUT for one with no cached schema.
   */
  propose(options?: { graphId?: string; upstreams?: readonly string[] }): Promise<ConceptProposalsFound>;
  /** Every proposal, newest first, or only those with one status, or in one graph. */
  list(filter?: { status?: ProposalStatus; graphId?: string }): Promise<ConceptProposalRecord[]>;
  find(id: string): Promise<ConceptProposalRecord | null>;
  /**
   * Checks a definition and stores it as a pending proposal, problems and all.
   *
   * @throws NOT_FOUND for an unknown id or graph, CONFLICT when that proposal is no longer pending, BAD_USER_INPUT when
   * the graph has to be named.
   */
  submit(input: SubmitProposalInput): Promise<ConceptProposalRecord>;
  /**
   * Saves a pending proposal as a concept, which recomposes its graph, and marks it accepted.
   *
   * @throws NOT_FOUND, CONFLICT when it is not pending, BAD_USER_INPUT with `extensions.problems` when the concept
   * service refuses it.
   */
  accept(id: string): Promise<ConceptProposalRecord>;
  /**
   * Marks a pending proposal rejected.
   *
   * @throws NOT_FOUND, CONFLICT when it is not pending.
   */
  reject(id: string, reason?: string): Promise<ConceptProposalRecord>;
}

/** Which API is meant: a graph's id, or null for the unified API. */
export type GraphScope = string | null;

/** Something a graph or the unified API is composed from changed: a concept or a wiring override. */
export interface SourcesChange {
  scope: GraphScope;
  /** For the log, e.g. `concept Team saved`. */
  reason: string;
}

/** The wiring every source is composed with, and what kept some of it from being generated. */
export interface WiringState {
  wiring: EffectiveWiring[];
  problems: WiringProblem[];
  /** Every field of a merged type that more than one source provides, and which source serves it. */
  conflicts: FieldConflict[];
}

/** The generated wiring of each graph and of the unified API, with users' overrides applied. */
export interface WiringService {
  /** The effective wiring of every source in the scope that has any. */
  effective(scope: GraphScope): Promise<WiringState>;
  /**
   * One source's effective wiring.
   *
   * @param scope - The graph, or the unified API.
   * @param source - The name of an upstream, the concept subgraph, or (in the unified API) a graph.
   * @returns Its wiring, or null when nothing generates or overrides it.
   */
  find(scope: GraphScope, source: string): Promise<EffectiveWiring | null>;
  /**
   * Stores a source's override in the scope, replacing any earlier one.
   *
   * @param scope - The graph, or the unified API.
   * @param source - As in `find`.
   * @param override - The override, as JSON; its `upstream` may be left out.
   * @returns The source's effective wiring.
   * @throws NOT_FOUND for a source the scope does not have, BAD_USER_INPUT for an override of the wrong shape.
   */
  setOverride(scope: GraphScope, source: string, override: unknown): Promise<EffectiveWiring>;
  /** @returns False when the source had no override in the scope. */
  clearOverride(scope: GraphScope, source: string): Promise<boolean>;
}

/** Where a graph, or the unified API, is. */
export const UnifiedState = {
  /** No composition has finished yet. */
  Starting: 'starting',
  /** A supergraph is being served. A later failure leaves it serving, with `lastError` set. */
  Ready: 'ready',
  /** Nothing is served: every composition so far failed. */
  Failed: 'failed',
} as const;
export type UnifiedState = (typeof UnifiedState)[keyof typeof UnifiedState];

/** Which part of a graph or the unified API a problem is about. */
export const UnifiedProblemKind = {
  Concept: 'concept',
  Wiring: 'wiring',
  /** A source was left out, e.g. its header secret is not set. */
  Source: 'source',
} as const;
export type UnifiedProblemKind = (typeof UnifiedProblemKind)[keyof typeof UnifiedProblemKind];

/** Something left out of the served supergraph, or wrong with what is in it. */
export interface UnifiedProblem {
  kind: UnifiedProblemKind;
  /** The upstream (or concept subgraph) it is about, when one. */
  source: string | null;
  concept: string | null;
  /** The member document's operation, for a concept problem placed in one. */
  operation: string | null;
  message: string;
  line: number | null;
  column: number | null;
}

/** The last composition that failed. */
export interface UnifiedError {
  message: string;
  /** The composer's reasons; empty when the failure came before composing. */
  issues: CompositionIssue[];
  at: Date;
}

/** One source of the served supergraph. */
export interface UnifiedSource {
  /** The name of the upstream, the concept subgraph or (in the unified API) the graph. */
  name: string;
  kind: Source['kind'];
}

/** What a graph or the unified API serves, and how its last compositions went. */
export interface UnifiedStatus {
  state: UnifiedState;
  /** When the served supergraph was composed; null before the first success. */
  composedAt: Date | null;
  /** The served supergraph's sources. */
  sources: UnifiedSource[];
  /** As of the last composition attempt. */
  problems: UnifiedProblem[];
  /** Field conflicts the gateway resolves by priority or not at all (isWarned), as of the last attempt. */
  warnings: FieldConflict[];
  /** Null once a composition succeeds. */
  lastError: UnifiedError | null;
}

/** The served graphs and the unified API, as the admin API sees them. */
export interface UnifiedService {
  /**
   * How one of them is doing.
   *
   * @param scope - The graph, or the unified API.
   * @returns Its status: starting for a graph that is not served yet.
   */
  status(scope: GraphScope): UnifiedStatus;
}

/** Everything a request can reach. */
/** Where a GraphQL API found on the LAN stands, as an upstream. */
export const DiscoveredUpstreamState = {
  /** Not added yet, and nothing has to be supplied first. */
  New: 'NEW',
  /** Not added yet; it needs a header only the operator can give, such as a token. */
  NeedsToken: 'NEEDS_TOKEN',
  /** Added, and still on the network. */
  Linked: 'LINKED',
  /** It said goodbye, or its document stopped listing it. An upstream added from it is kept. */
  Offline: 'OFFLINE',
} as const;
export type DiscoveredUpstreamState = (typeof DiscoveredUpstreamState)[keyof typeof DiscoveredUpstreamState];

/** A GraphQL API found on the LAN, offered as an upstream. */
export interface DiscoveredUpstream {
  /** Unique on the network: `<mDNS instance>/<service name>`. */
  key: string;
  /** The service's reverse-DNS name, e.g. `io.github.cubicecho.ethos.nas/api`. */
  serviceName: string;
  title: string | null;
  description: string | null;
  /** The GraphQL endpoint. */
  url: string;
  /** Headers the API says a client must send, e.g. `Authorization`. */
  requiredHeaders: string[];
  /** The mDNS instance that advertised it, e.g. `Ethos on nas`. */
  host: string;
  state: DiscoveredUpstreamState;
  /** The upstream added from it, or null. */
  upstreamId: string | null;
}

/** What adding a discovered API as an upstream takes; its URL comes from the network. */
export interface AddDiscoveredUpstreamInput {
  key: string;
  name: string;
  headers: HeaderInput[];
}

/** GraphQL APIs found on the LAN over mDNS, and adding them as upstreams. */
export interface LanUpstreamService {
  /** Whether the LAN is being watched (`LAN_DISCOVER`). */
  enabled(): boolean;
  /** Every API found since boot, with where it stands. */
  list(): Promise<DiscoveredUpstream[]>;
  /**
   * Adds a found API as an upstream, recording where it came from.
   *
   * @throws NOT_FOUND for an unknown key, BAD_USER_INPUT when it is offline, already added, or a required header is
   * missing, and whatever `UpstreamService.add` throws.
   */
  add(input: AddDiscoveredUpstreamInput): Promise<Upstream>;
}

/** An installed package. */
export interface PackageRecord {
  id: string;
  name: string;
  version: string;
  description: string;
  /** Where it was installed from, as given. */
  source: string;
  /** The ref asked for; null for a local directory. */
  ref: string | null;
  /** The commit it resolved to; null for a local directory. */
  commit: string | null;
  manifest: Manifest;
  /** Each slot's bound upstream id, by slot key. */
  bindings: Record<string, string>;
  createdAt: Date;
  updatedAt: Date;
}

/** The package a row is written for. Only a package install passes one; any other write leaves a row's owner as it is. */
export interface PackageOwner {
  /** The package's id. */
  packageId: string;
  /** The row's key in the package's manifest. */
  packageKey: string;
}

/** What planning or installing a package takes. */
export interface PackageSourceInput {
  /** `file:<dir>`, a github.com URL or `github:<owner>/<repo>[/<path>]@<ref>`; to plan, also an installed package's name. */
  source: string;
  /** A branch, tag or commit, over any the source names. */
  ref?: string | null;
  /** Slot key to an upstream id or name. A slot left out keeps its binding, or binds to an upstream its suggestion names. */
  bindings?: Readonly<Record<string, string>>;
}

/** What an install or update did. */
export interface AppliedPackage {
  package: PackageRecord;
  /** The plan it applied. */
  plan: PackagePlan;
}

/** Installs, updates and removes packages, and exports what was built here as one. */
export interface PackageService {
  /** Every installed package, by name. */
  list(): Promise<PackageRecord[]>;
  find(name: string): Promise<PackageRecord | null>;
  /**
   * Fetches a package and works out what installing it would do, without writing anything.
   *
   * @throws BAD_USER_INPUT for a bad source or package, UPSTREAM_FAILED when GitHub can't be reached.
   */
  plan(input: PackageSourceInput): Promise<PackagePlan>;
  /**
   * Installs a package, or updates the installed one with its name.
   *
   * @throws As `plan`, and BAD_USER_INPUT with `extensions.problems` (string[]) when the plan has problems.
   */
  install(input: PackageSourceInput): Promise<AppliedPackage>;
  /**
   * Updates an installed package from where it was installed, at its ref or a new one.
   *
   * @throws NOT_FOUND, and as `install`.
   */
  update(input: {
    name: string;
    ref?: string | null;
    bindings?: Readonly<Record<string, string>>;
  }): Promise<AppliedPackage>;
  /**
   * Removes a package and everything it made.
   *
   * @returns False when there was no such package.
   * @throws CONFLICT while modules from outside it are written against one of its graphs.
   */
  uninstall(name: string): Promise<boolean>;
  /**
   * Exports modules, concepts and pages as a package.
   *
   * @throws NOT_FOUND, BAD_USER_INPUT.
   */
  export(input: ExportInput): Promise<ExportedPackage>;
}

export interface Services {
  upstreams: UpstreamService;
  lanUpstreams: LanUpstreamService;
  modules: ModuleService;
  pages: PageService;
  catalog: ComponentCatalog;
  graphs: GraphService;
  concepts: ConceptService;
  conceptProposals: ConceptProposalService;
  wiring: WiringService;
  unified: UnifiedService;
  packages: PackageService;
}
