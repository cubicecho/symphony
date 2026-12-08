// The wiring service on PGlite: wiring generated from the stored concepts, with stored overrides applied.
import { ErrorCode } from '../../server/core/errors.ts';
import { createEventFeed } from '../../server/core/events.ts';
import type {
  ConceptService,
  GraphService,
  SourcesChange,
  UpstreamEvent,
  UpstreamService,
  WiringService,
} from '../../server/core/services.ts';
import type { OpenedDatabase } from '../../server/db/client.ts';
import { createConceptService } from '../../server/gateway/concept-service.ts';
import { CONCEPT_SOURCE_NAME } from '../../server/gateway/wiring.ts';
import { createWiringService } from '../../server/gateway/wiring-service.ts';
import { createUpstreamService } from '../../server/upstreams/upstream-service.ts';
import { openTestDatabase } from '../db.ts';
import { createTestScopes } from '../fixtures/graphs.ts';
import { createMemoUpstream, MEMO_UPSTREAM, MEMO_URL, noteConcept } from '../fixtures/memo-upstream.ts';

const OVERRIDE = { renames: { types: { Memo: 'Note' }, fields: { 'Query.memo': 'noteMemo' } } };

let opened: OpenedDatabase;
let upstreams: UpstreamService;
let concepts: ConceptService;
let wiring: WiringService;
let graphs: GraphService;
let graphId = '';
const changes: SourcesChange[] = [];

beforeAll(async () => {
  opened = await openTestDatabase();
  const upstreamEvents = createEventFeed<UpstreamEvent>('[test]');
  const feed = createEventFeed<SourcesChange>('[test]');
  feed.subscribe((change) => {
    changes.push(change);
  });
  upstreams = createUpstreamService({ db: opened.db, fetch: createMemoUpstream().fetch, events: upstreamEvents });
  const scoped = createTestScopes(opened.db, upstreams);
  graphs = scoped.graphs;
  const { scopes } = scoped;
  concepts = createConceptService({ db: opened.db, scopes, graphs });
  wiring = createWiringService({ db: opened.db, concepts, scopes, changes: feed, upstreamEvents });
  await upstreams.add({ name: MEMO_UPSTREAM, url: MEMO_URL, headers: [] });
  graphId = (await graphs.add({ name: 'notes', upstreams: [MEMO_UPSTREAM] })).id;
});
afterAll(() => opened.close());

describe('wiring', () => {
  it('has no wiring while nothing generates or overrides any', async () => {
    expect(await wiring.effective(graphId)).toEqual({ wiring: [], problems: [], conflicts: [] });
  });

  it("derives wiring for a servable concept's members", async () => {
    await concepts.save(graphId, noteConcept());
    const { wiring: effective } = await wiring.effective(graphId);
    expect(effective.map((one) => one.upstream)).toEqual([MEMO_UPSTREAM, CONCEPT_SOURCE_NAME]);
    expect(await wiring.find(graphId, MEMO_UPSTREAM)).toMatchObject({
      renames: { types: { Memo: 'Note' }, fields: { 'Query.memo': 'fieldNotesNote' } },
      mergeKeys: [{ type: 'Note', keyField: 'id', lookupField: 'fieldNotesNote' }],
      override: null,
    });
  });

  it('stores an override, named for its source, and recomposes', async () => {
    const effective = await wiring.setOverride(graphId, MEMO_UPSTREAM, OVERRIDE);
    expect(effective.override).toEqual({ ...OVERRIDE, upstream: MEMO_UPSTREAM });
    expect(effective.renames).toEqual({ types: { Memo: 'Note' }, fields: { 'Query.memo': 'noteMemo' } });
    expect(effective.origins).toMatchObject({ 'type:Memo': 'override', 'field:Query.memo': 'override' });
    expect(changes.at(-1)?.reason).toBe(`wiring override for ${MEMO_UPSTREAM} set`);
  });

  it('accepts an override for the concept subgraph', async () => {
    const effective = await wiring.setOverride(graphId, CONCEPT_SOURCE_NAME, { removeMergeKeys: ['Note'] });
    expect(effective.upstream).toBe(CONCEPT_SOURCE_NAME);
    expect(await wiring.clearOverride(graphId, CONCEPT_SOURCE_NAME)).toBe(true);
  });

  it('refuses an unknown source, an override of the wrong shape, and one naming another source', async () => {
    await expect(wiring.setOverride(graphId, 'nowhere', OVERRIDE)).rejects.toMatchObject({
      extensions: { code: ErrorCode.NotFound },
    });
    await expect(wiring.setOverride(graphId, MEMO_UPSTREAM, { renames: { types: { Memo: 3 } } })).rejects.toMatchObject(
      {
        extensions: { code: ErrorCode.BadUserInput },
      },
    );
    await expect(wiring.setOverride(graphId, MEMO_UPSTREAM, { mergeKeys: [{ type: 'Note' }] })).rejects.toMatchObject({
      extensions: { code: ErrorCode.BadUserInput },
    });
    await expect(wiring.setOverride(graphId, MEMO_UPSTREAM, { upstream: 'other', ...OVERRIDE })).rejects.toMatchObject({
      extensions: { code: ErrorCode.BadUserInput },
    });
  });

  it('moves an override with its upstream when the upstream is renamed', async () => {
    const memo = await upstreams.find(MEMO_UPSTREAM);
    await upstreams.update(memo?.id ?? '', { name: 'memos', url: MEMO_URL, headers: [] });
    const moved = await wiring.find(graphId, 'memos');
    expect(moved?.override).toEqual({ ...OVERRIDE, upstream: 'memos' });
    expect(await wiring.find(graphId, MEMO_UPSTREAM)).toBeNull();
  });

  it('deletes an override with its upstream', async () => {
    const memo = await upstreams.find('memos');
    await upstreams.remove(memo?.id ?? '');
    expect(await wiring.clearOverride(graphId, 'memos')).toBe(false);
  });

  it('says whether there was an override to clear', async () => {
    expect(await wiring.clearOverride(graphId, MEMO_UPSTREAM)).toBe(false);
  });
});

describe('names that clash between upstreams in one graph', () => {
  let pairId = '';

  beforeAll(async () => {
    // Both serve the memo schema, so every name they have clashes.
    await upstreams.add({ name: 'old memos', url: 'http://old.test/graphql', headers: [] });
    await upstreams.add({ name: 'new memos', url: 'http://new.test/graphql', headers: [] });
    pairId = (await graphs.add({ name: 'memo-pair', upstreams: ['old memos', 'new memos'] })).id;
  });

  it("are generated wiring: the newer upstream's are prefixed with its name", async () => {
    const { wiring: effective } = await wiring.effective(pairId);
    expect(effective.map((one) => one.upstream)).toEqual(['new memos']);
    expect(effective[0]).toMatchObject({
      renames: {
        types: { Memo: 'NewMemosMemo' },
        fields: { 'Query.memo': 'newMemosMemo', 'Mutation.addMemo': 'newMemosAddMemo' },
      },
      origins: { 'type:Memo': 'generated', 'field:Query.memo': 'generated' },
    });
  });

  it('can be overridden like any generated rename', async () => {
    const effective = await wiring.setOverride(pairId, 'new memos', {
      renames: { types: { Memo: 'Draft' }, fields: { 'Query.memos': null } },
    });
    expect(effective.renames.types).toEqual({ Memo: 'Draft' });
    expect(effective.renames.fields['Query.memos']).toBeUndefined();
    expect(effective.origins).toMatchObject({ 'type:Memo': 'override' });
  });
});
