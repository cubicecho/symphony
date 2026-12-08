// Generates the SDL of the concept subgraph: per concept, the inputs its mutations take, its presence and
// write-result types, a query, a list query when a member can list, and four mutations. Every entity is keyed by
// its Symphony UUID, `id`, typed as its members type their ids so the gateway can merge on it: `UUID!` for
// cubicecho members, whose `UUID` scalar the subgraph then declares under the same name, else `ID!` or `String!`.
// Field types come from the variables that bind each field (validate.ts); an upstream input, enum or scalar
// an owned field uses is copied under a member prefix.
import {
  type ASTNode,
  type GraphQLSchema,
  Kind,
  type NamedTypeNode,
  parse,
  print,
  printType,
  specifiedScalarTypes,
  type TypeNode,
  type VariableDefinitionNode,
  visit,
} from 'graphql';
import { CONCEPT_LIST_DEFAULTS } from '../core/defaults.ts';
import {
  type Concept,
  type ConceptField,
  ConceptOperation,
  FieldMode,
  fieldsOwnedBy,
  ID_FIELD,
  isListable,
  lowerFirst,
  memberApp,
  memberArgumentName,
  memberEnumValue,
  memberTypeName,
  PRESENCE_FIELD,
  type RequiredOperation,
  UUID_SCALAR,
} from './concept.ts';
import {
  boundField,
  conceptIdType,
  isRequiredVariable,
  type MemberDocuments,
  memberDocuments,
  nullableType,
} from './validate.ts';

/** The types every concept shares, written once however many concepts there are. */
const COMMON_SDL = /* GraphQL */ `
"Any JSON value."
scalar JSON

"How one member upstream holds an entity."
enum PresenceStatus {
  "It has the entity, and its shared fields match the first member that has it."
  PRESENT
  "Its fetch found nothing with the id."
  MISSING
  "It has the entity, but a shared field differs."
  DRIFTED
  "Its fetch failed."
  ERROR
}

"A shared field whose value differs between members."
type FieldDrift {
  field: String!
  "The value in the first member that has the entity."
  expected: JSON
  "The value in this member."
  actual: JSON
}

"What one member upstream did with a write."
type AppWriteResult {
  "The upstream's name."
  app: String!
  ok: Boolean!
  "Why it failed, when it did."
  error: String
}
`;

/** The UUID scalar, declared when a concept's members type their ids with it. */
const UUID_SDL = `"A UUID in its canonical text form, such as 3f2b8c1e-9d4a-4c6b-8e2f-1a7d5c9b0e44."\nscalar ${UUID_SCALAR}`;

/** A Query field every subgraph has, so a subgraph with no concepts is still a valid schema. */
export const SERVED_CONCEPTS_FIELD = 'concepts';

/** Names of the scalars every schema has, which need no copy. */
const BUILT_IN_SCALARS = new Set(specifiedScalarTypes.map((scalar) => scalar.name));

/** The names generated for one concept. */
export interface ConceptNames {
  /** The concept's object type: `Team`. */
  type: string;
  /** Its query field: `team`. */
  query: string;
  /** Its list query field: `teamList`. */
  list: string;
  app: string;
  presence: string;
  writeResult: string;
  shared: string;
  sharedPatch: string;
  /** Its mutations, noun first: `teamCreate`, and likewise the other three. */
  create: string;
  update: string;
  attach: string;
  delete: string;
  /** `TeamBillingOwn`: the create input of one member's owned fields, by its name (memberApp). */
  own: (app: string) => string;
  ownPatch: (app: string) => string;
}

/**
 * Names everything generated for a concept, so the generator and the resolvers agree.
 *
 * The list and the mutations put the noun first (`teamList`, `teamCreate`). Members are often generated APIs, and
 * those put the verb first (drizzle-graphql's `createTeam`, `updateTeam`, `deleteTeam`) or pluralize the noun
 * (`teams`, `teamsAggregate`), with their own arguments and results. A concept field of the same name would stop
 * the graph composing: wiring renames a member's lookup out of the way, and no other root field.
 *
 * @param concept - The concept, or just its name.
 * @returns Its type, input and field names.
 */
export function conceptNames(concept: Pick<Concept, 'name'>): ConceptNames {
  const { name } = concept;
  const field = lowerFirst(name);
  return {
    type: name,
    query: field,
    list: `${field}List`,
    app: `${name}App`,
    presence: `${name}Presence`,
    writeResult: `${name}WriteResult`,
    shared: `${name}Shared`,
    sharedPatch: `${name}SharedPatch`,
    create: `${field}Create`,
    update: `${field}Update`,
    attach: `${field}Attach`,
    delete: `${field}Delete`,
    own: (app) => `${name}${memberTypeName(app)}Own`,
    ownPatch: (app) => `${name}${memberTypeName(app)}OwnPatch`,
  };
}

/** The upstream types copied for one member, by their new name. */
type CopiedTypes = Map<string, string>;

/**
 * Renames every non-built-in type an AST names, and copies each from the member's schema.
 *
 * @param node - A type reference or a type definition.
 * @param prefix - The member prefix, `TeamBilling`.
 * @param schema - The member's schema.
 * @param copies - Copies made so far; this adds to it.
 * @returns The node with its named types renamed.
 */
function renameTypes<T extends ASTNode>(node: T, prefix: string, schema: GraphQLSchema, copies: CopiedTypes): T {
  const referenced: string[] = [];
  const renamed = visit(node, {
    NamedType(named: NamedTypeNode): NamedTypeNode | undefined {
      if (BUILT_IN_SCALARS.has(named.name.value)) {
        return undefined;
      }
      referenced.push(named.name.value);
      return { ...named, name: { kind: Kind.NAME, value: `${prefix}_${named.name.value}` } };
    },
  });
  for (const name of referenced) {
    copyType(name, prefix, schema, copies);
  }
  return renamed;
}

/**
 * Copies an upstream input, enum or scalar type under a member prefix, with the types it uses.
 *
 * @param name - The type's name in the upstream.
 * @param prefix - The member prefix.
 * @param schema - The member's schema.
 * @param copies - Copies made so far; this adds to it.
 * @throws When the schema has no such type, which validation would have caught.
 */
function copyType(name: string, prefix: string, schema: GraphQLSchema, copies: CopiedTypes): void {
  const copyName = `${prefix}_${name}`;
  if (copies.has(copyName)) {
    return;
  }
  const type = schema.getType(name);
  if (type === undefined || type === null) {
    throw new Error(`The upstream schema has no type ${name}. Run validateConcepts first.`);
  }
  // Claimed before recursing, so input types that refer to each other copy once.
  copies.set(copyName, '');
  const [definition] = parse(printType(type)).definitions;
  if (definition === undefined || 'name' in definition === false || definition.name === undefined) {
    throw new Error(`Could not copy the upstream type ${name}.`);
  }
  const renamed = renameTypes(definition, prefix, schema, copies);
  copies.set(copyName, print({ ...renamed, name: { kind: Kind.NAME, value: copyName } }));
}

/**
 * Finds the variable that binds one field in a document.
 *
 * @param concept - The concept.
 * @param documents - A member's documents.
 * @param operation - Which document.
 * @param field - The field.
 * @returns Its definition, or undefined when the document does not bind it.
 */
function bindingOf(
  concept: Concept,
  documents: MemberDocuments,
  operation: RequiredOperation,
  field: ConceptField,
): VariableDefinitionNode | undefined {
  const definitions = documents[operation].operation.variableDefinitions ?? [];
  return definitions.find((definition) => boundField(concept, definition.variable.name.value) === field);
}

/**
 * Prints an input field line from a variable's type.
 *
 * @param name - The field's name.
 * @param type - The (renamed) variable type.
 * @param isRequired - Whether the input field keeps the type's outer `!`.
 * @returns `name: Type`.
 */
function inputLine(name: string, type: TypeNode, isRequired: boolean): string {
  const typeText = isRequired ? print(type) : print(nullableType(type));
  return `  ${name}: ${typeText}`;
}

/** What the generator knows about one member of a concept. */
interface MemberPlan {
  /** Its name (memberApp). */
  app: string;
  documents: MemberDocuments;
  schema: GraphQLSchema;
}

/** A concept's generated pieces, before they are joined with the others. */
interface ConceptSdl {
  /** The scalar its id is typed with. */
  idType: string;
  types: string[];
  queries: string[];
  mutations: string[];
}

/**
 * Builds one member's `Own` and `OwnPatch` inputs, copying the upstream types they use.
 *
 * @param concept - The concept.
 * @param member - The member.
 * @returns The input definitions, and the argument lines that take them on create and update.
 */
function ownInputs(concept: Concept, member: MemberPlan): { types: string[]; createArg: string; updateArg: string } {
  const names = conceptNames(concept);
  const prefix = `${concept.name}${memberTypeName(member.app)}`;
  const copies: CopiedTypes = new Map();
  const owned = fieldsOwnedBy(concept, member.app);
  const lines = (operation: RequiredOperation, isPatch: boolean) =>
    owned.flatMap((field) => {
      const definition = bindingOf(concept, member.documents, operation, field);
      if (definition === undefined) {
        return [];
      }
      const type = renameTypes(definition.type, prefix, member.schema, copies);
      return [inputLine(field.name, type, isPatch === false && isRequiredVariable(definition))];
    });
  const createLines = lines(ConceptOperation.Create, false);
  const updateLines = lines(ConceptOperation.Update, true);
  const argument = memberArgumentName(member.app);
  const types: string[] = [];
  let createArg = '';
  let updateArg = '';
  if (createLines.length > 0) {
    types.push(
      `"${member.app}'s own fields, on create."\ninput ${names.own(member.app)} {\n${createLines.join('\n')}\n}`,
    );
    createArg = `${argument}: ${names.own(member.app)}`;
  }
  if (updateLines.length > 0) {
    types.push(
      `"${member.app}'s own fields, on update. Leave one out to keep it."\ninput ${names.ownPatch(member.app)} {\n${updateLines.join('\n')}\n}`,
    );
    updateArg = `${argument}: ${names.ownPatch(member.app)}`;
  }
  return { types: [...types, ...copies.values()], createArg, updateArg };
}

/**
 * Generates one concept's types, query and mutations.
 *
 * @param concept - A validated concept.
 * @param schemas - Each upstream's schema.
 * @returns Its SDL pieces.
 */
function generateConcept(concept: Concept, schemas: ReadonlyMap<string, GraphQLSchema>): ConceptSdl {
  const names = conceptNames(concept);
  const members: MemberPlan[] = concept.members.map((member) => {
    const schema = schemas.get(member.upstream);
    if (schema === undefined) {
      throw new Error(`There is no schema for ${member.upstream}. Run validateConcepts first.`);
    }
    return { app: memberApp(member), documents: memberDocuments(member), schema };
  });
  const shared = concept.fields.filter((field) => field.mode === FieldMode.Shared);
  // Shared types are built-in scalars and agree across members (validate.ts), so any create says them.
  const createBindings = (field: ConceptField) =>
    members.flatMap((member) => bindingOf(concept, member.documents, ConceptOperation.Create, field) ?? []);
  const typeOf = (field: ConceptField) => {
    const [first] = createBindings(field);
    if (first === undefined) {
      throw new Error(`No create document binds ${concept.name}.${field.name}. Run validateConcepts first.`);
    }
    return print(nullableType(first.type));
  };
  const idType = conceptIdType(concept, schemas);
  const idLine = `  "The entity's Symphony UUID, the same in every upstream."\n  ${ID_FIELD}: ${idType}!`;
  const requiredShared = shared.filter((field) => createBindings(field).some(isRequiredVariable));
  const sharedLines = shared.map((field) => {
    const isRequired = requiredShared.includes(field);
    return `  ${field.name}: ${typeOf(field)}${isRequired ? '!' : ''}`;
  });
  const patchLines = shared.map((field) => `  ${field.name}: ${typeOf(field)}`);
  const own = members.map((member) => ownInputs(concept, member));
  const appValues = concept.members.map((member) => `  ${memberEnumValue(memberApp(member))}`);

  const types = [
    `"The upstreams a ${concept.name} can live in."\nenum ${names.app} {\n${appValues.join('\n')}\n}`,
    `"How one upstream holds a ${concept.name}."\ntype ${names.presence} {\n  app: ${names.app}!\n  status: PresenceStatus!\n  drift: [FieldDrift!]!\n  "Why the fetch failed, when it did."\n  error: String\n  "What the upstream's fetch returned."\n  data: JSON\n}`,
    `type ${names.type} {\n${[idLine, ...shared.map((field) => `  ${field.name}: ${typeOf(field)}`)].join('\n')}\n  "Every member upstream, and how it holds this ${concept.name}."\n  ${PRESENCE_FIELD}: [${names.presence}!]!\n}`,
    `"What a write to a ${concept.name} did in each upstream. Nothing is rolled back."\ntype ${names.writeResult} {\n${idLine}\n  results: [AppWriteResult!]!\n  "True when any upstream failed."\n  partial: Boolean!\n}`,
    ...own.flatMap((member) => member.types),
  ];
  const hasShared = sharedLines.length > 0;
  if (hasShared) {
    types.push(`"The shared fields of a new ${concept.name}."\ninput ${names.shared} {\n${sharedLines.join('\n')}\n}`);
  }
  if (hasShared) {
    types.push(
      `"Shared fields to change on every upstream. Leave one out to keep it."\ninput ${names.sharedPatch} {\n${patchLines.join('\n')}\n}`,
    );
  }
  const sharedArg = requiredShared.length > 0 ? `shared: ${names.shared}!` : `shared: ${names.shared}`;
  const createArgs = [
    `${ID_FIELD}: ${idType}`,
    ...(hasShared ? [sharedArg] : []),
    ...own.map((member) => member.createArg),
    `in: [${names.app}!]`,
    `except: [${names.app}!]`,
  ];
  const updateArgs = [
    `${ID_FIELD}: ${idType}!`,
    ...(hasShared ? [`shared: ${names.sharedPatch}`] : []),
    ...own.map((member) => member.updateArg),
  ];
  const argList = (args: string[]) => args.filter((arg) => arg.length > 0).join(', ');
  const { defaultPageSize, maxPageSize } = CONCEPT_LIST_DEFAULTS;
  const listQuery = `  "${concept.name}s the upstreams list, each read from every upstream: the ids of each upstream with a list, in upstream order without repeats. \`limit\` is ${defaultPageSize} when left out, at most ${maxPageSize}."\n  ${names.list}(limit: Int, offset: Int): [${names.type}!]!`;
  return {
    idType,
    types,
    queries: [
      `  "A ${concept.name} by its id, read from every upstream. Null when none has it."\n  ${names.query}(${ID_FIELD}: ${idType}!): ${names.type}`,
      ...(isListable(concept) ? [listQuery] : []),
    ],
    mutations: [
      `  "Creates a ${concept.name} in several upstreams at once, under the UUID \`${ID_FIELD}\` or a new one: exactly the ones in \`in\`, or else every upstream that creates by default, but those in \`except\`."\n  ${names.create}(${argList(createArgs)}): ${names.writeResult}!`,
      `  "Changes shared fields in every upstream, and own fields in their owner."\n  ${names.update}(${argList(updateArgs)}): ${names.writeResult}!`,
      `  "Creates an existing ${concept.name} in one more upstream, copying its shared fields. \`own\` holds that upstream's own fields."\n  ${names.attach}(${ID_FIELD}: ${idType}!, app: ${names.app}!, own: JSON): ${names.writeResult}!`,
      `  "Deletes a ${concept.name} from every upstream. One that has none already counts as done."\n  ${names.delete}(${ID_FIELD}: ${idType}!): ${names.writeResult}!`,
    ],
  };
}

/**
 * Generates the SDL of the subgraph that serves a set of concepts.
 *
 * @param concepts - Concepts that passed validateConcepts with these schemas.
 * @param schemas - Each upstream's schema, by upstream name.
 * @returns The SDL, with one Query and one Mutation type holding every concept's fields.
 */
export function generateConceptSdl(concepts: readonly Concept[], schemas: ReadonlyMap<string, GraphQLSchema>): string {
  const generated = concepts.map((concept) => generateConcept(concept, schemas));
  const types = generated.flatMap((one) => one.types);
  const queries = generated.flatMap((one) => one.queries);
  const mutations = generated.flatMap((one) => one.mutations);
  const servedField = `  "The names of the concepts this subgraph serves."\n  ${SERVED_CONCEPTS_FIELD}: [String!]!`;
  const hasMutations = mutations.length > 0;
  const hasUuidIds = generated.some((one) => one.idType === UUID_SCALAR);
  return [
    COMMON_SDL.trim(),
    ...(hasUuidIds ? [UUID_SDL] : []),
    ...types,
    `type Query {\n${[servedField, ...queries].join('\n')}\n}`,
    ...(hasMutations ? [`type Mutation {\n${mutations.join('\n')}\n}`] : []),
  ].join('\n\n');
}
