// Names that clash in a composition. Sources are written on their own, so two may use one name for different things,
// and composing them as they are would fuse the two or fail. The first source to claim a name keeps it; a later one's
// is prefixed with its source's name (`Team` becomes `HomeTeam`, `createTeam` becomes `homeCreateTeam`).
//
// In the unified API the sources are the graphs, and the upstreams in no graph, oldest first, so adding a graph never
// renames what was there. Two upstreams that are in no graph are left as they are: clashes between them are the
// user's to wire. Two sources that should share a type are merged by a wiring override.
//
// In a graph the sources are its upstreams and its concept subgraph. The concept subgraph comes first, so the API a
// concept generates keeps its names, then the upstreams oldest first. The entity types its concepts merge, and the
// lookups they merge through, are one thing across the graph and are never renamed: a source's other type of the same
// name is. A merged type's field that two sources give different types (after these renames) is prefixed the same
// way in the later source; its key field never is.
import {
  type GraphQLField,
  type GraphQLNamedType,
  type GraphQLObjectType,
  type GraphQLSchema,
  type GraphQLType,
  isEnumType,
  isIntrospectionType,
  isObjectType,
  isScalarType,
  printType,
} from 'graphql';
import { withoutGatewayTypes } from './compose.ts';
import { CONCEPT_SOURCE_NAME, compareNames, type SourceWiring } from './wiring.ts';

/** One source of the unified API, as clashes are found across them. */
export interface ClashSource {
  name: string;
  schema: GraphQLSchema;
  /** False for an upstream in no graph. */
  isGraph: boolean;
  /** When it was added: the older source keeps a name. */
  createdAt: Date;
}

/** One upstream of a graph, as clashes are found between them. */
export type GraphClashSource = Omit<ClashSource, 'isGraph'>;

/** A source as the clash pass reads it, in the order names are claimed. */
interface Claimant {
  upstream: string;
  schema: GraphQLSchema;
  /** True when its names clash with every other source's; false when only with those whose names do. */
  clashesWithAll: boolean;
  /** Its wiring so far: what it is renamed to, and the types it merges. Clash renames are added to it. */
  wiring: SourceWiring;
}

/** Who has a name, in claim order. */
interface Claim {
  clashesWithAll: boolean;
  /** The type as printed; empty for a root field, or for a merged type. */
  definition: string;
}
type Claims = Map<string, Claim[]>;

/** The claim on a name a concept merges: it clashes with every other use of the name. */
const MERGED_CLAIM: Claim = { clashesWithAll: true, definition: '' };

/** A merged type's field as the composer compares it across sources. */
interface FieldSignature {
  /** Its type, by unified names, without non-null. */
  type: string;
  /** Each argument's type, the same way, by name. */
  args: ReadonlyMap<string, string>;
}

/** Every GraphQL name in a printed type reference. */
const GRAPHQL_NAME = /[_A-Za-z][_0-9A-Za-z]*/g;

/** The non-null marker in a printed type reference. */
const NON_NULL = '!';

/** What separates the words of a source's name. */
const WORD_SEPARATOR = /[^A-Za-z0-9]+/;

/**
 * Capitalizes a word.
 *
 * @param word - The word.
 * @returns The same with its first letter in upper case.
 */
function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/**
 * Turns a source's name into the prefix of its types, a GraphQL name of its own.
 *
 * @param name - The source's name.
 * @returns The prefix in PascalCase.
 */
function typePrefix(name: string): string {
  const prefix = name.split(WORD_SEPARATOR).map(capitalize).join('');
  const startsWithLetter = /^[A-Za-z]/.test(prefix);
  return startsWithLetter ? prefix : `U${prefix}`;
}

/**
 * Picks a name nobody has.
 *
 * @param base - The name wanted.
 * @param isTaken - Whether a name is had already.
 * @returns The name, numbered when it has to be.
 */
function freeName(base: string, isTaken: (name: string) => boolean): string {
  let candidate = base;
  for (let suffix = 2; isTaken(candidate); suffix += 1) {
    candidate = `${base}${suffix}`;
  }
  return candidate;
}

/**
 * Adds a claim to a name.
 *
 * @param claims - Filled in.
 * @param name - The name.
 * @param claim - Who has it.
 */
function addClaimInPlace(claims: Claims, name: string, claim: Claim): void {
  claims.set(name, [...(claims.get(name) ?? []), claim]);
}

/**
 * Tells whether two sources may have one type between them: only an enum both define the same. The composer refuses
 * an object type two sources resolve as soon as any type is merged by key.
 *
 * @param type - One source's type.
 * @param other - The other's, as printed.
 * @returns True when it is one type.
 */
function isSameType(type: GraphQLNamedType, other: string): boolean {
  return isEnumType(type) && printType(type) === other;
}

/**
 * Describes a field's type and arguments as the composer compares them across sources: by unified type names, and
 * leaving out non-null, which may differ between sources.
 *
 * @param field - A field of a merged type.
 * @param typeRenames - The source's type renames, clash renames included.
 * @returns Its signature.
 */
function signatureOf(field: GraphQLField<unknown, unknown>, typeRenames: Readonly<Record<string, string>>) {
  const unified = (type: GraphQLType): string =>
    String(type)
      .replaceAll(NON_NULL, '')
      .replace(GRAPHQL_NAME, (name) => typeRenames[name] ?? name);
  return {
    type: unified(field.type),
    args: new Map(field.args.map((argument) => [argument.name, unified(argument.type)])),
  };
}

/**
 * Tells whether two sources' copies of a merged type's field compose as one: the same type, and the same type for
 * every argument both have. An argument only one has is left out of the composed field.
 *
 * @param a - One copy.
 * @param b - The other.
 * @returns True when they compose.
 */
function isSameSignature(a: FieldSignature, b: FieldSignature): boolean {
  return (
    a.type === b.type && [...a.args].every(([name, type]) => b.args.has(name) === false || b.args.get(name) === type)
  );
}

/**
 * Says which operation a root type is, since upstreams may name theirs differently.
 *
 * @param schema - The schema.
 * @param root - One of its root types.
 * @returns `query`, `mutation` or `subscription`.
 */
function rootKindOf(schema: GraphQLSchema, root: GraphQLObjectType): string {
  if (root === schema.getQueryType()) {
    return 'query';
  }
  return root === schema.getMutationType() ? 'mutation' : 'subscription';
}

/**
 * Finds the names that clash across sources, and prefixes every claimant's after the first.
 *
 * @param claimants - The sources, in the order they claim names.
 * @returns Each claimant's wiring, its clash renames added, in the same order.
 */
function renameClashes(claimants: readonly Claimant[]): SourceWiring[] {
  const types: Claims = new Map();
  const rootFields: Claims = new Map();
  /** The signatures of a merged type's fields, by `Type.field` after renames. */
  const entityFields = new Map<string, FieldSignature[]>();
  // Merged names are claimed before any other, so whichever source comes first, the merged one keeps the name.
  for (const { wiring } of claimants) {
    for (const mergeKey of wiring.mergeKeys) {
      addClaimInPlace(types, mergeKey.type, MERGED_CLAIM);
      addClaimInPlace(rootFields, `query.${mergeKey.lookupField}`, MERGED_CLAIM);
    }
  }
  return claimants.map(({ upstream, schema, clashesWithAll, wiring }) => {
    const roots = [schema.getQueryType(), schema.getMutationType(), schema.getSubscriptionType()].filter(
      (root): root is GraphQLObjectType => isObjectType(root),
    );
    const clashes = (earlier: readonly Claim[] | undefined, isSame: (claim: Claim) => boolean): boolean =>
      earlier?.some((claim) => (clashesWithAll || claim.clashesWithAll) && isSame(claim) === false) === true;
    const prefix = typePrefix(upstream);
    const mergedTypes = new Set(wiring.mergeKeys.map((mergeKey) => mergeKey.type));
    const lookupFields = new Set(wiring.mergeKeys.map((mergeKey) => mergeKey.lookupField));

    const own = Object.values(schema.getTypeMap()).filter(
      (type) =>
        isIntrospectionType(type) === false &&
        isScalarType(type) === false &&
        roots.some((root) => root.name === type.name) === false,
    );
    const typeRenames: Record<string, string> = { ...wiring.renames.types };
    const ownNames = new Set(own.map((type) => typeRenames[type.name] ?? type.name));
    for (const type of own) {
      const name = typeRenames[type.name] ?? type.name;
      if (mergedTypes.has(name)) {
        continue;
      }
      const isRenamed = clashes(types.get(name), (claim) => isSameType(type, claim.definition));
      const unifiedName = isRenamed
        ? freeName(`${prefix}${name}`, (candidate) => types.has(candidate) || ownNames.has(candidate))
        : name;
      if (isRenamed) {
        typeRenames[type.name] = unifiedName;
      }
      addClaimInPlace(types, unifiedName, { clashesWithAll, definition: printType(type) });
    }

    const fieldRenames: Record<string, string> = { ...wiring.renames.fields };
    for (const type of own.filter((one): one is GraphQLObjectType => isObjectType(one))) {
      const name = typeRenames[type.name] ?? type.name;
      const keyFields = new Set(
        wiring.mergeKeys.filter((mergeKey) => mergeKey.type === name).map((mergeKey) => mergeKey.keyField),
      );
      if (keyFields.size === 0) {
        continue;
      }
      const ownFields = Object.values(type.getFields()).map((field) => ({
        field: field.name,
        name: fieldRenames[`${type.name}.${field.name}`] ?? field.name,
        signature: signatureOf(field, typeRenames),
      }));
      const ownFieldNames = new Set(ownFields.map((one) => one.name));
      for (const { field, name: fieldName, signature } of ownFields) {
        if (keyFields.has(fieldName)) {
          continue;
        }
        const earlier = entityFields.get(`${name}.${fieldName}`) ?? [];
        const isRenamed = earlier.some((other) => isSameSignature(signature, other) === false);
        const unifiedName = isRenamed
          ? freeName(
              `${prefix.charAt(0).toLowerCase()}${prefix.slice(1)}${capitalize(fieldName)}`,
              (candidate) => entityFields.has(`${name}.${candidate}`) || ownFieldNames.has(candidate),
            )
          : fieldName;
        if (isRenamed) {
          fieldRenames[`${type.name}.${field}`] = unifiedName;
        }
        const key = `${name}.${unifiedName}`;
        entityFields.set(key, [...(entityFields.get(key) ?? []), signature]);
      }
    }

    for (const root of roots) {
      const kind = rootKindOf(schema, root);
      const ownFields = Object.keys(root.getFields()).map((field) => ({
        field,
        name: fieldRenames[`${root.name}.${field}`] ?? field,
      }));
      const ownFieldNames = new Set(ownFields.map((one) => one.name));
      for (const { field, name } of ownFields) {
        const isMergeLookup = kind === 'query' && lookupFields.has(name);
        if (isMergeLookup) {
          continue;
        }
        const isRenamed = clashes(rootFields.get(`${kind}.${name}`), () => false);
        const unifiedName = isRenamed
          ? freeName(
              `${prefix.charAt(0).toLowerCase()}${prefix.slice(1)}${capitalize(name)}`,
              (candidate) => rootFields.has(`${kind}.${candidate}`) || ownFieldNames.has(candidate),
            )
          : name;
        if (isRenamed) {
          fieldRenames[`${root.name}.${field}`] = unifiedName;
        }
        addClaimInPlace(rootFields, `${kind}.${unifiedName}`, { clashesWithAll, definition: '' });
      }
    }
    return { upstream, renames: { types: typeRenames, fields: fieldRenames }, mergeKeys: wiring.mergeKeys };
  });
}

/**
 * Tells whether a wiring does anything.
 *
 * @param wiring - A source's wiring.
 * @returns True when it renames something or merges a type.
 */
function hasWiring(wiring: SourceWiring): boolean {
  const { types, fields } = wiring.renames;
  return Object.keys(types).length > 0 || Object.keys(fields).length > 0 || wiring.mergeKeys.length > 0;
}

/**
 * Orders sources oldest first, and by name when two were added at once.
 *
 * @param sources - Sources with when they were added.
 * @returns A sorted copy.
 */
function oldestFirst<T extends { name: string; createdAt: Date }>(sources: readonly T[]): T[] {
  return [...sources].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || compareNames(a.name, b.name));
}

/**
 * Makes an empty wiring.
 *
 * @param upstream - The source's name.
 * @returns Wiring that renames and merges nothing.
 */
function emptyWiring(upstream: string): SourceWiring {
  return { upstream, renames: { types: {}, fields: {} }, mergeKeys: [] };
}

/**
 * Finds the names that clash across the unified API's sources, and renames the newer source's.
 *
 * @param sources - The sources, in any order.
 * @returns The renames, for each source that has any.
 */
export function clashWiring(sources: readonly ClashSource[]): SourceWiring[] {
  const claimants = oldestFirst(sources).map((source) => ({
    upstream: source.name,
    schema: source.isGraph ? withoutGatewayTypes(source.schema) : source.schema,
    clashesWithAll: source.isGraph,
    wiring: emptyWiring(source.name),
  }));
  return renameClashes(claimants).filter(hasWiring);
}

/**
 * Adds a graph's clash renames to the wiring its concepts generate: names its sources share are prefixed in all but
 * the first source to have them, the concept subgraph first and then the upstreams oldest first. Merged entity types
 * and their lookups keep their names.
 *
 * @param upstreams - The graph's upstreams that have a schema, in any order.
 * @param conceptSubgraph - The schema the graph's concepts generate, or null when they generate none.
 * @param generated - The concepts' wiring, from deriveWiring.
 * @returns Every source's wiring that has any, or that the concepts list, sorted by source name.
 */
export function graphClashWiring(
  upstreams: readonly GraphClashSource[],
  conceptSubgraph: GraphQLSchema | null,
  generated: readonly SourceWiring[],
): SourceWiring[] {
  const generatedOf = (name: string) => generated.find((one) => one.upstream === name) ?? emptyWiring(name);
  const sources = [
    ...(conceptSubgraph === null ? [] : [{ name: CONCEPT_SOURCE_NAME, schema: conceptSubgraph }]),
    ...oldestFirst(upstreams),
  ];
  const claimants = sources.map(({ name, schema }) => ({
    upstream: name,
    schema,
    clashesWithAll: true,
    wiring: generatedOf(name),
  }));
  const wired = renameClashes(claimants);
  const isListed = (wiring: SourceWiring) => generated.some((one) => one.upstream === wiring.upstream);
  const claimed = new Set(sources.map((source) => source.name));
  const unclaimed = generated.filter((wiring) => claimed.has(wiring.upstream) === false);
  return [...wired.filter((wiring) => hasWiring(wiring) || isListed(wiring)), ...unclaimed].sort((a, b) =>
    compareNames(a.upstream, b.upstream),
  );
}
