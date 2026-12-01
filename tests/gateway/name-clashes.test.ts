// Which names the unified API renames, over schemas alone.
import { buildSchema } from 'graphql';
import { type ClashSource, clashWiring } from '../../server/gateway/name-clashes.ts';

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
