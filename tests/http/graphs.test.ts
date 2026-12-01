// Two graphs through the whole app, each with its own concept of the same name, and the unified API composed from them
// and an upstream in neither: names that clash stay apart, writes reach the right graph, and modules pick a graph.
import type { AddressInfo } from 'node:net';
import { sql } from 'drizzle-orm';
import { createSchema, createYoga } from 'graphql-yoga';
import { ErrorCode } from '../../server/core/errors.ts';
import type { OpenedDatabase } from '../../server/db/client.ts';
import type { GraphGateways } from '../../server/gateway/graph-gateways.ts';
import { createApp } from '../../server/http/app.ts';
import { openTestDatabase } from '../db.ts';
import { createMemoUpstream, MEMO_ID, noteConcept } from '../fixtures/memo-upstream.ts';

const WORK_URL = 'http://work.test/graphql';
const HOME_URL = 'http://home.test/graphql';
const CLOCK_URL = 'http://clock.test/graphql';

const ADD_UPSTREAM = 'mutation($input: AddUpstreamInput!) { addUpstream(input: $input) { id } }';
const ADD_GRAPH = 'mutation($input: GraphInput!) { addGraph(input: $input) { id name endpoint } }';
const UPDATE_GRAPH =
  'mutation($id: ID!, $input: GraphInput!) { updateGraph(id: $id, input: $input) { name upstreams { name } } }';
const DELETE_GRAPH = 'mutation($id: ID!) { deleteGraph(id: $id) }';
const SAVE_CONCEPT =
  'mutation($d: JSON!, $graph: String) { saveConcept(definition: $d, graph: $graph) { graph { name } } }';
const SAVE_MODULE = 'mutation($input: SaveModuleInput!) { saveModule(input: $input) { id status errors { message } } }';
const SET_OVERRIDE =
  'mutation($source: String!, $o: JSON!) { setWiringOverride(source: $source, override: $o) { source } }';
const CLEAR_OVERRIDE = 'mutation($source: String!) { clearWiringOverride(source: $source) }';
const UNIFIED_STATUS =
  '{ unifiedStatus { state sources { name kind } problems { kind source message } lastError { message } } }';

/** A module over one graph's concept, under the name the graph itself gives it. */
const NOTE_MODULE = `
import { gql, useQuery } from 'symphony';
import { CardLayout } from '@/components/card-layout';

const NOTE = gql\`query Note { note(id: "${MEMO_ID}") { title } }\`;

export default function Note() {
  const { data } = useQuery(NOTE);
  return <CardLayout title="Note" contentSlot={<p>{data?.note?.title ?? ''}</p>} />;
}
`;

const work = createMemoUpstream();
const home = createMemoUpstream();
const clock = createYoga({
  schema: createSchema({ typeDefs: 'type Query { now: String }', resolvers: { Query: { now: () => 'noon' } } }),
  logging: false,
});

let opened: OpenedDatabase;
let gateways: GraphGateways;
let base = '';
let close: () => void = () => {};
let workId = '';
let homeId = '';

/**
 * Posts one operation to a path of the app.
 *
 * @param path - `/graphql`, or where a graph or the unified API is served.
 * @param query - The document.
 * @param [variables] - Its variables.
 * @returns The status and body.
 */
async function post(path: string, query: string, variables: Record<string, unknown> = {}) {
  const response = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  return { status: response.status, body: await response.json() };
}

const admin = (query: string, variables?: Record<string, unknown>) => post('/graphql', query, variables);

beforeAll(async () => {
  opened = await openTestDatabase();
  const built = createApp({
    db: opened.db,
    mcpKey: 'test-key',
    checkDatabase: () => opened.db.execute(sql`select 1`),
    fetch: async (input, init) => {
      const request = new Request(input, init);
      if (request.url.startsWith(CLOCK_URL)) {
        return clock.fetch(request);
      }
      return request.url.startsWith(WORK_URL) ? work.fetch(request) : home.fetch(request);
    },
  });
  gateways = built.gateways;
  const server = built.app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
  for (const [name, url] of [
    ['work memos', WORK_URL],
    ['home memos', HOME_URL],
    ['clock', CLOCK_URL],
  ]) {
    await admin(ADD_UPSTREAM, { input: { name, url, headers: [] } });
  }
  gateways.start();
  await gateways.whenIdle();
});
afterAll(async () => {
  await gateways.dispose();
  close();
  await opened.close();
});

describe('graphs', () => {
  it('refuses a concept while there is no graph to save it in', async () => {
    const { body } = await admin(SAVE_CONCEPT, { d: noteConcept('Note', {}, 'work memos') });
    expect(body.errors[0].extensions.code).toBe(ErrorCode.BadUserInput);
    expect(body.errors[0].message).toMatch(/no graphs yet/);
  });

  it('takes a slug that no upstream, graph or built-in has, and known upstreams', async () => {
    const codeOf = async (name: string, upstreamIds: string[] = []) =>
      (await admin(ADD_GRAPH, { input: { name, upstreamIds } })).body.errors?.[0].extensions.code;
    expect(await codeOf('Not A Slug')).toBe(ErrorCode.BadUserInput);
    expect(await codeOf('unified')).toBe(ErrorCode.BadUserInput);
    expect(await codeOf('clock')).toBe(ErrorCode.Conflict);
    expect(await codeOf('work', ['nothing'])).toBe(ErrorCode.NotFound);
  });

  it('are each served at their own endpoint with their own concept of one name', async () => {
    const addedWork = await admin(ADD_GRAPH, { input: { name: 'work', upstreamIds: ['work memos'] } });
    expect(addedWork.body.data.addGraph).toMatchObject({ name: 'work', endpoint: '/unified/work/graphql' });
    workId = addedWork.body.data.addGraph.id;
    const addedHome = await admin(ADD_GRAPH, { input: { name: 'home', upstreamIds: ['home memos'] } });
    homeId = addedHome.body.data.addGraph.id;
    const namesake = await admin(ADD_UPSTREAM, { input: { name: 'home', url: CLOCK_URL, headers: [] } });
    expect(namesake.body.errors[0].extensions.code).toBe(ErrorCode.Conflict);
    for (const graph of ['work', 'home']) {
      const saved = await admin(SAVE_CONCEPT, { d: noteConcept('Note', {}, `${graph} memos`), graph });
      expect(saved.body.data.saveConcept).toEqual({ graph: { name: graph } });
    }
    await gateways.whenIdle();
    for (const graph of ['work', 'home']) {
      const { body } = await post(`/unified/${graph}/graphql`, `{ concepts note(id: "${MEMO_ID}") { title } }`);
      expect(body).toEqual({ data: { concepts: ['Note'], note: { title: 'First' } } });
      const other = await post(`/unified/${graph}/graphql`, '{ now }');
      expect(other.body.errors).toBeDefined();
    }
  });

  it('refuses a member that is not in the graph, and a concept name that is ambiguous', async () => {
    const outside = await admin(SAVE_CONCEPT, { d: noteConcept('Other', {}, 'home memos'), graph: 'work' });
    expect(outside.body.errors[0].extensions.problems[0].message).toMatch(/in this graph/);
    const unnamed = await admin(SAVE_CONCEPT, { d: noteConcept('Other', {}, 'work memos') });
    expect(unnamed.body.errors[0].message).toMatch(/Say which graph: work, home/);
    const ambiguous = await admin('{ concept(idOrName: "Note") { id } }');
    expect(ambiguous.body.errors[0].extensions.code).toBe(ErrorCode.BadUserInput);
    const named = await admin('{ concept(idOrName: "Note", graph: "home") { graph { name } } }');
    expect(named.body.data.concept.graph).toEqual({ name: 'home' });
  });

  it('compose the unified API with the upstreams in no graph', async () => {
    const { body } = await admin(UNIFIED_STATUS);
    expect(body.data.unifiedStatus).toEqual({
      state: 'READY',
      sources: [
        { name: 'work', kind: 'graph' },
        { name: 'home', kind: 'graph' },
        { name: 'clock', kind: 'graphql' },
      ],
      problems: [],
      lastError: null,
    });
    const served = await post('/unified/graphql', '{ now }');
    expect(served.body).toEqual({ data: { now: 'noon' } });
  });

  it('keep clashing names apart there: the older graph keeps them, and the newer is prefixed', async () => {
    const { body } = await post(
      '/unified/graphql',
      `{ concepts homeConcepts note(id: "${MEMO_ID}") { __typename title } homeNote(id: "${MEMO_ID}") { __typename title presence { app status } } }`,
    );
    expect(body).toEqual({
      data: {
        concepts: ['Note'],
        homeConcepts: ['Note'],
        note: { __typename: 'Note', title: 'First' },
        homeNote: {
          __typename: 'HomeNote',
          title: 'First',
          presence: [{ app: 'HOME_MEMOS', status: 'PRESENT' }],
        },
      },
    });
  });

  it('send a write through the unified API to the graph it names, and to no other', async () => {
    const created = await post(
      '/unified/graphql',
      'mutation { homeCreateNote(shared: { title: "Groceries" }) { id partial results { app ok } } }',
    );
    expect(created.body.data.homeCreateNote).toMatchObject({
      partial: false,
      results: [{ app: 'home memos', ok: true }],
    });
    const { id } = created.body.data.homeCreateNote;
    expect(home.memos.has(id)).toBe(true);
    expect(work.memos.has(id)).toBe(false);
    const own = await post('/unified/graphql', 'mutation { createNote(shared: { title: "Report" }) { id } }');
    expect(work.memos.has(own.body.data.createNote.id)).toBe(true);
    expect(home.memos.has(own.body.data.createNote.id)).toBe(false);
  });

  it('merge an entity across graphs only where a wiring override says so', async () => {
    const mergeKey = (lookupField: string) => [{ type: 'Note', keyField: 'id', lookupField }];
    await admin(SET_OVERRIDE, { source: 'work', o: { mergeKeys: mergeKey('note') } });
    const set = await admin(SET_OVERRIDE, {
      source: 'home',
      o: {
        renames: { types: { Note: null }, fields: { 'Note.presence': 'homePresence' } },
        mergeKeys: mergeKey('homeNote'),
      },
    });
    expect(set.body.errors).toBeUndefined();
    await gateways.whenIdle();
    const status = await admin(UNIFIED_STATUS);
    expect(status.body.data.unifiedStatus.lastError).toBeNull();
    const { body } = await post(
      '/unified/graphql',
      `{ note(id: "${MEMO_ID}") { presence { app } homePresence { app } } }`,
    );
    expect(body).toEqual({
      data: { note: { presence: [{ app: 'WORK_MEMOS' }], homePresence: [{ app: 'HOME_MEMOS' }] } },
    });
    await admin(CLEAR_OVERRIDE, { source: 'work' });
    await admin(CLEAR_OVERRIDE, { source: 'home' });
    await gateways.whenIdle();
  });

  it('can be what a module is written against, which then keeps the graph from being deleted', async () => {
    const saved = await admin(SAVE_MODULE, { input: { name: 'Note', upstreamIds: ['home'], source: NOTE_MODULE } });
    expect(saved.body.data.saveModule).toMatchObject({ status: 'READY', errors: [] });
    const proxied = await post(`/proxy/${homeId}`, `{ note(id: "${MEMO_ID}") { title } }`);
    expect(proxied.body).toEqual({ data: { note: { title: 'First' } } });
    const refused = await admin(DELETE_GRAPH, { id: homeId });
    expect(refused.body.errors[0].extensions.code).toBe(ErrorCode.Conflict);
    await admin('mutation($id: ID!) { deleteModule(id: $id) }', { id: saved.body.data.saveModule.id });
  });

  it('can share an upstream', async () => {
    const updated = await admin(UPDATE_GRAPH, {
      id: homeId,
      input: { name: 'home', upstreamIds: ['home memos', 'clock'] },
    });
    expect(updated.body.data.updateGraph.upstreams.map((one: { name: string }) => one.name).sort()).toEqual([
      'clock',
      'home memos',
    ]);
    await admin(UPDATE_GRAPH, { id: workId, input: { name: 'work', upstreamIds: ['work memos', 'clock'] } });
    await gateways.whenIdle();
    const { body } = await admin(UNIFIED_STATUS);
    expect(body.data.unifiedStatus).toMatchObject({
      sources: [{ name: 'work' }, { name: 'home' }],
      lastError: null,
    });
    const served = await post('/unified/graphql', '{ now homeNow }');
    expect(served.body).toEqual({ data: { now: 'noon', homeNow: 'noon' } });
  });

  it('recompose alone: a change in one leaves the other as it was', async () => {
    const before = gateways.status(workId).composedAt;
    const { body } = await admin(SAVE_MODULE, { input: { name: 'Note', upstreamIds: [homeId], source: NOTE_MODULE } });
    expect(body.data.saveModule.status).toBe('READY');
    const concept = await admin('{ concept(idOrName: "Note", graph: "home") { id } }');
    await admin('mutation($id: ID!) { removeConcept(id: $id) }', { id: concept.body.data.concept.id });
    await gateways.whenIdle();
    expect(gateways.status(workId).composedAt).toEqual(before);
    // The graph's module is re-checked, and fails now that its concept is gone.
    const { id } = body.data.saveModule;
    const module = await admin('query($id: ID!) { module(id: $id) { status } }', { id });
    expect(module.body.data.module.status).toBe('FAILED');
    await admin('mutation($id: ID!) { deleteModule(id: $id) }', { id });
    const unified = await post('/unified/graphql', `{ homeNote(id: "${MEMO_ID}") { title } }`);
    expect(unified.body.errors).toBeDefined();
  });

  it('move with a rename: the endpoint, and the prefix in the unified API', async () => {
    const renamed = await admin(UPDATE_GRAPH, {
      id: homeId,
      input: { name: 'house', upstreamIds: ['home memos', 'clock'] },
    });
    expect(renamed.body.data.updateGraph.name).toBe('house');
    await gateways.whenIdle();
    expect((await post('/unified/home/graphql', '{ now }')).status).toBe(404);
    expect((await post('/unified/house/graphql', '{ now }')).body).toEqual({ data: { now: 'noon' } });
    expect((await post('/unified/graphql', '{ houseNow }')).body).toEqual({ data: { houseNow: 'noon' } });
  });

  it('fail alone: one that cannot compose is reported, and the rest is served', async () => {
    const { body: added } = await admin(ADD_GRAPH, { input: { name: 'empty', upstreamIds: [] } });
    await gateways.whenIdle();
    const { body } = await admin(UNIFIED_STATUS);
    expect(body.data.unifiedStatus.lastError).toBeNull();
    expect(body.data.unifiedStatus.problems).toEqual([
      { kind: 'SOURCE', source: 'empty', message: expect.stringMatching(/not composed yet/) },
    ]);
    expect((await post('/unified/empty/graphql', '{ __typename }')).status).toBe(503);
    expect((await post('/unified/graphql', '{ now }')).body).toEqual({ data: { now: 'noon' } });
    await admin(DELETE_GRAPH, { id: added.data.addGraph.id });
  });

  it('give their upstreams back to the unified API when they are deleted', async () => {
    for (const id of [workId, homeId]) {
      const removed = await admin(DELETE_GRAPH, { id });
      expect(removed.body.data.deleteGraph).toBe(true);
    }
    await gateways.whenIdle();
    expect((await admin('{ concepts { id } }')).body.data.concepts).toEqual([]);
    // Both memo upstreams are direct again, and clash as two upstreams in no graph always have.
    const { body } = await admin('{ upstreams { name } }');
    expect(body.data.upstreams.map((one: { name: string }) => one.name)).toEqual([
      'unified',
      'clock',
      'home memos',
      'work memos',
    ]);
  });
});
