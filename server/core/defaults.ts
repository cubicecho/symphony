/** How the server listens. */
export interface ServerSettings {
  /** Port to listen on. `PORT` overrides it. */
  port: number;
  /** Address to listen on. `HOST` overrides it. The LAN by default, so an agent on another machine can reach /mcp. */
  host: string;
  /** Express `trust proxy`. `TRUST_PROXY` overrides it. */
  trustProxy: boolean | number | string;
}

export const SERVER_DEFAULTS: Readonly<ServerSettings> = Object.freeze({
  port: 3000,
  host: '0.0.0.0',
  trustProxy: false,
});

/** How Symphony makes itself known to other machines (server/discovery/). */
export interface DiscoverySettings {
  /** Whether the host is announced on the LAN over mDNS (`_graphql._tcp` and `_mcp._tcp`). `LAN_ADVERTISE` overrides it. */
  lanAdvertise: boolean;
  /** Whether Symphony watches the LAN for GraphQL APIs (`_graphql._tcp`) to offer as upstreams. `LAN_DISCOVER` overrides it. */
  lanDiscover: boolean;
}

export const DISCOVERY_DEFAULTS: Readonly<DiscoverySettings> = Object.freeze({
  lanAdvertise: false,
  lanDiscover: false,
});

/** How the server leaves Postgres. Reaching it is the kit's `DATABASE_DEFAULTS`. */
export interface PoolSettings {
  /** How long running queries get at shutdown before they are cancelled, in seconds. */
  closeTimeoutSeconds: number;
}

export const POOL_DEFAULTS: Readonly<PoolSettings> = Object.freeze({
  closeTimeoutSeconds: 1,
});

/** How Symphony talks to a wrapped (upstream) GraphQL API. */
export interface UpstreamSettings {
  /** How long an introspection request may take, in milliseconds. */
  introspectionTimeoutMs: number;
  /**
   * How long one proxied query or mutation may take, in milliseconds. A subscription gets this long to start streaming;
   * once it streams, `SUBSCRIPTION_DEFAULTS.idleTimeoutSeconds` bounds it instead.
   */
  proxyTimeoutMs: number;
  /** Largest upstream response read, in bytes. */
  maxResponseBytes: number;
  /**
   * What a `${env:…}` header reference's variable name must start with. Narrower than `SYMPHONY_`, so no header can
   * name one of Symphony's own settings; those are refused by name as well (server/upstreams/secrets.ts).
   */
  secretEnvPrefix: string;
  /** Most redirects followed for one request. Only redirects within the request's origin are followed. */
  maxRedirects: number;
}

export const UPSTREAM_DEFAULTS: Readonly<UpstreamSettings> = Object.freeze({
  introspectionTimeoutMs: 15_000,
  proxyTimeoutMs: 30_000,
  maxResponseBytes: 5_000_000,
  secretEnvPrefix: 'SYMPHONY_UPSTREAM_',
  maxRedirects: 5,
});

/** Bounds on the subscription streams the proxy holds open (`POST /proxy/:upstreamId` with `accept: text/event-stream`). */
export interface SubscriptionSettings {
  /** Most streams open at once over every upstream. `SUBSCRIPTION_MAX_STREAMS` overrides it. */
  maxStreams: number;
  /** Most streams open at once to one upstream. `SUBSCRIPTION_MAX_STREAMS_PER_UPSTREAM` overrides it. */
  maxStreamsPerUpstream: number;
  /**
   * How long a stream may go without an event before it is closed, in seconds. A stream has no request timeout: this
   * is what frees one nobody follows any more. `SUBSCRIPTION_IDLE_TIMEOUT_SECONDS` overrides it.
   */
  idleTimeoutSeconds: number;
  /** Largest single event read from an upstream, in bytes. `SUBSCRIPTION_MAX_EVENT_BYTES` overrides it. */
  maxEventBytes: number;
  /** How often an open stream sends the browser a comment line, so proxies on the way don't close it, in seconds. */
  keepAliveSeconds: number;
  /** How long shutdown waits for open streams to end their responses before it cuts the connections, in milliseconds. */
  closeGraceMs: number;
}

export const SUBSCRIPTION_DEFAULTS: Readonly<SubscriptionSettings> = Object.freeze({
  maxStreams: 200,
  maxStreamsPerUpstream: 50,
  idleTimeoutSeconds: 300,
  maxEventBytes: 1_000_000,
  keepAliveSeconds: 15,
  closeGraceMs: 1_000,
});

/** Bounds on a submitted module. */
export interface ModuleSettings {
  /** Largest module source, in characters. */
  maxSourceChars: number;
  /** Most `gql` documents one module may hold. */
  maxDocuments: number;
  /** Longest module name, in characters. */
  maxNameChars: number;
  /** Most upstreams one module may read. */
  maxUpstreams: number;
  /** Longest module slug, in characters. */
  maxSlugChars: number;
}

export const MODULE_DEFAULTS: Readonly<ModuleSettings> = Object.freeze({
  maxSourceChars: 200_000,
  maxDocuments: 20,
  maxNameChars: 80,
  maxUpstreams: 8,
  maxSlugChars: 80,
});

/** How a page lays out its modules. */
export interface LayoutSettings {
  /** How many columns a page's grid has at full width. */
  columns: number;
  /** The widest an item can be set to, in columns. */
  maxColumns: number;
  /** How many columns a new item takes. */
  newItemColumns: number;
}

export const LAYOUT_DEFAULTS: Readonly<LayoutSettings> = Object.freeze({
  columns: 4,
  maxColumns: 8,
  newItemColumns: 2,
});

/** Bounds on what Symphony's MCP tools answer. The listing's own bounds are the kit's `MCP_DEFAULTS`. */
export interface McpAnswerSettings {
  /** Largest text one tool answer may hold, in characters. Longer answers are cut with a note saying how to narrow them. */
  maxAnswerChars: number;
  /** Most matches `search_schema` returns. */
  maxSearchResults: number;
}

export const MCP_ANSWER_DEFAULTS: Readonly<McpAnswerSettings> = Object.freeze({
  maxAnswerChars: 60_000,
  maxSearchResults: 40,
});

/** How the unified gateway composes its supergraph and swaps one for the next. */
export interface GatewaySettings {
  /** How long operations in flight at a swap get to finish on the old supergraph, in milliseconds. */
  swapDrainMs: number;
  /** How long a change waits for more before the supergraph is recomposed, so a burst composes once, in milliseconds. */
  recomposeDebounceMs: number;
}

export const GATEWAY_DEFAULTS: Readonly<GatewaySettings> = Object.freeze({
  swapDrainMs: 10_000,
  recomposeDebounceMs: 250,
});

/** What a graph may be. */
export interface GraphSettings {
  /** Longest name, in characters. */
  maxNameChars: number;
}

export const GRAPH_DEFAULTS: Readonly<GraphSettings> = Object.freeze({
  maxNameChars: 40,
});

/** How Symphony drafts concepts from the upstreams' cached schemas (concepts/propose.ts). */
export interface ProposalSettings {
  /** Shortest name, in characters, two type names may share once a prefix or suffix is removed, to count as one entity. */
  minSharedNameChars: number;
}

export const PROPOSAL_DEFAULTS: Readonly<ProposalSettings> = Object.freeze({
  minSharedNameChars: 3,
});

/** A concept's list query (concepts/engine.ts): each entity on a page costs one fetch from every member. */
export interface ConceptListSettings {
  /** Entities on a page when the query gives no `limit`. */
  defaultPageSize: number;
  /** Most entities one page may hold. */
  maxPageSize: number;
}

export const CONCEPT_LIST_DEFAULTS: Readonly<ConceptListSettings> = Object.freeze({
  defaultPageSize: 50,
  maxPageSize: 100,
});

/** Bounds on fetching a package (server/packages/fetch.ts). */
export interface PackageSettings {
  /** Largest gzipped repository tarball downloaded from GitHub, in bytes. */
  maxDownloadBytes: number;
  /** Largest repository tarball once unzipped, in bytes: the whole repository, before the package is picked out. */
  maxArchiveBytes: number;
  /** Largest package, all its files together, in bytes. */
  maxPackageBytes: number;
  /** Most files one package may hold. */
  maxFiles: number;
  /** How long each request to GitHub may take, in milliseconds. */
  fetchTimeoutMs: number;
}

export const PACKAGE_DEFAULTS: Readonly<PackageSettings> = Object.freeze({
  maxDownloadBytes: 25_000_000,
  maxArchiveBytes: 100_000_000,
  maxPackageBytes: 2_000_000,
  maxFiles: 200,
  fetchTimeoutMs: 30_000,
});
