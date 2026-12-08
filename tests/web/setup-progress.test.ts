import { type SetupFacts, SetupStep, setupProgressOf } from '../../web/src/pages/setup-progress.ts';

/** An upstream with what the checklist reads, and a name to tell them apart. */
interface TestUpstream {
  name: string;
  builtIn: boolean;
  schema: { typeCount: number } | null;
  headers: { secret: boolean }[];
}

const SCHEMA = { typeCount: 3 };
const UNIFIED: TestUpstream = { name: 'unified', builtIn: true, schema: null, headers: [] };
const SHOP: TestUpstream = { name: 'shop', builtIn: false, schema: SCHEMA, headers: [{ secret: false }] };
const WEATHER: TestUpstream = { name: 'weather', builtIn: false, schema: null, headers: [] };
const BILLING: TestUpstream = { name: 'billing', builtIn: false, schema: SCHEMA, headers: [{ secret: true }] };

/** A fresh Symphony: only the built-in unified API, nothing else. */
const FRESH: SetupFacts<TestUpstream> = {
  upstreams: [UNIFIED],
  graphCount: 0,
  moduleCount: 0,
  placedCount: 0,
  secretsAvailable: true,
};

/** A Symphony with every required step done. */
const SET_UP: SetupFacts<TestUpstream> = { ...FRESH, upstreams: [UNIFIED, SHOP], moduleCount: 1, placedCount: 1 };

/**
 * Which steps are done, by step.
 *
 * @param facts - What the app fetched.
 * @returns Each step's done flag.
 */
function doneOf(facts: SetupFacts<TestUpstream>): Record<string, boolean> {
  return Object.fromEntries(setupProgressOf(facts).steps.map((state) => [state.step, state.done]));
}

describe('setupProgressOf', () => {
  it('lists every step in order, none done, on a fresh Symphony', () => {
    const progress = setupProgressOf(FRESH);
    expect(progress.steps.map((state) => state.step)).toEqual([
      SetupStep.AddUpstream,
      SetupStep.CacheSchemas,
      SetupStep.GroupInGraph,
      SetupStep.WriteModule,
      SetupStep.PlaceModule,
    ]);
    expect(progress.steps.some((state) => state.done)).toBe(false);
    expect(progress.isComplete).toBe(false);
  });

  it('marks only grouping in a graph optional', () => {
    const optional = setupProgressOf(FRESH).steps.filter((state) => state.optional);
    expect(optional.map((state) => state.step)).toEqual([SetupStep.GroupInGraph]);
  });

  it('does not count built-in upstreams as added', () => {
    expect(doneOf(FRESH)[SetupStep.AddUpstream]).toBe(false);
    expect(setupProgressOf(FRESH).missingSchemas).toEqual([]);
  });

  it('holds the schema step back while any added upstream has none, and names it', () => {
    const facts = { ...FRESH, upstreams: [UNIFIED, SHOP, WEATHER] };
    expect(doneOf(facts)).toMatchObject({ [SetupStep.AddUpstream]: true, [SetupStep.CacheSchemas]: false });
    expect(setupProgressOf(facts).missingSchemas).toEqual([WEATHER]);
  });

  it('is complete once every required step is done, with or without a graph', () => {
    expect(setupProgressOf(SET_UP).isComplete).toBe(true);
    expect(setupProgressOf({ ...SET_UP, graphCount: 1 }).isComplete).toBe(true);
    expect(doneOf({ ...SET_UP, graphCount: 1 })[SetupStep.GroupInGraph]).toBe(true);
  });

  it('is not complete while a module is written but not placed', () => {
    const facts = { ...SET_UP, placedCount: 0 };
    expect(doneOf(facts)).toMatchObject({ [SetupStep.WriteModule]: true, [SetupStep.PlaceModule]: false });
    expect(setupProgressOf(facts).isComplete).toBe(false);
  });

  it('names upstreams with a secret header while the server has no key, and is not complete', () => {
    const facts = { ...SET_UP, upstreams: [UNIFIED, SHOP, BILLING], secretsAvailable: false };
    const progress = setupProgressOf(facts);
    expect(progress.unsealable).toEqual([BILLING]);
    expect(progress.isComplete).toBe(false);
  });

  it('names no upstream once the server has a key', () => {
    const facts = { ...SET_UP, upstreams: [UNIFIED, SHOP, BILLING] };
    expect(setupProgressOf(facts).unsealable).toEqual([]);
    expect(setupProgressOf(facts).isComplete).toBe(true);
  });
});
