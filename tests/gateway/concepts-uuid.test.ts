// A concept over members that type ids with drizzle-graphql's UUID scalar, as every cubicecho API does: the concept
// subgraph declares a scalar of the same name, and composition merges the three declarations into one.
import { conceptSchema } from '../../server/concepts/concept.ts';
import { createConceptSubgraph } from '../../server/concepts/subgraph.ts';
import { composeSupergraph, type Supergraph } from '../../server/gateway/compose.ts';
import { createUnifiedGateway, type UnifiedGateway } from '../../server/gateway/gateway.ts';
import type { Source } from '../../server/gateway/sources.ts';
import {
  applyWiringOverrides,
  CONCEPT_SOURCE_NAME,
  deriveWiring,
  sourceWiringFields,
} from '../../server/gateway/wiring.ts';
import {
  BILLING_SDL,
  type ConceptUpstreams,
  conceptSchemas,
  conceptUpstreamUrl,
  createConceptUpstreams,
  DIRECTORY_SDL,
  teamConcept,
  withIdType,
} from '../fixtures/concept-upstreams.ts';
import { postGraphQL } from '../fixtures/unified-sources.ts';

/** The id the `core` team is created under, in every upstream. */
const CORE_ID = '0193a3c4-5b6d-7e8f-9a0b-1c2d3e4f5a6b';

const UUID_SCHEMAS = conceptSchemas('UUID');

let upstreams: ConceptUpstreams;
let gateway: UnifiedGateway;
let supergraph: Supergraph;

/**
 * Describes the UUID-typed fixture upstreams and the concept subgraph as gateway sources, wired from the concept.
 *
 * @returns The sources.
 */
function sources(): Source[] {
  const concept = conceptSchema.parse(teamConcept('Team', 'UUID'));
  const derived = deriveWiring([concept], UUID_SCHEMAS);
  expect(derived.problems).toEqual([]);
  const wiring = (upstream: string) => {
    const found = applyWiringOverrides(derived.wiring, []).find((one) => one.upstream === upstream);
    if (found === undefined) {
      throw new Error(`No wiring was generated for ${upstream}.`);
    }
    return sourceWiringFields(found);
  };
  const upstream = (name: string, sdl: string): Source => ({
    name,
    kind: 'graphql',
    endpoint: conceptUpstreamUrl(name),
    sdl: withIdType(sdl, 'UUID'),
    ...wiring(name),
  });
  return [
    upstream('directory', DIRECTORY_SDL),
    upstream('billing', BILLING_SDL),
    {
      name: CONCEPT_SOURCE_NAME,
      kind: 'schema',
      schema: createConceptSubgraph([concept], UUID_SCHEMAS, upstreams.execute),
      ...wiring(CONCEPT_SOURCE_NAME),
    },
  ];
}

beforeAll(async () => {
  upstreams = createConceptUpstreams('UUID');
  supergraph = await composeSupergraph(sources(), { fetch: upstreams.fetch });
  gateway = createUnifiedGateway({ supergraph, fetch: upstreams.fetch });
});
afterAll(() => gateway.dispose());

describe('a concept over members whose ids are UUIDs', () => {
  it('composes one UUID scalar from the members and the concept subgraph', () => {
    expect(supergraph.sdl.match(/^scalar UUID\b/gm)).toHaveLength(1);
    expect(supergraph.sdl).not.toMatch(/id: ID!/);
  });

  it('creates and reads the merged entity by its UUID', async () => {
    const create = await postGraphQL(
      gateway.runtime,
      /* GraphQL */ `
        mutation ($id: UUID, $shared: TeamShared!, $billing: TeamBillingOwn) {
          teamCreate(id: $id, shared: $shared, billing: $billing, in: [DIRECTORY, BILLING]) { id partial }
        }
      `,
      { id: CORE_ID, shared: { slug: 'core', name: 'Core' }, billing: { plan: 'PRO' } },
    );
    expect(create.errors).toBeUndefined();
    expect(create.data?.teamCreate).toEqual({ id: CORE_ID, partial: false });

    const read = await postGraphQL(
      gateway.runtime,
      'query ($id: UUID!) { team(id: $id) { id slug name memberCount plan presence { app status } } }',
      { id: CORE_ID },
    );
    expect(read.errors).toBeUndefined();
    expect(read.data?.team).toEqual({
      id: CORE_ID,
      slug: 'core',
      name: 'Core',
      memberCount: 0,
      plan: 'PRO',
      presence: [
        { app: 'DIRECTORY', status: 'PRESENT' },
        { app: 'BILLING', status: 'PRESENT' },
      ],
    });
  });
});
