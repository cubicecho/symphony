// The one engine behind every concept's resolvers: it reads a concept row and runs each member's stored
// documents through an injected `execute`, so it plugs into UpstreamService.execute without the database.
//
// Writes go to each member at once and never roll back: a member that fails is reported, and `partial` says
// some did. A delete counts as done for a member when it answers without errors, or, when it fails, when that
// member's fetch then finds nothing with the id: the entity is gone either way, whatever the upstream calls
// "not found" (a null payload, an error, a code), so deleting twice is not an error.
//
// Every entity has one Symphony UUID, the same in every member. Each id a caller sends is checked and
// lower-cased before any upstream is called; a create without one mints it.
//
// A list joins the ids each member's list document returns, in member order without repeats, and reads each id on
// the page as `read` does. Paging the joined list needs `offset + limit` ids from each member: however the others
// overlap, those are enough to fill the page. A member whose list fails is left out of it, and only when every
// member that lists fails does the list fail.
import { badInput, errorMessage, notFound, upstreamFailed } from '@cubicecho/server-kit/graphql';
import { CONCEPT_LIST_DEFAULTS } from '../core/defaults.ts';
import type { GraphQLRequest, GraphQLResponseBody } from '../core/services.ts';
import {
  type Concept,
  type ConceptMember,
  ConceptOperation,
  createsByDefault,
  FieldMode,
  fieldsOwnedBy,
  ID_FIELD,
  LIMIT_VARIABLE,
  memberApp,
  PRESENCE_FIELD,
} from './concept.ts';
import { isUuid, mintUuid, normalizeUuid } from './uuid.ts';
import {
  boundField,
  boundValueName,
  isRequiredVariable,
  type MemberDocument,
  type MemberDocuments,
  memberDocuments,
} from './validate.ts';

/** Sends one request to an upstream by name. UpstreamService.execute has this shape. */
export type ExecuteUpstream = (upstream: string, request: GraphQLRequest) => Promise<GraphQLResponseBody>;

/** How one member holds an entity, as the `PresenceStatus` enum names it. */
export const PresenceStatus = {
  Present: 'PRESENT',
  Missing: 'MISSING',
  Drifted: 'DRIFTED',
  Error: 'ERROR',
} as const;
export type PresenceStatus = (typeof PresenceStatus)[keyof typeof PresenceStatus];

/** Field values by concept field name. */
export type FieldValues = Readonly<Record<string, unknown>>;

/** A shared field whose value differs from the first member that has the entity. */
export interface FieldDrift {
  field: string;
  expected: unknown;
  actual: unknown;
}

/** How one member holds an entity. */
export interface Presence {
  /** The member's name (memberApp). */
  app: string;
  status: PresenceStatus;
  drift: FieldDrift[];
  error: string | null;
  /** What the member's fetch returned, or null. */
  data: unknown;
}

/** A concept read from every member: the id, the shared fields of the first member that has it, and presence. */
export type ConceptView = Record<string, unknown> & { [PRESENCE_FIELD]: Presence[] };

/** What one member did with a write. */
export interface AppWriteResult {
  /** The member's name (memberApp). */
  app: string;
  ok: boolean;
  error: string | null;
}

/** What a write did across members. */
export interface WriteResult {
  /** The entity's Symphony UUID, lower-cased. */
  id: string;
  results: AppWriteResult[];
  /** True when any member failed. */
  partial: boolean;
}

/** What a create takes. */
export interface CreateInput {
  /** The entity's UUID, or undefined to mint one. */
  id?: string | undefined;
  /** The shared fields. */
  shared: FieldValues;
  /** Each member's own fields, by member name. */
  own: Readonly<Record<string, FieldValues>>;
  /** Exactly the member names to create it in. Left out, every member that creates by default. */
  in?: readonly string[] | undefined;
  /** Member names to leave out of the default members. Only without `in`. */
  except?: readonly string[] | undefined;
}

/** What an update takes. Fields left out are kept; a null clears. */
export interface UpdateInput {
  id: string;
  shared: FieldValues;
  own: Readonly<Record<string, FieldValues>>;
}

/** What an attach takes. */
export interface AttachInput {
  id: string;
  /** The member name to create it in. */
  app: string;
  own: FieldValues;
}

/** Which page of a concept's list to read. */
export interface ListPage {
  /** How many entities, CONCEPT_LIST_DEFAULTS.defaultPageSize when left out. */
  limit?: number | undefined;
  /** How many to skip first, none when left out. */
  offset?: number | undefined;
}

/** The operations behind one concept's query and mutations. Each throws BAD_USER_INPUT for an id that is not a UUID. */
export interface ConceptEngine {
  /** @returns The concept, or null when no member has it and none failed to say. */
  read(id: string): Promise<ConceptView | null>;
  /**
   * @returns One page of the entities the members' list documents name, each read as `read` reads it.
   * @throws BAD_USER_INPUT for a limit or offset out of range; UPSTREAM_FAILED when every member that lists fails.
   */
  list(page: ListPage): Promise<ConceptView[]>;
  create(input: CreateInput): Promise<WriteResult>;
  /** @throws BAD_USER_INPUT when the patch changes nothing. */
  update(input: UpdateInput): Promise<WriteResult>;
  /** @throws NOT_FOUND when no other member has the entity to copy shared fields from. */
  attach(input: AttachInput): Promise<WriteResult>;
  remove(id: string): Promise<WriteResult>;
}

/** One member, with its documents parsed once. */
interface EngineMember {
  member: ConceptMember;
  /** Its name (memberApp). */
  app: string;
  documents: MemberDocuments;
}

/** What one document run gave back. */
interface DocumentOutcome {
  /** True when the upstream answered without errors. */
  answered: boolean;
  /** The root field's value, or null. */
  root: unknown;
  error: string | null;
}

/** What one member's fetch found. */
interface FetchOutcome {
  status: PresenceStatus;
  data: Record<string, unknown> | null;
  error: string | null;
}

/**
 * Tells whether a value is a plain object, as a GraphQL response holds them.
 *
 * @param value - Anything.
 * @returns True for a non-null, non-array object.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && Array.isArray(value) === false;
}

/**
 * Compares two field values as JSON.
 *
 * @param a - One value.
 * @param b - The other.
 * @returns True when they serialize the same, with undefined read as null.
 */
function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * Builds a write result from each member's outcome.
 *
 * @param id - The entity's id.
 * @param results - One per member written.
 * @returns The result, partial when any failed.
 */
function writeResult(id: string, results: AppWriteResult[]): WriteResult {
  return { id, results, partial: results.some((result) => result.ok === false) };
}

/**
 * Checks a page's bounds and fills in what was left out.
 *
 * @param page - The page asked for.
 * @returns Its limit and offset.
 * @throws BAD_USER_INPUT for a limit outside 1 to the most a page holds, or a negative offset.
 */
function pageBounds(page: ListPage): { limit: number; offset: number } {
  const { defaultPageSize, maxPageSize } = CONCEPT_LIST_DEFAULTS;
  const limit = page.limit ?? defaultPageSize;
  const offset = page.offset ?? 0;
  if (Number.isInteger(limit) === false || limit < 1 || limit > maxPageSize) {
    throw badInput(`\`limit\` is a whole number from 1 to ${maxPageSize}.`);
  }
  if (Number.isInteger(offset) === false || offset < 0) {
    throw badInput('`offset` is a whole number, 0 or more.');
  }
  return { limit, offset };
}

/**
 * Reads the ids out of a list document's root value.
 *
 * @param root - The root field's value: a list of entities, each with an `id`.
 * @returns The ids, lower-cased, skipping entries whose id is not a UUID: no concept entity has one.
 */
function listedIds(root: unknown): string[] {
  const entries = Array.isArray(root) ? root : [];
  return entries.flatMap((entry) => {
    const id = isRecord(entry) ? entry[ID_FIELD] : undefined;
    return isUuid(id) ? [id.toLowerCase()] : [];
  });
}

/**
 * Builds the engine for one concept.
 *
 * @param concept - A concept that passed validateConcepts.
 * @param execute - Sends a request to an upstream by name.
 * @returns The engine.
 */
export function createConceptEngine(concept: Concept, execute: ExecuteUpstream): ConceptEngine {
  const shared = concept.fields.filter((field) => field.mode === FieldMode.Shared);
  const members: EngineMember[] = concept.members.map((member) => ({
    member,
    app: memberApp(member),
    documents: memberDocuments(member),
  }));

  const memberNamed = (app: string): EngineMember => {
    const found = members.find((one) => one.app === app);
    if (found === undefined) {
      throw badInput(`${app} is not a member of ${concept.name}.`);
    }
    return found;
  };

  /**
   * Runs one member document with the values its variables bind.
   *
   * @param one - The member.
   * @param operation - Which document.
   * @param values - Field values by field name; undefined ones are left out of the request.
   * @returns What the upstream answered.
   */
  const run = async (one: EngineMember, operation: ConceptOperation, values: FieldValues): Promise<DocumentOutcome> => {
    const parsed: MemberDocument | null = one.documents[operation];
    if (parsed === null) {
      return { answered: false, root: null, error: `${one.app} has no ${operation} document.` };
    }
    const variables: Record<string, unknown> = {};
    const missing: string[] = [];
    for (const definition of parsed.operation.variableDefinitions ?? []) {
      const name = definition.variable.name.value;
      const isListLimit = operation === ConceptOperation.List && name === LIMIT_VARIABLE;
      // A list binds only $limit; every other document binds by the rule in validate.ts.
      const valueName = isListLimit ? LIMIT_VARIABLE : boundValueName(concept, name);
      const value = valueName === undefined ? undefined : values[valueName];
      if (value !== undefined) {
        variables[name] = value;
      } else if (isRequiredVariable(definition)) {
        missing.push(`$${name}`);
      }
    }
    if (missing.length > 0) {
      return { answered: false, root: null, error: `${operation} needs ${missing.join(', ')}.` };
    }
    const request = {
      query: one.member.documents[operation] ?? '',
      variables,
      operationName: parsed.operation.name?.value ?? null,
    };
    try {
      const body = await execute(one.member.upstream, request);
      const errors = body.errors ?? [];
      const root = isRecord(body.data) ? (Object.values(body.data)[0] ?? null) : null;
      if (errors.length > 0) {
        return { answered: false, root, error: errors.map((error) => error.message).join('; ') };
      }
      return { answered: true, root, error: null };
    } catch (error) {
      return { answered: false, root: null, error: errorMessage(error) };
    }
  };

  /**
   * Writes with a create or update document, which succeeds when it answers with a payload.
   *
   * @param one - The member.
   * @param operation - Create or update.
   * @param values - The values to bind.
   * @returns The member's write result.
   */
  const write = async (
    one: EngineMember,
    operation: ConceptOperation,
    values: FieldValues,
  ): Promise<AppWriteResult> => {
    const outcome = await run(one, operation, values);
    const { app } = one;
    if (outcome.answered && outcome.root === null) {
      return { app, ok: false, error: `${operation} returned null.` };
    }
    return { app, ok: outcome.answered, error: outcome.error };
  };

  const fetchFrom = async (one: EngineMember, id: string): Promise<FetchOutcome> => {
    const outcome = await run(one, ConceptOperation.Fetch, { [ID_FIELD]: id });
    if (outcome.answered === false) {
      return { status: PresenceStatus.Error, data: null, error: outcome.error };
    }
    if (isRecord(outcome.root)) {
      return { status: PresenceStatus.Present, data: outcome.root, error: null };
    }
    return { status: PresenceStatus.Missing, data: null, error: null };
  };

  const read = async (requestedId: string): Promise<ConceptView | null> => {
    const id = normalizeUuid(requestedId);
    const fetched = await Promise.all(
      members.map(async (one) => ({ app: one.app, outcome: await fetchFrom(one, id) })),
    );
    const reference = fetched.find(({ outcome }) => outcome.status === PresenceStatus.Present)?.outcome.data ?? null;
    const presence: Presence[] = fetched.map(({ app, outcome }) => {
      const data = outcome.data;
      if (data === null || reference === null) {
        return { app, status: outcome.status, drift: [], error: outcome.error, data };
      }
      const drift = shared
        .filter((field) => sameValue(data[field.name], reference[field.name]) === false)
        .map((field) => ({
          field: field.name,
          expected: reference[field.name] ?? null,
          actual: data[field.name] ?? null,
        }));
      const status = drift.length > 0 ? PresenceStatus.Drifted : PresenceStatus.Present;
      return { app, status, drift, error: null, data };
    });
    const isUnknown = presence.every((one) => one.status === PresenceStatus.Missing);
    if (isUnknown) {
      return null;
    }
    const sharedValues = Object.fromEntries(shared.map((field) => [field.name, reference?.[field.name] ?? null]));
    return { [ID_FIELD]: id, ...sharedValues, [PRESENCE_FIELD]: presence };
  };

  const list = async (page: ListPage): Promise<ConceptView[]> => {
    const { limit, offset } = pageBounds(page);
    const listing = members.filter((one) => one.documents.list !== null);
    const outcomes = await Promise.all(
      listing.map((one) => run(one, ConceptOperation.List, { [LIMIT_VARIABLE]: offset + limit })),
    );
    const answered = outcomes.filter((outcome) => outcome.answered);
    if (listing.length > 0 && answered.length === 0) {
      const reasons = outcomes.map((outcome, index) => `${listing[index]?.app}: ${outcome.error}`);
      throw upstreamFailed(`No member could list the ${concept.name}s.`, reasons.join('\n'));
    }
    const ids = [...new Set(answered.flatMap((outcome) => listedIds(outcome.root)))];
    const views = await Promise.all(ids.slice(offset, offset + limit).map(read));
    // An entity deleted between the list and its read is left out.
    return views.filter((view) => view !== null);
  };

  /**
   * Picks the members a create writes to: `in` exactly, or every member that creates by default but `except`.
   *
   * @param input - The create.
   * @returns The members, each once.
   * @throws BAD_USER_INPUT for both `in` and `except`, an unknown name, or no member at all.
   */
  const createTargets = (input: CreateInput): EngineMember[] => {
    if (input.in !== undefined && input.except !== undefined) {
      throw badInput(
        'Give `in` or `except`, not both: `in` names the apps exactly, `except` leaves some out of the default ones.',
      );
    }
    const excluded = new Set((input.except ?? []).map((app) => memberNamed(app)));
    const chosen =
      input.in === undefined
        ? members.filter((one) => createsByDefault(one.member) && excluded.has(one) === false)
        : [...new Set(input.in)].map(memberNamed);
    if (chosen.length === 0) {
      throw badInput(`That creates the ${concept.name} in no app at all; name the apps with \`in\`.`);
    }
    return chosen;
  };

  const create = async (input: CreateInput): Promise<WriteResult> => {
    const chosen = createTargets(input);
    const id = input.id === undefined ? mintUuid() : normalizeUuid(input.id);
    const results = await Promise.all(
      chosen.map((one) =>
        write(one, ConceptOperation.Create, {
          ...input.shared,
          ...(input.own[one.app] ?? {}),
          [ID_FIELD]: id,
        }),
      ),
    );
    return writeResult(id, results);
  };

  const update = async (input: UpdateInput): Promise<WriteResult> => {
    const id = normalizeUuid(input.id);
    const changes = members.flatMap((one) => {
      const values = { ...input.shared, ...(input.own[one.app] ?? {}) };
      const definitions = one.documents.update.operation.variableDefinitions ?? [];
      const touches = definitions.some((definition) => {
        const field = boundField(concept, definition.variable.name.value);
        return field !== undefined && values[field.name] !== undefined;
      });
      return touches ? [{ one, values: { ...values, [ID_FIELD]: id } }] : [];
    });
    if (changes.length === 0) {
      throw badInput(`The update names no field to change on any ${concept.name} member.`);
    }
    const results = await Promise.all(changes.map(({ one, values }) => write(one, ConceptOperation.Update, values)));
    return writeResult(id, results);
  };

  const attach = async (input: AttachInput): Promise<WriteResult> => {
    const id = normalizeUuid(input.id);
    const target = memberNamed(input.app);
    const owned = new Set(fieldsOwnedBy(concept, input.app).map((field) => field.name));
    const foreign = Object.keys(input.own).filter((name) => owned.has(name) === false);
    if (foreign.length > 0) {
      throw badInput(
        `${input.app} owns no field called ${foreign.join(', ')}. Its own fields: ${[...owned].join(', ')}.`,
      );
    }
    const others = members.filter((one) => one !== target);
    const fetched = await Promise.all(others.map((one) => fetchFrom(one, id)));
    const source = fetched.find((outcome) => outcome.status === PresenceStatus.Present)?.data ?? null;
    if (source === null) {
      throw notFound(`No other upstream has the ${concept.name} ${id} to copy shared fields from.`);
    }
    const sharedValues = Object.fromEntries(shared.map((field) => [field.name, source[field.name] ?? null]));
    const result = await write(target, ConceptOperation.Create, {
      ...sharedValues,
      ...input.own,
      [ID_FIELD]: id,
    });
    return writeResult(id, [result]);
  };

  const removeFrom = async (one: EngineMember, id: string): Promise<AppWriteResult> => {
    const { app } = one;
    const outcome = await run(one, ConceptOperation.Delete, { [ID_FIELD]: id });
    if (outcome.answered) {
      return { app, ok: true, error: null };
    }
    const after = await fetchFrom(one, id);
    const isGone = after.status === PresenceStatus.Missing;
    return isGone ? { app, ok: true, error: null } : { app, ok: false, error: outcome.error };
  };

  const remove = async (requestedId: string): Promise<WriteResult> => {
    const id = normalizeUuid(requestedId);
    const results = await Promise.all(members.map((one) => removeFrom(one, id)));
    return writeResult(id, results);
  };

  return { read, list, create, update, attach, remove };
}
