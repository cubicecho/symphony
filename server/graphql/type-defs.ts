/** Symphony's admin API, which the web app uses. Agents use /mcp instead. */
export const TYPE_DEFS = /* GraphQL */ `
  "Any JSON value."
  scalar JSON

  "A header Symphony sends with every request to an upstream. The value may hold \${env:SYMPHONY_UPSTREAM_…} references."
  type Header {
    name: String!
    "As written: a reference is shown as the reference, never as what it resolves to. Empty for a secret header."
    value: String!
    "Sealed at rest with SYMPHONY_SECRET_KEY; its value is never served."
    secret: Boolean!
    "Whether it has a value. For a secret header, the only thing served about it."
    valueSet: Boolean!
  }

  input HeaderInput {
    name: String!
    "For a secret header: the secret, sealed before it is stored. Left out, null or empty, an update keeps the secret stored under this name, unless it moves the upstream (its URL or spec URL) to another origin: scheme, host or port. Then each secret must be given again, or the update is refused."
    value: String
    "Seal the value at rest and never serve it. Needs SYMPHONY_SECRET_KEY on the server."
    secret: Boolean
  }

  "The last introspection of an upstream."
  type UpstreamSchema {
    "The schema printed as SDL."
    sdl: String!
    "sha256 of the SDL."
    hash: String!
    typeCount: Int!
    "ISO 8601."
    fetchedAt: String!
  }

  "What an upstream's API speaks."
  enum UpstreamKind {
    "A GraphQL API, introspected at its URL."
    GRAPHQL
    "A REST API described by an OpenAPI 3 document at its spec URL; its URL is the base its calls go to."
    OPENAPI
  }

  "An API Symphony wraps: GraphQL, or REST described by OpenAPI."
  type Upstream {
    id: ID!
    name: String!
    kind: UpstreamKind!
    "A GraphQL endpoint, or a REST API's base URL."
    url: String!
    "Where an OpenAPI upstream's document is fetched from. Null for a GraphQL upstream."
    specUrl: String
    headers: [Header!]!
    "Null until the first refresh succeeds."
    schema: UpstreamSchema
    "Where the browser sends this upstream's queries."
    proxyPath: String!
    "True for the built-in unified API (named unified) and the graphs: the schema is the composed one, and it can't be edited, refreshed or deleted here."
    builtIn: Boolean!
    "The LAN discovery key it was added from, while it follows that API's URL. Null for one added by hand, or once its URL was changed by hand."
    discoveredKey: String
  }

  "Where a GraphQL API found on the LAN stands, as an upstream."
  enum DiscoveredUpstreamState {
    "Not added yet, and nothing has to be supplied first."
    NEW
    "Not added yet; it needs a header only the operator can give, such as a token."
    NEEDS_TOKEN
    "Added, and still on the network."
    LINKED
    "It left the network. An upstream added from it is kept."
    OFFLINE
  }

  "A GraphQL API another machine advertises on the LAN (_graphql._tcp), offered as an upstream."
  type DiscoveredUpstream {
    "Unique on the network: <mDNS instance>/<service name>."
    key: ID!
    "The service's reverse-DNS name."
    serviceName: String!
    title: String
    description: String
    "The GraphQL endpoint."
    url: String!
    "Headers the API says a client must send. Their values are never advertised."
    requiredHeaders: [String!]!
    "The mDNS instance that advertised it."
    host: String!
    state: DiscoveredUpstreamState!
    "The upstream added from it, or null."
    upstream: Upstream
  }

  "LAN discovery: whether it is on, and what it has found since boot."
  type LanDiscovery {
    "False unless the server runs with LAN_DISCOVER=true."
    enabled: Boolean!
    upstreams: [DiscoveredUpstream!]!
  }

  input AddDiscoveredUpstreamInput {
    key: ID!
    name: String!
    "Every required header needs a value."
    headers: [HeaderInput!]!
  }

  input AddUpstreamInput {
    name: String!
    "Defaults to GRAPHQL."
    kind: UpstreamKind
    url: String!
    "Required for an OPENAPI upstream; left out for a GRAPHQL one."
    specUrl: String
    headers: [HeaderInput!]!
  }

  input SaveUpstreamInput {
    "Says which upstream: the one with this name is updated, or a new one is added."
    name: String!
    "Left out: GRAPHQL for a new upstream, the stored kind for an existing one."
    kind: UpstreamKind
    url: String!
    "Required for an OPENAPI upstream; left out for a GRAPHQL one."
    specUrl: String
    headers: [HeaderInput!]!
  }

  input UpdateUpstreamInput {
    id: ID!
    name: String!
    "Left out, the upstream keeps its kind."
    kind: UpstreamKind
    url: String!
    "Required for an OPENAPI upstream; left out for a GRAPHQL one."
    specUrl: String
    headers: [HeaderInput!]!
  }

  "Which step of a compile found a problem."
  enum CompileStage {
    SOURCE
    IMPORTS
    GRAPHQL
    ROUTES
    TRANSFORM
  }

  "One problem in a module's source. Lines and columns count from 1."
  type CompileError {
    stage: CompileStage!
    message: String!
    line: Int
    column: Int
  }

  enum ModuleStatus {
    "The last save compiled: codeUrl serves it."
    READY
    "The last save had errors. Pages keep showing nothing for it until it compiles."
    FAILED
  }

  "One upstream a module reads, and the alias its source calls it by."
  type ModuleUpstream {
    "What gql.from('<alias>') in the module's source calls the upstream. Unique within the module."
    alias: String!
    upstream: Upstream!
  }

  "A UI module: one TSX file over one or more upstreams."
  type Module {
    id: ID!
    "Lower-case words joined by dashes; unique. A save without an id updates the module with its slug."
    slug: String!
    name: String!
    description: String!
    "The upstreams it reads, in order. The first is the default: a plain gql document goes to it, and gql.from('<alias>') to another."
    upstreams: [Upstream!]!
    "The same upstreams, in the same order, each with the alias the module's source calls it by."
    aliases: [ModuleUpstream!]!
    source: String!
    status: ModuleStatus!
    errors: [CompileError!]!
    version: Int!
    "Where the browser loads the compiled code. Null while it does not compile."
    codeUrl: String
    "ISO 8601."
    updatedAt: String!
  }

  "One upstream a saved module reads."
  input ModuleUpstreamInput {
    "The upstream's id or name."
    upstream: ID!
    "What gql.from('<alias>') in the source calls it, written as an upstream's name is. Left out, its name."
    alias: String
  }

  input SaveModuleInput {
    "The module to update. Left out, the slug finds it, or a new module is made."
    id: ID
    "Lower-case words joined by dashes. Without an id, the module with this slug is updated or made. With one, it must be that module's slug."
    slug: String
    name: String!
    description: String
    "The upstreams it reads, by id or name, in order: the first is the default. Each is called by its name. Pass this or upstreams."
    upstreamIds: [ID!]
    "The upstreams it reads, in order, each with the alias its source calls it by: the first is the default. At least one, none twice, no alias twice. Pass this or upstreamIds."
    upstreams: [ModuleUpstreamInput!]
    source: String!
  }

  "A module placed on a page."
  type Item {
    id: ID!
    module: Module!
    columnSpan: Int!
    fullWidth: Boolean!
  }

  "How a page shows its modules."
  enum PageLayout {
    "Side by side in a grid, each at its own width."
    GRID
    "One at a time, a tab each, full width, in the items' order. The open tab is in the URL."
    TABS
  }

  type Page {
    slug: String!
    title: String!
    layout: PageLayout!
    items: [Item!]!
  }

  input AddPageInput {
    title: String!
  }

  input SavePageInput {
    "Lower-case letters and digits joined by dashes. The page with this slug is retitled, or added. Left out, a new page gets a slug made from its title."
    slug: String
    title: String!
    "Left out, an existing page keeps its layout and a new one is GRID."
    layout: PageLayout
  }

  input AddItemInput {
    pageSlug: String!
    "The module's id or slug."
    moduleId: ID!
    columnSpan: Int
    fullWidth: Boolean
  }

  input UpdateItemInput {
    id: ID!
    columnSpan: Int!
    fullWidth: Boolean!
  }

  "What the server was started with that the web app adapts to."
  type ServerStatus {
    "Whether a header can be marked secret: false while SYMPHONY_SECRET_KEY is unset or shorter than secretKeyMinChars."
    secretsAvailable: Boolean!
    "The shortest SYMPHONY_SECRET_KEY the server takes."
    secretKeyMinChars: Int!
  }

  "Numbers the web forms check against."
  type Limits {
    columns: Int!
    maxColumns: Int!
    newItemColumns: Int!
    maxSourceChars: Int!
  }

  "One problem with a concept, placed in the member document it is about when it has a place. Lines count from 1."
  type ConceptProblem {
    concept: String!
    "The member's upstream name; null for a problem with the concept as a whole."
    member: String
    "Which member document: fetch, create, update, delete or list."
    operation: String
    message: String!
    line: Int
    column: Int
  }

  "A field of a merged type that more than one source provides. Warnings never stop anything being served."
  type FieldConflictWarning {
    "The concept whose type it is; null for a type only wiring overrides merge."
    concept: String
    type: String!
    field: String!
    "Every source that provides it: upstream names, or symphony_concepts."
    sources: [String!]!
    "The member the concept's priority picks for this field; null when none is set."
    priority: String
    "The source it is served from; null when the gateway picks one."
    servedBy: String
    message: String!
  }

  "Some of the upstreams, composed with their own concepts into one API. Modules can be written against it by name."
  type Graph {
    id: ID!
    "A slug: lowercase letters, digits and dashes."
    name: String!
    "Where it is served."
    endpoint: String!
    "The upstreams in it. One upstream may be in several graphs; one in any graph reaches the unified API through it."
    upstreams: [Upstream!]!
    status: UnifiedStatus!
    "ISO 8601."
    createdAt: String!
  }

  input GraphInput {
    name: String!
    upstreamIds: [ID!]!
  }

  input SaveGraphInput {
    "Says which graph: the one with this name is updated, or a new one is added."
    name: String!
    "The upstreams in it, by id or name. They replace the ones it had."
    upstreams: [String!]!
  }

  "One entity read and written across several upstreams of a graph, stored as data and served by the graph."
  type Concept {
    id: ID!
    graph: Graph!
    name: String!
    "The definition as it was saved."
    definition: JSON!
    "True when it has no problems, so its graph serves it."
    servable: Boolean!
    "Checked against the members' schemas as they are now: an upstream change can break a saved concept."
    problems: [ConceptProblem!]!
    "Fields of its type that several sources provide and no definition default settles: set priority to pick one."
    warnings: [FieldConflictWarning!]!
    "ISO 8601."
    createdAt: String!
    "ISO 8601."
    updatedAt: String!
  }

  "How the gateway fetches an entity from a source by key, through one of its root fields."
  type MergeKey {
    "The unified type name, after renames."
    type: String!
    keyField: String!
    lookupField: String!
    "The lookup field's argument that takes the key, when it is not named like keyField. A dotted path (where.id.eq) puts the key inside the argument's input object."
    keyArg: String
  }

  "One rename: a source's type name, or a SourceType.field coordinate, to its unified name."
  type Rename {
    from: String!
    to: String!
  }

  type WiringRenames {
    types: [Rename!]!
    fields: [Rename!]!
  }

  "Renames and merge keys for one source."
  type Wiring {
    source: String!
    renames: WiringRenames!
    mergeKeys: [MergeKey!]!
  }

  enum WiringOrigin {
    GENERATED
    OVERRIDE
  }

  "Where one effective wiring entry came from. Entries are named type:<Source>, field:<Source.field> and key:<Type>."
  type WiringEntryOrigin {
    entry: String!
    origin: WiringOrigin!
  }

  "A source's wiring as a graph, or the unified API, composes it: the generated wiring with the user's override applied."
  type SourceWiring {
    "An upstream's name, symphony_concepts for the concept subgraph, or (in the unified API) a graph's name."
    source: String!
    renames: WiringRenames!
    mergeKeys: [MergeKey!]!
    "Null when nothing generates wiring for this source."
    generated: Wiring
    "The stored override as JSON; null when the source has none."
    override: JSON
    origins: [WiringEntryOrigin!]!
  }

  enum UnifiedState {
    "No composition has finished yet."
    STARTING
    "A supergraph is being served. A later failed composition leaves it serving, with lastError set."
    READY
    "Nothing is served: every composition so far failed."
    FAILED
  }

  enum UnifiedProblemKind {
    CONCEPT
    WIRING
    "A source was left out, e.g. a header secret it needs is not set."
    SOURCE
  }

  "Something left out of a graph or the unified API, or wrong with what is in it."
  type UnifiedProblem {
    kind: UnifiedProblemKind!
    "The upstream, or symphony_concepts, it is about."
    source: String
    concept: String
    operation: String
    message: String!
    line: Int
    column: Int
  }

  "One reason a composition failed."
  type CompositionIssue {
    message: String!
    "The composer's code, such as FIELD_TYPE_MISMATCH or SOURCE_LOAD_FAILED."
    code: String!
    "The source at fault, when one is."
    source: String
  }

  type UnifiedError {
    message: String!
    issues: [CompositionIssue!]!
    "ISO 8601."
    at: String!
  }

  type UnifiedSource {
    "The upstream's name, symphony_concepts, or (in the unified API) a graph's name."
    name: String!
    "graphql for an upstream, schema for the concept subgraph, graph for a graph."
    kind: String!
  }

  "How one composed API is doing: a graph, or the unified API."
  type UnifiedStatus {
    state: UnifiedState!
    "Where it is served."
    endpoint: String!
    "ISO 8601; null before the first successful composition."
    composedAt: String
    sources: [UnifiedSource!]!
    "As of the last composition attempt."
    problems: [UnifiedProblem!]!
    "Field conflicts, as of the last composition attempt."
    warnings: [FieldConflictWarning!]!
    "The last failed composition; null once one succeeds."
    lastError: UnifiedError
  }

  type Query {
    upstreams: [Upstream!]!
    upstream(id: ID!): Upstream
    modules: [Module!]!
    module(id: ID!): Module
    "Every page, Home first. Home exists from the first boot."
    pages: [Page!]!
    page(slug: String!): Page
    limits: Limits!
    serverStatus: ServerStatus!
    "Every graph, oldest first."
    graphs: [Graph!]!
    graph(idOrName: String!): Graph
    "Every concept, the ones that can't be served included, or only one graph's. graph is an id or a name, here and below."
    concepts(graph: String): [Concept!]!
    "Refused for a name several graphs have, when graph is left out."
    concept(idOrName: String!, graph: String): Concept
    "The effective wiring of every source that has any, in a graph, or in the unified API when graph is left out."
    sourceWiring(graph: String): [SourceWiring!]!
    "The unified API: every graph, and the upstreams in none, composed into one GraphQL endpoint."
    unifiedStatus: UnifiedStatus!
    lanDiscovery: LanDiscovery!
  }

  type Mutation {
    "Adds an upstream and introspects it. The upstream is kept even when introspection fails; refreshSchema tries again."
    addUpstream(input: AddUpstreamInput!): Upstream!
    updateUpstream(input: UpdateUpstreamInput!): Upstream!
    "Adds the upstream with this name, introspecting it, or updates the one that has it. A secret header left blank keeps its stored value."
    saveUpstream(input: SaveUpstreamInput!): Upstream!
    "Deletes an upstream with its modules, and their places on pages."
    deleteUpstream(id: ID!): Boolean!
    "Introspects the upstream again and replaces its cached schema."
    refreshSchema(id: ID!): Upstream!
    "Adds an API found on the LAN as an upstream, at the URL it advertises. It then follows that API if it moves."
    addDiscoveredUpstream(input: AddDiscoveredUpstreamInput!): Upstream!
    "Creates or replaces a module and compiles it. A module that fails to compile is still saved, with its errors."
    saveModule(input: SaveModuleInput!): Module!
    deleteModule(id: ID!): Boolean!
    addPage(input: AddPageInput!): Page!
    "Adds or retitles the page with the given slug; without one, adds a page as addPage does."
    savePage(input: SavePageInput!): Page!
    "Home can't be deleted."
    deletePage(slug: String!): Boolean!
    addItem(input: AddItemInput!): Page!
    updateItem(input: UpdateItemInput!): Page!
    "Moves an item one place earlier (-1) or later (1)."
    moveItem(id: ID!, offset: Int!): Page!
    removeItem(id: ID!): Page!
    addGraph(input: GraphInput!): Graph!
    updateGraph(id: ID!, input: GraphInput!): Graph!
    "Adds the graph with this name, or replaces the upstreams of the one that has it."
    saveGraph(input: SaveGraphInput!): Graph!
    "Deletes a graph with its concepts, proposals and wiring. Its upstreams stay. Refused while modules are written against it."
    deleteGraph(id: ID!): Boolean!
    "Stores a concept in a graph, replacing the one with the same name there. graph may be left out while there is only one. Refused with BAD_USER_INPUT and extensions.problems when it does not fit its members' schemas."
    saveConcept(definition: JSON!, graph: String): Concept!
    removeConcept(id: ID!): Boolean!
    "Stores a source's wiring override, replacing any earlier one, in a graph, or in the unified API when graph is left out. The override's upstream may be left out."
    setWiringOverride(source: String!, override: JSON!, graph: String): SourceWiring!
    clearWiringOverride(source: String!, graph: String): Boolean!
  }
`;
