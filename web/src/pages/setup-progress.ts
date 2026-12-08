// How far a fresh Symphony is from showing something: the steps Home's checklist lists, worked out from what the app
// has already fetched.

/** The steps from an empty Symphony to a module on a page, in the order they are done. */
export const SetupStep = {
  AddUpstream: 'add-upstream',
  CacheSchemas: 'cache-schemas',
  GroupInGraph: 'group-in-graph',
  WriteModule: 'write-module',
  PlaceModule: 'place-module',
} as const;
export type SetupStep = (typeof SetupStep)[keyof typeof SetupStep];

/** The steps a working Symphony can do without. */
const OPTIONAL_STEPS: ReadonlySet<SetupStep> = new Set([SetupStep.GroupInGraph]);

/** What the checklist reads of an upstream. */
export interface SetupUpstream {
  builtIn: boolean;
  /** Null until its first introspection succeeds. */
  schema: unknown;
  headers: readonly { secret: boolean }[];
}

/** What the checklist is worked out from. */
export interface SetupFacts<U extends SetupUpstream> {
  /** Every upstream, the built-in ones included. */
  upstreams: readonly U[];
  graphCount: number;
  moduleCount: number;
  /** Modules placed on any page. */
  placedCount: number;
  /** Whether the server can seal secret headers (SYMPHONY_SECRET_KEY is set and long enough). */
  secretsAvailable: boolean;
}

/** One step, and whether it is done. */
export interface SetupStepState {
  step: SetupStep;
  done: boolean;
  /** Not needed to finish setting up. */
  optional: boolean;
}

/** Where setup stands. */
export interface SetupProgress<U extends SetupUpstream> {
  /** Every step, in order. */
  steps: SetupStepState[];
  /** Added upstreams with no cached schema yet. */
  missingSchemas: U[];
  /** Added upstreams with a header marked secret that the server can't seal or open. */
  unsealable: U[];
  /** Every step that isn't optional is done, and no secret header is stuck. */
  isComplete: boolean;
}

/**
 * Works out where setup stands.
 *
 * @typeParam U - The upstream as the caller holds it, handed back in the lists.
 * @param facts - What the app has fetched.
 * @returns Each step's state, the upstreams that hold a step back, and whether setup is done.
 */
export function setupProgressOf<U extends SetupUpstream>(facts: SetupFacts<U>): SetupProgress<U> {
  const added = facts.upstreams.filter((upstream) => upstream.builtIn === false);
  const missingSchemas = added.filter((upstream) => upstream.schema === null);
  const hasSecretHeader = (upstream: U): boolean => upstream.headers.some((header) => header.secret);
  const unsealable = facts.secretsAvailable ? [] : added.filter(hasSecretHeader);

  const done: Record<SetupStep, boolean> = {
    [SetupStep.AddUpstream]: added.length > 0,
    [SetupStep.CacheSchemas]: added.length > 0 && missingSchemas.length === 0,
    [SetupStep.GroupInGraph]: facts.graphCount > 0,
    [SetupStep.WriteModule]: facts.moduleCount > 0,
    [SetupStep.PlaceModule]: facts.placedCount > 0,
  };
  const steps = Object.values(SetupStep).map((step) => ({
    step,
    done: done[step],
    optional: OPTIONAL_STEPS.has(step),
  }));
  const isRequiredDone = steps.every((state) => state.done || state.optional);

  return { steps, missingSchemas, unsealable, isComplete: isRequiredDone && unsealable.length === 0 };
}
