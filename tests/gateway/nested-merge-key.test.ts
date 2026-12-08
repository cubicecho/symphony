// A merge key whose id goes inside an input object: drizzle-graphql looks one row up through a filter,
// `account(where: { id: { eq: $id } })`, and the gateway has to build that filter from the key it merges on.
import { buildSchema } from 'graphql';
import { createSchema, createYoga } from 'graphql-yoga';
import type { Concept } from '../../server/concepts/concept.ts';
import { composeSupergraph } from '../../server/gateway/compose.ts';
import { createUnifiedGateway, type UnifiedGateway } from '../../server/gateway/gateway.ts';
import type { Source } from '../../server/gateway/sources.ts';
import { applyWiringOverrides, deriveWiring, sourceWiringFields } from '../../server/gateway/wiring.ts';
import { postGraphQL } from '../fixtures/unified-sources.ts';

const PROFILES_SDL = /* GraphQL */ `
  type Profile { id: ID! name: String! }
  type Query { profile(id: ID!): Profile }
`;

/** Shaped as drizzle-graphql generates it: one row through a filter on every column. */
const ROWS_SDL = /* GraphQL */ `
  input IdFilter { eq: ID ne: ID }
  input StringFilter { eq: String }
  input AccountFilters { id: IdFilter plan: StringFilter AND: [AccountFilters!] }
  type Account { id: ID! plan: String! }
  type Query { account(offset: Int, where: AccountFilters): Account accounts(where: AccountFilters): [Account!]! }
`;

const ID = 'a';

const MEMBER: Concept = {
  name: 'Member',
  fields: [],
  members: [
    ['profiles', 'query ($id: ID!) { profile(id: $id) { id name } }'],
    ['rows', 'query ($id: ID!) { account(where: { id: { eq: $id } }) { id plan } }'],
  ].map(([upstream, fetch]) => ({
    upstream: upstream ?? '',
    documents: { fetch: fetch ?? '', create: 'mutation { a }', update: 'mutation { a }', delete: 'mutation { a }' },
  })),
};

/** Every `where` the rows upstream was asked for an account with. */
const rowLookups: unknown[] = [];

const servers = new Map([
  [
    'profiles.test',
    createYoga({
      schema: createSchema({
        typeDefs: PROFILES_SDL,
        resolvers: { Query: { profile: (_: unknown, args: { id: string }) => ({ id: args.id, name: 'Ada' }) } },
      }),
    }),
  ],
  [
    'rows.test',
    createYoga({
      schema: createSchema({
        typeDefs: ROWS_SDL,
        resolvers: {
          Query: {
            account: (_: unknown, args: { where?: { id?: { eq?: string } } }) => {
              rowLookups.push(args.where);
              return args.where?.id?.eq === ID ? { id: ID, plan: 'pro' } : null;
            },
          },
        },
      }),
    }),
  ],
]);

/**
 * Routes a request to the fixture upstream its host names.
 *
 * @param input - The request or its URL.
 * @param [init] - The request's options.
 * @returns The upstream's response.
 */
const fixtureFetch: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  const server = servers.get(new URL(request.url).hostname);
  if (server === undefined) {
    throw new Error(`No fixture upstream at ${request.url}.`);
  }
  return server.fetch(request);
};

let gateway: UnifiedGateway;

beforeAll(async () => {
  const schemas = new Map([
    ['profiles', buildSchema(PROFILES_SDL)],
    ['rows', buildSchema(ROWS_SDL)],
  ]);
  const derived = deriveWiring([MEMBER], schemas);
  expect(derived.problems).toEqual([]);
  const effective = applyWiringOverrides(derived.wiring, []);
  const sources: Source[] = [
    ['profiles', PROFILES_SDL],
    ['rows', ROWS_SDL],
  ].map(([name = '', sdl = '']) => {
    const wiring = effective.find((one) => one.upstream === name);
    if (wiring === undefined) {
      throw new Error(`No wiring was generated for ${name}.`);
    }
    return { name, kind: 'graphql', endpoint: `http://${name}.test/graphql`, sdl, ...sourceWiringFields(wiring) };
  });
  const supergraph = await composeSupergraph(sources, { fetch: fixtureFetch });
  gateway = createUnifiedGateway({ supergraph, fetch: fixtureFetch });
});
afterAll(() => gateway.dispose());

describe('a merge key bound inside a filter', () => {
  it('is derived as a dotted path to the id', () => {
    const { wiring } = deriveWiring([MEMBER], new Map([['rows', buildSchema(ROWS_SDL)]]));
    expect(wiring.find((one) => one.upstream === 'rows')?.mergeKeys).toEqual([
      { type: 'Member', keyField: 'id', lookupField: 'rowsMember', keyArg: 'where.id.eq' },
    ]);
  });

  it('fetches the entity from that upstream with the key inside the filter', async () => {
    rowLookups.length = 0;
    const body = await postGraphQL(gateway.runtime, `{ profilesMember(id: "${ID}") { id name plan } }`);
    expect(body.errors).toBeUndefined();
    expect(body.data?.profilesMember).toEqual({ id: ID, name: 'Ada', plan: 'pro' });
    expect(rowLookups).toEqual([{ id: { eq: ID } }]);
  });

  it('is entered through too, with the filter as the caller writes it', async () => {
    const body = await postGraphQL(gateway.runtime, `{ rowsMember(where: { id: { eq: "${ID}" } }) { plan name } }`);
    expect(body.errors).toBeUndefined();
    expect(body.data?.rowsMember).toEqual({ plan: 'pro', name: 'Ada' });
  });
});
