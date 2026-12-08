// The upstream APIs Symphony wraps: their rows, their cached schemas, and every request sent to them.
// Introspection and proxying share one sender, so headers, secrets, timeouts and size limits are applied
// the same way to both.
import { createHash } from 'node:crypto';
import { badInput, conflict, errorMessage, notFound } from '@cubicecho/server-kit/graphql';
import { eq, inArray } from 'drizzle-orm';
import {
  buildClientSchema,
  type DocumentNode,
  GraphQLError,
  getIntrospectionQuery,
  getOperationAST,
  type IntrospectionQuery,
  OperationTypeNode,
  parse,
  printSchema,
  validate,
} from 'graphql';
import { UUID_PATTERN } from '../core/consts.ts';
import { UPSTREAM_DEFAULTS, type UpstreamSettings } from '../core/defaults.ts';
import { ErrorCode, upstreamFailed } from '../core/errors.ts';
import type { EventFeed } from '../core/events.ts';
import {
  type CachedSchema,
  type GraphQLRequest,
  type GraphQLResponseBody,
  type HeaderInput,
  type SubscribeOptions,
  type Upstream,
  UpstreamChange,
  type UpstreamEvent,
  type UpstreamInput,
  UpstreamKind,
  type UpstreamService,
  type UpstreamStream,
} from '../core/services.ts';
import { MS_PER_SECOND } from '../core/wire.ts';
import type { Database } from '../db/client.ts';
import { modules, moduleUpstreams, type StoredHeader, upstreamSchemas, upstreams } from '../db/schema.ts';
import type { OpenAPISource } from '../gateway/sources.ts';
import { CONCEPT_SOURCE_NAME } from '../gateway/wiring.ts';
import { assertOpenAPIDocument, createOpenAPIExecutors, introspectOpenAPI } from './openapi.ts';
import { withSameOriginRedirects } from './redirects.ts';
import { SECRET_KEY_ENV, type SecretBox, secretBoxOf } from './secret-box.ts';
import { createSecretResolver, firstReferenceProblem, type SecretResolver } from './secrets.ts';
import { EVENT_STREAM, readServerSentEvents, SseEvent } from './sse.ts';

/** A header name as HTTP allows it. */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
/** Names are short labels an agent types. */
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 _.-]*$/;
const MAX_NAME_CHARS = 60;
const ALLOWED_PROTOCOLS = ['http:', 'https:'];
/** How much of a non-JSON answer an error quotes, so the reader can tell an HTML error page from a proxy's. */
const NOT_JSON_PREVIEW_CHARS = 200;
/** Postgres' unique-violation code. */
const UNIQUE_VIOLATION = '23505';

/** What the service talks to. Tests pass PGlite and the fixture's fetch. */
export interface UpstreamServiceDeps {
  db: Database;
  /** How requests leave. Default: the global fetch. Either way, only redirects within an origin are followed. */
  fetch?: typeof fetch;
  /** Where `${env:…}` references are read. Default: `process.env`. */
  env?: Readonly<Record<string, string | undefined>>;
  /** Told after every add, update, remove and successful refresh, once the write is done. */
  events?: EventFeed<UpstreamEvent>;
}

/** One row of `upstreams` joined with its schema row. */
type UpstreamRow = typeof upstreams.$inferSelect;
type SchemaRow = typeof upstreamSchemas.$inferSelect;

/** What each kind's URL is, for the messages. */
const URL_MEANING: Readonly<Record<UpstreamKind, string>> = {
  [UpstreamKind.GraphQL]: 'the GraphQL endpoint',
  [UpstreamKind.OpenAPI]: "the REST API's base URL",
};

/**
 * Reads a typed http(s) URL.
 *
 * @param typed - What was typed.
 * @param meaning - What the URL is, for the message.
 * @returns The URL, normalised.
 * @throws BAD_USER_INPUT when it is not an http(s) URL.
 */
function cleanUrl(typed: string, meaning: string): string {
  let url: URL;
  try {
    url = new URL(typed.trim());
  } catch {
    throw badInput(`"${typed}" is not a URL. Give the full address of ${meaning}, with http:// or https://.`);
  }
  if (ALLOWED_PROTOCOLS.includes(url.protocol) === false) {
    throw badInput('An upstream URL must start with http:// or https://.');
  }
  return url.toString();
}

/**
 * Checks an upstream's kind against its spec URL: an OpenAPI upstream needs one, a GraphQL one has none.
 *
 * @param kind - The kind.
 * @param specUrl - The spec URL as typed, or null.
 * @returns The spec URL, normalised, or null.
 * @throws BAD_USER_INPUT naming the problem.
 */
function cleanSpecUrl(kind: UpstreamKind, specUrl: string | null): string | null {
  const isOpenAPI = kind === UpstreamKind.OpenAPI;
  const hasSpecUrl = specUrl !== null && specUrl.trim() !== '';
  if (isOpenAPI && hasSpecUrl === false) {
    throw badInput(
      'An OpenAPI upstream needs a spec URL: where its OpenAPI document is served, such as /openapi.json.',
    );
  }
  if (isOpenAPI === false && hasSpecUrl) {
    throw badInput('Only an OpenAPI upstream has a spec URL; a GraphQL upstream is introspected at its URL.');
  }
  return hasSpecUrl ? cleanUrl(specUrl, 'the OpenAPI document') : null;
}

/** What an upstream already holds, which an update keeps where the input leaves it out. */
interface StoredParts {
  kind: UpstreamKind;
  url: string;
  specUrl: string | null;
  headers: StoredHeader[];
}

/**
 * Lists the origins (scheme, host and port) an upstream sends its headers to: its URL's and its OpenAPI document's.
 * A secret is kept for these origins only. Its path may change freely: whoever runs an origin already receives the
 * secret at any of its paths.
 *
 * @param url - The upstream's URL, normalised.
 * @param specUrl - Its OpenAPI document's URL, normalised, or null.
 * @returns The origins, without repeats.
 */
function destinationsOf(url: string, specUrl: string | null): string[] {
  const urls = specUrl === null ? [url] : [url, specUrl];
  return [...new Set(urls.map((one) => new URL(one).origin))];
}

/**
 * Says where an update sends headers that the stored upstream did not, which a stored secret must not follow.
 *
 * @param stored - The upstream as it is now; null when adding.
 * @param url - The new URL, normalised.
 * @param specUrl - The new OpenAPI document URL, normalised, or null.
 * @returns The new origins, or an empty list when every one was a destination already.
 */
function newDestinationsOf(stored: StoredParts | null, url: string, specUrl: string | null): string[] {
  if (stored === null) {
    return [];
  }
  const before = destinationsOf(stored.url, stored.specUrl);
  return destinationsOf(url, specUrl).filter((origin) => before.includes(origin) === false);
}

/** An upstream's input once it is checked: its kind and spec URL set, and its headers as they are stored. */
type CleanInput = Omit<UpstreamInput, 'headers'> & {
  kind: UpstreamKind;
  specUrl: string | null;
  headers: StoredHeader[];
};

/**
 * Turns one header as given into the header as stored, sealing a secret one.
 *
 * @param header - The header, its name trimmed.
 * @param stored - The headers stored before, whose secret a blank value keeps.
 * @param box - Seals secrets; null when `SYMPHONY_SECRET_KEY` is not set.
 * @param envPrefix - What a `${env:…}` reference's variable must start with.
 * @param movedTo - Origins the update sends headers to that the upstream did not, where no stored secret may go.
 * @returns The header to store.
 * @throws BAD_USER_INPUT when a secret has no value to seal or keep, or nothing to seal it with, or a stored secret
 * would follow the upstream to another origin, or a reference names a variable no header may read.
 */
function storedHeaderOf(
  header: HeaderInput,
  stored: readonly StoredHeader[],
  box: SecretBox | null,
  envPrefix: string,
  movedTo: readonly string[],
): StoredHeader {
  const value = header.value ?? '';
  if (header.secret !== true) {
    const problem = firstReferenceProblem(value, envPrefix);
    if (problem !== null) {
      throw badInput(problem);
    }
    return { name: header.name, value };
  }
  const kept = stored.find((one) => one.secret === true && one.name === header.name);
  // A blank value keeps the stored secret; so does the sealed value itself, which is what an update that passes the
  // stored headers back (a LAN upstream following its API) sends.
  const isKept = kept !== undefined && (value === '' || value === kept.value);
  if (isKept && movedTo.length > 0) {
    throw badInput(
      `The secret header ${header.name} was saved for the upstream's old address. Its new address sends headers to ${movedTo.join(' and ')}, another server, so the saved secret is not sent there: type it again to send it to the new address.`,
    );
  }
  if (isKept) {
    return kept;
  }
  if (value === '') {
    throw badInput(`The secret header ${header.name} needs a value.`);
  }
  if (box === null) {
    throw badInput(
      `Set ${SECRET_KEY_ENV} on the Symphony server (at least 16 characters, such as one from \`openssl rand -hex 32\`) to store a secret header. Secrets are encrypted with it, and never stored in the clear.`,
    );
  }
  return { name: header.name, value: box.seal(value), secret: true };
}

/**
 * Checks and tidies what a person or agent typed.
 *
 * @param input - Name, kind, URLs and headers.
 * @param stored - What the upstream holds now, for an update; null when adding.
 * @param box - Seals secret headers; null when `SYMPHONY_SECRET_KEY` is not set.
 * @param envPrefix - What a `${env:…}` reference's variable must start with.
 * @returns The same, trimmed, with its kind and spec URL set and its secrets sealed.
 * @throws BAD_USER_INPUT naming the first problem.
 */
function cleanInput(
  input: UpstreamInput,
  stored: StoredParts | null,
  box: SecretBox | null,
  envPrefix: string,
): CleanInput {
  const name = input.name.trim();
  const isNameValid = NAME_PATTERN.test(name) && name.length <= MAX_NAME_CHARS;
  if (isNameValid === false) {
    throw badInput(
      `An upstream's name is 1–${MAX_NAME_CHARS} letters, digits, spaces, dots, dashes or underscores, starting with a letter or digit.`,
    );
  }
  if (name === CONCEPT_SOURCE_NAME) {
    throw badInput(
      `"${CONCEPT_SOURCE_NAME}" is the unified gateway's name for the concept subgraph; pick another name.`,
    );
  }
  const kind = input.kind ?? stored?.kind ?? UpstreamKind.GraphQL;
  const isKnownKind = Object.values(UpstreamKind).includes(kind);
  if (isKnownKind === false) {
    throw badInput(`"${kind}" is not an upstream kind: give one of ${Object.values(UpstreamKind).join(', ')}.`);
  }
  const url = cleanUrl(input.url, URL_MEANING[kind]);
  const specUrl = cleanSpecUrl(kind, input.specUrl ?? null);
  const named = input.headers.map((header) => ({ ...header, name: header.name.trim() }));
  const badHeader = named.find((header) => HEADER_NAME.test(header.name) === false);
  if (badHeader !== undefined) {
    throw badInput(`"${badHeader.name}" is not a valid header name.`);
  }
  const movedTo = newDestinationsOf(stored, url, specUrl);
  const headers = named.map((header) => storedHeaderOf(header, stored?.headers ?? [], box, envPrefix, movedTo));
  const clean: CleanInput = { name, kind, url, specUrl, headers };
  // Left out, an update keeps the stored key; only a caller that names it changes it.
  if (input.discoveredKey !== undefined) {
    clean.discoveredKey = input.discoveredKey;
  }
  return clean;
}

/**
 * Whether a caught database error is a unique violation.
 *
 * @param error - The caught value, which drivers may wrap.
 * @returns True for a unique violation.
 */
function isUniqueViolation(error: unknown): boolean {
  const codeOf = (value: unknown): unknown =>
    typeof value === 'object' && value !== null && 'code' in value ? value.code : undefined;
  const cause = error instanceof Error ? error.cause : undefined;
  return codeOf(error) === UNIQUE_VIOLATION || codeOf(cause) === UNIQUE_VIOLATION;
}

/**
 * Hashes an SDL.
 *
 * @param sdl - The printed schema.
 * @returns Its sha256, in hex.
 */
function hashOf(sdl: string): string {
  return createHash('sha256').update(sdl).digest('hex');
}

/**
 * Reads a response body as text, refusing one over the limit.
 *
 * @param response - The upstream's response.
 * @param maxBytes - The largest body read.
 * @returns The body.
 * @throws UPSTREAM_FAILED when it is larger.
 */
async function readLimited(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (declared > maxBytes) {
    throw upstreamFailed(`The upstream's answer is ${declared} bytes, over the ${maxBytes}-byte limit.`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > maxBytes) {
    throw upstreamFailed(`The upstream's answer is over the ${maxBytes}-byte limit.`);
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Turns an error into the body a GraphQL client expects.
 *
 * @param message - What went wrong.
 * @param code - The `extensions.code`.
 * @returns A body with one error and no data.
 */
export function errorBody(message: string, code: string): GraphQLResponseBody {
  return { errors: [{ message, extensions: { code } }] };
}

/** How a request travels through the proxy: one JSON answer, or a stream of events. */
export const ProxyTransport = {
  /** A query or a mutation, answered once. */
  Json: 'json',
  /** A subscription, streamed over SSE. */
  Stream: 'stream',
} as const;
export type ProxyTransport = (typeof ProxyTransport)[keyof typeof ProxyTransport];

/**
 * Whether the operation a request runs is a subscription.
 *
 * @param document - The parsed document.
 * @param [operationName] - Which operation runs, when the document holds several.
 * @returns True for a subscription. False when it is not one, or the operation can't be picked out (validation, or
 * the upstream, reports that).
 */
export function isSubscription(document: DocumentNode, operationName?: string | null): boolean {
  return getOperationAST(document, operationName ?? undefined)?.operation === OperationTypeNode.SUBSCRIPTION;
}

/**
 * Whether a request's operation is a subscription, without validating it.
 *
 * @param request - The request.
 * @returns True for a subscription. False for anything else, a document that doesn't parse among them: the JSON path
 * reports that.
 */
export function isSubscriptionRequest(request: GraphQLRequest): boolean {
  try {
    return isSubscription(parse(request.query), request.operationName);
  } catch {
    return false;
  }
}

/**
 * Refuses a subscription that arrived as plain JSON, which can't carry a stream.
 *
 * @param document - The parsed, valid document.
 * @param request - The request.
 * @param transport - How it arrived.
 * @returns A body saying how to send it, or null when it may go on.
 */
function transportRefusalOf(
  document: DocumentNode,
  request: GraphQLRequest,
  transport: ProxyTransport,
): GraphQLResponseBody | null {
  const isStreamedOverJson = transport === ProxyTransport.Json && isSubscription(document, request.operationName);
  if (isStreamedOverJson) {
    return errorBody(
      `This is a subscription, which streams. Post it with \`accept: ${EVENT_STREAM}\` (a module's useSubscription does).`,
      ErrorCode.BadUserInput,
    );
  }
  return null;
}

/**
 * Checks one request against an upstream's cached schema before it is sent.
 *
 * @param name - The upstream's name, for the message.
 * @param schema - Its cached schema; null when it was never fetched.
 * @param request - The request.
 * @param [transport] - How it arrived: a subscription sent as JSON is refused.
 * @returns A body with the problems, or null when the request may be sent.
 */
export function refusalOf(
  name: string,
  schema: CachedSchema | null,
  request: GraphQLRequest,
  transport: ProxyTransport = ProxyTransport.Json,
): GraphQLResponseBody | null {
  if (schema === null) {
    return errorBody(
      `${name}'s schema has not been fetched, so the request can't be checked. Refresh its schema first.`,
      ErrorCode.UpstreamFailed,
    );
  }
  let document: ReturnType<typeof parse>;
  try {
    document = parse(request.query);
  } catch (error) {
    return errorBody(errorMessage(error), ErrorCode.BadUserInput);
  }
  const problems = validate(schema.schema, document);
  if (problems.length === 0) {
    return transportRefusalOf(document, request, transport);
  }
  return {
    errors: problems.map((problem) => ({ ...problem.toJSON(), extensions: { code: ErrorCode.BadUserInput } })),
  };
}

/**
 * Reads one `next` event's data as an execution result.
 *
 * @param name - What sent it, for the message.
 * @param data - The event's data.
 * @param redact - Scrubs secrets from the message.
 * @returns The result.
 * @throws UPSTREAM_FAILED when it is not JSON.
 */
function parseEvent(name: string, data: string, redact: (message: string) => string): GraphQLResponseBody {
  try {
    return JSON.parse(data) as GraphQLResponseBody;
  } catch {
    throw upstreamFailed(redact(`${name} sent an event that is not JSON: ${data.slice(0, NOT_JSON_PREVIEW_CHARS)}`));
  }
}

/**
 * Follows a GraphQL over SSE stream, yielding each `next` result. Used for an upstream's stream and for a graph's,
 * which its gateway serves in-process.
 *
 * @param name - What is streaming, for the messages: an upstream's name, or a graph's label.
 * @param body - The stream. Leaving the loop early cancels it, which closes the connection under it.
 * @param options - The largest event read, and the signal that closes the stream.
 * @param [redact] - Scrubs secrets from the messages; nothing is scrubbed when left out.
 * @returns The results, ending when the stream sends `complete`.
 * @throws UPSTREAM_FAILED when the stream ends without `complete`, fails, or carries an event that is too large or
 * not JSON.
 */
export async function* followResults(
  name: string,
  body: ReadableStream<Uint8Array>,
  options: SubscribeOptions,
  redact: (message: string) => string = (message) => message,
): AsyncGenerator<GraphQLResponseBody> {
  try {
    for await (const event of readServerSentEvents(body, options)) {
      if (event.event === SseEvent.Complete) {
        return;
      }
      if (event.event === SseEvent.Next) {
        yield parseEvent(name, event.data, redact);
      }
    }
  } catch (error) {
    if (error instanceof GraphQLError) {
      throw error;
    }
    throw upstreamFailed(redact(`The stream from ${name} failed: ${errorMessage(error)}`));
  }
  throw upstreamFailed(`${name} closed the stream without completing it.`);
}

/** A schema as the cache keeps it, without when it was fetched. */
export type DescribedSchema = Omit<CachedSchema, 'fetchedAt'>;

/**
 * Builds a schema from an introspection result and describes it the way the cache stores it.
 *
 * @param introspection - The `data` of an introspection query.
 * @returns The schema, its SDL, the SDL's hash and its type count (`__` types left out).
 * @throws When the introspection is not a usable schema.
 */
export function describeIntrospection(introspection: IntrospectionQuery): DescribedSchema {
  const schema = buildClientSchema(introspection);
  const sdl = printSchema(schema);
  const typeCount = Object.keys(schema.getTypeMap()).filter((name) => name.startsWith('__') === false).length;
  return { schema, sdl, hash: hashOf(sdl), typeCount };
}

/**
 * Builds the upstream service.
 *
 * @param deps - The database, and the fetch and environment requests use.
 * @param [overrides] - Upstream settings to replace.
 * @returns The service.
 */
export function createUpstreamService(
  deps: UpstreamServiceDeps,
  overrides: Partial<UpstreamSettings> = {},
): UpstreamService {
  const settings = { ...UPSTREAM_DEFAULTS, ...overrides };
  const { db } = deps;
  const send = withSameOriginRedirects(deps.fetch ?? globalThis.fetch, settings.maxRedirects);
  const env = deps.env ?? process.env;
  const openAPI = createOpenAPIExecutors(send);
  /**
   * Tells the listeners about a change to one upstream.
   *
   * @param change - What happened.
   * @param upstream - The upstream as it is now.
   * @param [previousName] - Its name before the change, when an update renamed it.
   */
  const announce = async (change: UpstreamChange, upstream: Upstream, previousName = upstream.name) => {
    await deps.events?.emit({ change, id: upstream.id, name: upstream.name, previousName });
    return upstream;
  };
  /** Schemas rebuilt from stored introspection, by upstream id and hash, so a request doesn't rebuild one. */
  const built = new Map<string, CachedSchema>();

  /**
   * Rebuilds (or reuses) the schema a stored row describes.
   *
   * @param row - The schema row.
   * @returns The cached schema.
   */
  const cachedSchemaOf = (row: SchemaRow): CachedSchema => {
    const known = built.get(row.upstreamId);
    if (known !== undefined && known.hash === row.hash) {
      return known;
    }
    const schema = buildClientSchema(row.introspection as IntrospectionQuery);
    const cached: CachedSchema = {
      schema,
      sdl: row.sdl,
      hash: row.hash,
      typeCount: row.typeCount,
      fetchedAt: row.fetchedAt,
    };
    built.set(row.upstreamId, cached);
    return cached;
  };

  /**
   * Joins an upstream row with its schema.
   *
   * @param row - The upstream row.
   * @returns The upstream.
   */
  const toUpstream = async (row: UpstreamRow): Promise<Upstream> => {
    const [schemaRow] = await db.select().from(upstreamSchemas).where(eq(upstreamSchemas.upstreamId, row.id));
    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      url: row.url,
      specUrl: row.specUrl,
      headers: row.headers,
      discoveredKey: row.discoveredKey,
      createdAt: row.createdAt,
      schema: schemaRow === undefined ? null : cachedSchemaOf(schemaRow),
    };
  };

  /**
   * Finds an upstream row by id or name.
   *
   * @param idOrName - Either.
   * @returns The row, or undefined.
   */
  const findRow = async (idOrName: string): Promise<UpstreamRow | undefined> => {
    const isId = UUID_PATTERN.test(idOrName);
    const column = isId ? upstreams.id : upstreams.name;
    const [row] = await db.select().from(upstreams).where(eq(column, idOrName));
    return row;
  };

  /**
   * Finds an upstream row, or refuses.
   *
   * @param idOrName - Either.
   * @returns The row.
   * @throws NOT_FOUND.
   */
  const requireRow = async (idOrName: string): Promise<UpstreamRow> => {
    const row = await findRow(idOrName);
    if (row === undefined) {
      throw notFound(`There is no upstream "${idOrName}". Call list_upstreams for their names.`);
    }
    return row;
  };

  /**
   * Builds the headers of one request to an upstream: its stored ones, with their secrets filled in.
   *
   * @param row - The upstream.
   * @param secrets - Fills in `${env:…}` references.
   * @param accept - What answer the request takes.
   * @returns The headers.
   */
  const headersFor = (row: UpstreamRow, secrets: SecretResolver, accept: string): Headers => {
    const headers = new Headers({ 'content-type': 'application/json', accept });
    for (const header of row.headers) {
      headers.set(header.name, secrets.resolveHeader(header));
    }
    return headers;
  };

  /**
   * Describes an OpenAPI upstream as a gateway source, with its secrets filled in.
   *
   * @param row - The upstream; its kind is OpenAPI.
   * @param secrets - Fills in `${env:…}` references.
   * @returns The source.
   */
  const openAPISourceOf = (row: UpstreamRow, secrets: SecretResolver): OpenAPISource => ({
    kind: 'openapi',
    name: row.name,
    endpoint: row.url,
    specUrl: row.specUrl ?? '',
    headers: Object.fromEntries(row.headers.map((header) => [header.name, secrets.resolveHeader(header)])),
  });

  /**
   * Fetches an OpenAPI upstream's document with its headers.
   *
   * @param row - The upstream; its kind is OpenAPI.
   * @param secrets - Fills in `${env:…}` references, and scrubs them from messages.
   * @returns The document's text, checked to be an OpenAPI document.
   * @throws UPSTREAM_FAILED for a network failure, a timeout, a non-2xx answer, or a body that is not a document.
   */
  const fetchDocument = async (row: UpstreamRow, secrets: SecretResolver): Promise<string> => {
    const specUrl = row.specUrl ?? '';
    let response: Response;
    try {
      response = await send(specUrl, {
        headers: headersFor(row, secrets, 'application/json'),
        signal: AbortSignal.timeout(settings.introspectionTimeoutMs),
      });
    } catch (error) {
      throw upstreamFailed(secrets.redact(`Could not reach ${row.name}'s spec at ${specUrl}: ${errorMessage(error)}`));
    }
    const text = await readLimited(response, settings.maxResponseBytes);
    if (response.ok === false) {
      throw upstreamFailed(
        secrets.redact(
          `${row.name}'s spec URL answered HTTP ${response.status}: ${text.slice(0, NOT_JSON_PREVIEW_CHARS)}`,
        ),
      );
    }
    assertOpenAPIDocument(row.name, text);
    return text;
  };

  /**
   * Runs one validated request on an OpenAPI upstream's gateway.
   *
   * @param row - The upstream; its kind is OpenAPI.
   * @param schemaHash - Its cached schema's hash.
   * @param request - The request.
   * @returns The response body.
   * @throws UPSTREAM_FAILED when its gateway can't be built.
   */
  const executeOpenAPI = async (
    row: UpstreamRow,
    schemaHash: string,
    request: GraphQLRequest,
  ): Promise<GraphQLResponseBody> => {
    const secrets = createSecretResolver(env, settings.secretEnvPrefix);
    const source = openAPISourceOf(row, secrets);
    try {
      return await openAPI.execute(row.id, source, schemaHash, request, AbortSignal.timeout(settings.proxyTimeoutMs));
    } catch (error) {
      if (error instanceof GraphQLError) {
        throw new GraphQLError(secrets.redact(error.message), { extensions: error.extensions });
      }
      throw upstreamFailed(secrets.redact(`${row.name} failed: ${errorMessage(error)}`));
    }
  };

  /**
   * Sends one GraphQL request to an upstream with its headers.
   *
   * @param row - The upstream.
   * @param request - The request.
   * @param timeoutMs - How long it may take.
   * @returns The parsed response body.
   * @throws UPSTREAM_FAILED for a network failure, a timeout, a non-2xx answer or one that is not JSON.
   */
  const sendRequest = async (
    row: UpstreamRow,
    request: GraphQLRequest,
    timeoutMs: number,
  ): Promise<GraphQLResponseBody> => {
    const secrets = createSecretResolver(env, settings.secretEnvPrefix);
    let response: Response;
    try {
      response = await send(row.url, {
        method: 'POST',
        headers: headersFor(row, secrets, 'application/json'),
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw upstreamFailed(secrets.redact(`Could not reach ${row.name} at ${row.url}: ${errorMessage(error)}`));
    }
    return readGraphQLBody(row, response, secrets);
  };

  /**
   * Reads an upstream's answer as a GraphQL response body.
   *
   * @param row - The upstream, for the messages.
   * @param response - Its answer.
   * @param secrets - Redacts the messages.
   * @returns The parsed body.
   * @throws UPSTREAM_FAILED when it is too large, not JSON, or JSON without data or errors.
   */
  const readGraphQLBody = async (
    row: UpstreamRow,
    response: Response,
    secrets: SecretResolver,
  ): Promise<GraphQLResponseBody> => {
    const text = await readLimited(response, settings.maxResponseBytes);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw upstreamFailed(
        secrets.redact(
          `${row.name} answered HTTP ${response.status} with something that is not JSON: ${text.slice(0, NOT_JSON_PREVIEW_CHARS)}`,
        ),
      );
    }
    const isGraphQLBody = typeof body === 'object' && body !== null && ('data' in body || 'errors' in body);
    if (isGraphQLBody === false) {
      throw upstreamFailed(`${row.name} answered HTTP ${response.status} without data or errors.`);
    }
    return body as GraphQLResponseBody;
  };

  /**
   * Opens one subscription on an upstream over SSE, with its headers. The proxy timeout covers only the wait for the
   * upstream to start answering; after that the stream lasts until it completes or `options.signal` aborts.
   *
   * @param row - The upstream.
   * @param request - The subscription, already validated.
   * @param options - The signal that closes it, and the largest event read.
   * @returns The open stream, or the upstream's own refusal when it answered without streaming.
   * @throws UPSTREAM_FAILED for a network failure, a timeout, or an answer that is neither a stream nor GraphQL.
   */
  const openStream = async (
    row: UpstreamRow,
    request: GraphQLRequest,
    options: SubscribeOptions,
  ): Promise<UpstreamStream> => {
    const secrets = createSecretResolver(env, settings.secretEnvPrefix);
    const starting = new AbortController();
    const startTimer = setTimeout(
      () => starting.abort(new Error(`no answer within ${settings.proxyTimeoutMs / MS_PER_SECOND} s`)),
      settings.proxyTimeoutMs,
    );
    let response: Response;
    try {
      response = await send(row.url, {
        method: 'POST',
        headers: headersFor(row, secrets, EVENT_STREAM),
        body: JSON.stringify(request),
        signal: AbortSignal.any([options.signal, starting.signal]),
      });
    } catch (error) {
      throw upstreamFailed(secrets.redact(`Could not reach ${row.name} at ${row.url}: ${errorMessage(error)}`));
    } finally {
      clearTimeout(startTimer);
    }
    const isStream = response.ok && (response.headers.get('content-type') ?? '').startsWith(EVENT_STREAM);
    if (isStream === false || response.body === null) {
      return { isOpen: false, body: await readGraphQLBody(row, response, secrets) };
    }
    return { isOpen: true, events: followResults(row.name, response.body, options, secrets.redact) };
  };

  const service: UpstreamService = {
    list: async () => {
      const rows = await db.select().from(upstreams).orderBy(upstreams.name);
      return Promise.all(rows.map(toUpstream));
    },

    find: async (idOrName) => {
      const row = await findRow(idOrName);
      return row === undefined ? null : toUpstream(row);
    },

    add: async (input) => {
      const clean = cleanInput(input, null, secretBoxOf(env), settings.secretEnvPrefix);
      let row: UpstreamRow | undefined;
      try {
        [row] = await db.insert(upstreams).values(clean).returning();
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw conflict(`An upstream named "${clean.name}" already exists.`);
        }
        throw error;
      }
      if (row === undefined) {
        throw new Error('The upstream insert returned no row.');
      }
      let added: Upstream;
      try {
        added = await refreshRow(row);
      } catch (error) {
        console.warn(`[upstreams] ${row.name}: first introspection failed: ${errorMessage(error)}`);
        added = await toUpstream(row);
      }
      return announce(UpstreamChange.Added, added);
    },

    update: async (id, input) => {
      const existing = await requireRow(id);
      const clean = cleanInput(input, existing, secretBoxOf(env), settings.secretEnvPrefix);
      // A linked upstream follows its API around the network; a URL typed by hand ends that, or the next sighting
      // would put the old one back.
      const isMovedByHand = clean.discoveredKey === undefined && clean.url !== existing.url;
      if (isMovedByHand) {
        clean.discoveredKey = null;
      }
      let updated: Upstream;
      try {
        const [row] = await db.update(upstreams).set(clean).where(eq(upstreams.id, existing.id)).returning();
        updated = await toUpstream(row ?? existing);
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw conflict(`An upstream named "${clean.name}" already exists.`);
        }
        throw error;
      }
      return announce(UpstreamChange.Updated, updated, existing.name);
    },

    save: async (input) => {
      const [existing] = await db
        .select({ id: upstreams.id })
        .from(upstreams)
        .where(eq(upstreams.name, input.name.trim()));
      return existing === undefined ? service.add(input) : service.update(existing.id, input);
    },

    remove: async (id) => {
      const row = await findRow(id);
      if (row === undefined) {
        return false;
      }
      // Modules list their upstreams without a foreign key (the built-in unified upstream has no row), so every module
      // that lists this one, in any position, goes here.
      await db.transaction(async (tx) => {
        const listing = tx
          .select({ moduleId: moduleUpstreams.moduleId })
          .from(moduleUpstreams)
          .where(eq(moduleUpstreams.upstreamId, row.id));
        await tx.delete(modules).where(inArray(modules.id, listing));
        await tx.delete(upstreams).where(eq(upstreams.id, row.id));
      });
      built.delete(row.id);
      await openAPI.forget(row.id);
      await deps.events?.emit({ change: UpstreamChange.Removed, id: row.id, name: row.name, previousName: row.name });
      return true;
    },

    refresh: async (id) => announce(UpstreamChange.Refreshed, await refreshRow(await requireRow(id))),

    subscribe: async (id, request, options) => {
      const row = await requireRow(id);
      const upstream = await toUpstream(row);
      const refusal = refusalOf(row.name, upstream.schema, request, ProxyTransport.Stream);
      if (refusal !== null) {
        return { isOpen: false, body: refusal };
      }
      if (row.kind === UpstreamKind.OpenAPI) {
        const message = `${row.name} is a REST API described by OpenAPI, which has no subscriptions.`;
        return { isOpen: false, body: errorBody(message, ErrorCode.BadUserInput) };
      }
      try {
        return await openStream(row, request, options);
      } catch (error) {
        const code = error instanceof GraphQLError ? String(error.extensions.code) : ErrorCode.UpstreamFailed;
        return { isOpen: false, body: errorBody(errorMessage(error), code) };
      }
    },

    execute: async (id, request) => {
      const row = await requireRow(id);
      const upstream = await toUpstream(row);
      const refusal = refusalOf(row.name, upstream.schema, request);
      if (refusal !== null || upstream.schema === null) {
        return refusal ?? errorBody(`${row.name}'s schema has not been fetched.`, ErrorCode.UpstreamFailed);
      }
      try {
        if (row.kind === UpstreamKind.OpenAPI) {
          return await executeOpenAPI(row, upstream.schema.hash, request);
        }
        return await sendRequest(row, request, settings.proxyTimeoutMs);
      } catch (error) {
        const code = error instanceof GraphQLError ? String(error.extensions.code) : ErrorCode.UpstreamFailed;
        return errorBody(errorMessage(error), code);
      }
    },
  };
  return service;

  /**
   * Fetches one upstream's schema and stores it.
   *
   * @param row - The upstream.
   * @returns The upstream with its new schema.
   * @throws UPSTREAM_FAILED when the upstream can't be reached or its answer is not a schema.
   */
  async function refreshRow(row: UpstreamRow): Promise<Upstream> {
    const introspection = row.kind === UpstreamKind.OpenAPI ? await describeOpenAPI(row) : await introspect(row);
    return storeSchema(row, introspection);
  }

  /**
   * Generates an OpenAPI upstream's schema from its document.
   *
   * @param row - The upstream; its kind is OpenAPI.
   * @returns The schema, as an introspection result.
   * @throws UPSTREAM_FAILED when the document can't be fetched or turned into a schema.
   */
  async function describeOpenAPI(row: UpstreamRow): Promise<IntrospectionQuery> {
    const secrets = createSecretResolver(env, settings.secretEnvPrefix);
    const document = await fetchDocument(row, secrets);
    try {
      return await introspectOpenAPI(openAPISourceOf(row, secrets), document, send);
    } catch (error) {
      throw upstreamFailed(secrets.redact(errorMessage(error)));
    }
  }

  /**
   * Introspects a GraphQL upstream.
   *
   * @param row - The upstream; its kind is GraphQL.
   * @returns What it answered.
   * @throws UPSTREAM_FAILED when it can't be reached or refuses.
   */
  async function introspect(row: UpstreamRow): Promise<IntrospectionQuery> {
    const query = getIntrospectionQuery({ descriptions: true, inputValueDeprecation: true });
    const body = await sendRequest(row, { query }, settings.introspectionTimeoutMs);
    const hasErrors = (body.errors?.length ?? 0) > 0;
    if (hasErrors || body.data === undefined || body.data === null) {
      const messages = body.errors?.map((error) => error.message).join(' ') ?? 'no data';
      throw upstreamFailed(`${row.name} refused introspection: ${messages}`);
    }
    return body.data as IntrospectionQuery;
  }

  /**
   * Stores an upstream's schema, replacing the one before.
   *
   * @param row - The upstream.
   * @param introspection - Its schema.
   * @returns The upstream with its new schema.
   * @throws UPSTREAM_FAILED when the introspection is not a usable schema.
   */
  async function storeSchema(row: UpstreamRow, introspection: IntrospectionQuery): Promise<Upstream> {
    let described: DescribedSchema;
    try {
      described = describeIntrospection(introspection);
    } catch (error) {
      throw upstreamFailed(`${row.name}'s introspection is not a usable schema: ${errorMessage(error)}`);
    }
    const { sdl, hash, typeCount } = described;
    const values = { upstreamId: row.id, introspection, sdl, hash, typeCount, fetchedAt: new Date() };
    await db
      .insert(upstreamSchemas)
      .values(values)
      .onConflictDoUpdate({ target: upstreamSchemas.upstreamId, set: values });
    console.log(`[upstreams] ${row.name}: schema fetched, ${typeCount} types`);
    return toUpstream(row);
  }
}
