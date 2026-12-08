// Which names the unified API, and a graph, rename, over schemas alone.
import { buildSchema } from 'graphql';
import { composeSupergraph } from '../../server/gateway/compose.ts';
import {
  type ClashSource,
  clashWiring,
  type GraphClashSource,
  graphClashWiring,
} from '../../server/gateway/name-clashes.ts';
import type { Source } from '../../server/gateway/sources.ts';
import {
  applyWiringOverrides,
  CONCEPT_SOURCE_NAME,
  type SourceWiring,
  sourceWiringFields,
} from '../../server/gateway/wiring.ts';

/**
 * Describes a source.
 *
 * @param name - Its name.
 * @param year - When it was added.
 * @param sdl - Its schema.
 * @param [isGraph] - False for an upstream in no graph.
 * @returns The source.
 */
function source(name: string, year: number, sdl: string, isGraph = true): ClashSource {
  return { name, schema: buildSchema(sdl), isGraph, createdAt: new Date(Date.UTC(year, 0)) };
}

const TEAM = 'type Team { id: ID! } type Query { team: Team }';

describe('clashing names', () => {
  it('are renamed in the newer source, whatever order the sources come in', () => {
    const expected = [
      {
        upstream: 'my-home',
        renames: { types: { Team: 'MyHomeTeam' }, fields: { 'Query.team': 'myHomeTeam' } },
        mergeKeys: [],
      },
    ];
    expect(clashWiring([source('work', 2020, TEAM), source('my-home', 2021, TEAM)])).toEqual(expected);
    expect(clashWiring([source('my-home', 2021, TEAM), source('work', 2020, TEAM)])).toEqual(expected);
  });

  it('between an upstream in no graph and a graph are renamed in the newer, and between two such upstreams in neither', () => {
    const direct = source('shop floor', 2021, TEAM, false);
    expect(clashWiring([source('work', 2020, TEAM), direct]).map((one) => one.upstream)).toEqual(['shop floor']);
    expect(clashWiring([source('work', 2022, TEAM), direct]).map((one) => one.upstream)).toEqual(['work']);
    expect(clashWiring([source('other', 2020, TEAM, false), direct])).toEqual([]);
  });

  it('do not take a name the source, or an earlier one, already has', () => {
    const taken = 'type Team { id: ID! } type HomeTeam { id: ID! } type Query { team: Team homeTeam: HomeTeam }';
    expect(clashWiring([source('work', 2020, TEAM), source('home', 2021, taken)])[0]?.renames).toEqual({
      types: { Team: 'HomeTeam2' },
      fields: { 'Query.team': 'homeTeam2' },
    });
  });

  it('leave scalars, and enums defined the same', () => {
    const same = 'scalar Date enum Size { S L } type Query { a: Date b: Size }';
    const renames = clashWiring([source('work', 2020, same), source('home', 2021, same)])[0]?.renames;
    expect(renames?.types).toEqual({});
    const other = 'enum Size { S M } type Query { d: Size }';
    expect(clashWiring([source('work', 2020, same), source('home', 2021, other)])[0]?.renames.types).toEqual({
      Size: 'HomeSize',
    });
  });
});

/** Two upstreams that both keep a Team, and share other names besides. */
const WORK_SDL = /* GraphQL */ `
  type Provider { name: String! }
  type Team { id: ID! name: String! providers: [Provider!]! }
  type Query { team(id: ID!): Team providers: [Provider!]! }
  type Mutation { createTeam(name: String!): Team deleteProvider(name: String!): Boolean! }
`;
const HOME_SDL = /* GraphQL */ `
  type Provider { id: ID! }
  type Team { id: ID! name: String! providers: [Provider!]! }
  type Query { team(id: ID!): Team providers: [Provider!]! }
  type Mutation { createTeam(slug: String!): Team deleteProvider(id: ID!): Provider }
`;
/** What a Team concept generates over them. */
const CONCEPT_SDL = /* GraphQL */ `
  type Team { id: ID! name: String }
  type Query { team(id: ID!): Team }
  type Mutation { createTeam(name: String!): Team }
`;

/**
 * Builds the wiring a Team concept over work and home generates: each Team merged through its own lookup.
 *
 * @returns The generated wiring, by source.
 */
function teamWiring(): SourceWiring[] {
  const merged = (upstream: string, lookupField: string): SourceWiring => ({
    upstream,
    renames: { types: {}, fields: upstream === CONCEPT_SOURCE_NAME ? {} : { 'Query.team': lookupField } },
    mergeKeys: [{ type: 'Team', keyField: 'id', lookupField }],
  });
  return [merged('home', 'homeTeam'), merged(CONCEPT_SOURCE_NAME, 'team'), merged('work', 'workTeam')];
}

/**
 * Describes a graph's upstream.
 *
 * @param name - Its name.
 * @param year - When it was added.
 * @param sdl - Its schema.
 * @returns The upstream.
 */
function upstream(name: string, year: number, sdl: string): GraphClashSource {
  return { name, schema: buildSchema(sdl), createdAt: new Date(Date.UTC(year, 0)) };
}

describe('clashing names in a graph', () => {
  const wiring = graphClashWiring(
    [upstream('home', 2021, HOME_SDL), upstream('work', 2020, WORK_SDL)],
    buildSchema(CONCEPT_SDL),
    teamWiring(),
  );
  const wiringOf = (name: string) => wiring.find((one) => one.upstream === name);

  it("leave the concept's API, the merged type and its lookups as they are", () => {
    expect(wiringOf(CONCEPT_SOURCE_NAME)?.renames).toEqual({ types: {}, fields: {} });
    expect(wiringOf('work')?.renames.types).toEqual({});
    expect(wiringOf('home')?.renames.fields['Query.team']).toBe('homeTeam');
    expect(wiringOf('work')?.renames.fields['Query.team']).toBe('workTeam');
  });

  it('prefix the root fields the concept, or an older upstream, has', () => {
    expect(wiringOf('work')?.renames.fields).toEqual({
      'Query.team': 'workTeam',
      'Mutation.createTeam': 'workCreateTeam',
    });
    expect(wiringOf('home')?.renames.fields).toMatchObject({
      'Mutation.createTeam': 'homeCreateTeam',
      'Mutation.deleteProvider': 'homeDeleteProvider',
      'Query.providers': 'homeProviders',
    });
  });

  it("prefix a newer upstream's other types, and a merged type's field whose type differs because of it", () => {
    expect(wiringOf('home')?.renames.types).toEqual({ Provider: 'HomeProvider' });
    expect(wiringOf('home')?.renames.fields['Team.providers']).toBe('homeProviders');
    expect(wiringOf('home')?.renames.fields['Team.name']).toBeUndefined();
    expect(wiringOf('home')?.renames.fields['Team.id']).toBeUndefined();
  });

  it('compose', async () => {
    const effective = applyWiringOverrides(wiring, []);
    const fields = (name: string) => {
      const found = effective.find((one) => one.upstream === name);
      return found === undefined ? {} : sourceWiringFields(found);
    };
    const sources: Source[] = [
      { name: 'work', kind: 'graphql', endpoint: 'http://work.test/graphql', sdl: WORK_SDL, ...fields('work') },
      { name: 'home', kind: 'graphql', endpoint: 'http://home.test/graphql', sdl: HOME_SDL, ...fields('home') },
      { name: CONCEPT_SOURCE_NAME, kind: 'schema', schema: buildSchema(CONCEPT_SDL), ...fields(CONCEPT_SOURCE_NAME) },
    ];
    await expect(composeSupergraph(sources)).resolves.toMatchObject({ sdl: expect.stringContaining('homeProviders') });
  });

  it('list an upstream the concepts generate wiring for even when it renames nothing', () => {
    const quiet = graphClashWiring([upstream('work', 2020, WORK_SDL)], null, [
      { upstream: 'work', renames: { types: {}, fields: {} }, mergeKeys: [] },
    ]);
    expect(quiet.map((one) => one.upstream)).toEqual(['work']);
  });
});
