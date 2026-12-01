// Names that clash in the unified API. Graphs are composed on their own, so two may use one name for different things,
// and composing them as they are would fuse the two or fail. The older source keeps the name; the newer one's is
// prefixed with its source's name (`Team` becomes `HomeTeam`, `createTeam` becomes `homeCreateTeam`), so adding a
// graph never renames what was there. Two sources that should share a type are merged by a wiring override.
//
// Two upstreams that are in no graph are left as they are: clashes between them are the user's to wire.
import {
  type GraphQLNamedType,
  type GraphQLObjectType,
  type GraphQLSchema,
  isEnumType,
  isIntrospectionType,
  isObjectType,
  isScalarType,
  printType,
} from 'graphql';
import { withoutGatewayTypes } from './compose.ts';
import type { SourceWiring } from './wiring.ts';

/** One source of the unified API, as clashes are found across them. */
export interface ClashSource {
  name: string;
  schema: GraphQLSchema;
  /** False for an upstream in no graph. */
  isGraph: boolean;
  /** When it was added: the older source keeps a name. */
  createdAt: Date;
}

/** Who has a name, oldest first. */
interface Claim {
  isGraph: boolean;
  /** The type as printed; empty for a root field. */
  definition: string;
}
type Claims = Map<string, Claim[]>;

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
 * Finds the names that clash across the unified API's sources, and renames the newer source's.
 *
 * @param sources - The sources, in any order.
 * @returns The renames, for each source that has any.
 */
export function clashWiring(sources: readonly ClashSource[]): SourceWiring[] {
  const oldestFirst = [...sources].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.name < b.name ? -1 : 1),
  );
  const types: Claims = new Map();
  const rootFields: Claims = new Map();
  return oldestFirst.flatMap((source) => {
    const { name: upstream, isGraph } = source;
    const schema = isGraph ? withoutGatewayTypes(source.schema) : source.schema;
    const roots = [schema.getQueryType(), schema.getMutationType(), schema.getSubscriptionType()].filter(
      (root): root is GraphQLObjectType => isObjectType(root),
    );
    const clashes = (earlier: readonly Claim[] | undefined, isSame: (claim: Claim) => boolean): boolean =>
      earlier?.some((claim) => (isGraph || claim.isGraph) && isSame(claim) === false) === true;
    const prefix = typePrefix(upstream);

    const own = Object.values(schema.getTypeMap()).filter(
      (type) =>
        isIntrospectionType(type) === false &&
        isScalarType(type) === false &&
        roots.some((root) => root.name === type.name) === false,
    );
    const ownNames = new Set(own.map((type) => type.name));
    const typeRenames: Record<string, string> = {};
    for (const type of own) {
      const isRenamed = clashes(types.get(type.name), (claim) => isSameType(type, claim.definition));
      const unifiedName = isRenamed
        ? freeName(`${prefix}${type.name}`, (name) => types.has(name) || ownNames.has(name))
        : type.name;
      if (isRenamed) {
        typeRenames[type.name] = unifiedName;
      }
      addClaimInPlace(types, unifiedName, { isGraph, definition: printType(type) });
    }

    const fieldRenames: Record<string, string> = {};
    for (const root of roots) {
      const ownFields = root.getFields();
      const kind = rootKindOf(schema, root);
      for (const field of Object.keys(ownFields)) {
        const isRenamed = clashes(rootFields.get(`${kind}.${field}`), () => false);
        const unifiedName = isRenamed
          ? freeName(
              `${prefix.charAt(0).toLowerCase()}${prefix.slice(1)}${capitalize(field)}`,
              (name) => rootFields.has(`${kind}.${name}`) || ownFields[name] !== undefined,
            )
          : field;
        if (isRenamed) {
          fieldRenames[`${root.name}.${field}`] = unifiedName;
        }
        addClaimInPlace(rootFields, `${kind}.${unifiedName}`, { isGraph, definition: '' });
      }
    }

    const hasRenames = Object.keys(typeRenames).length > 0 || Object.keys(fieldRenames).length > 0;
    return hasRenames ? [{ upstream, renames: { types: typeRenames, fields: fieldRenames }, mergeKeys: [] }] : [];
  });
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
