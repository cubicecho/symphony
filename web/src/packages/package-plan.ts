// What the packages screen works out from a plan and from what was typed, apart from React so it can be tested alone.
import type { PackageBindingInput, PackageEntityKind } from '../__generated__/graphql.ts';
import { RequestError } from '../core/gql.ts';
import { messageOf } from '../lib/error-message.ts';

/** The hex digits of a commit hash that name it on screen, as git's short form does. */
const SHORT_COMMIT_LENGTH = 7;

/** The media type of an exported package's archive. */
const ARCHIVE_TYPE = 'application/gzip';

/** Each kind of thing a package makes, with its group's heading, in the order the groups are shown. */
const CHANGE_KINDS: readonly { kind: PackageEntityKind; label: string }[] = [
  { kind: 'GRAPH', label: 'Graphs' },
  { kind: 'CONCEPT', label: 'Concepts' },
  { kind: 'MODULE', label: 'Modules' },
  { kind: 'PAGE', label: 'Pages' },
];

/** The changes a plan makes to one kind of thing. */
export interface ChangeGroup<T> {
  kind: PackageEntityKind;
  /** The group's heading. */
  label: string;
  changes: T[];
}

/** What one planPackage call asks: where from, at which ref, and the slots chosen so far. */
export interface PlanRequest {
  /** A source, or an installed package's name to plan its update. */
  source: string;
  /** Null keeps the installed ref, or takes the source's default branch. */
  ref: string | null;
  bindings: PackageBindingInput[];
}

/**
 * Splits a plan's changes by the kind of thing they touch.
 *
 * @typeParam T - A change, with at least its kind.
 * @param changes - The plan's changes.
 * @returns One group per kind that has changes (graphs, concepts, modules, pages), each in the plan's order.
 */
export function groupChanges<T extends { kind: PackageEntityKind }>(changes: readonly T[]): ChangeGroup<T>[] {
  return CHANGE_KINDS.map(({ kind, label }) => ({
    kind,
    label,
    changes: changes.filter((change) => change.kind === kind),
  })).filter((group) => group.changes.length > 0);
}

/**
 * Turns the slots chosen on screen into the bindings argument.
 *
 * @param chosen - Slot key to upstream id; a slot left out keeps what the server would pick.
 * @returns One binding per chosen slot, sorted by slot so the same choices make the same request.
 */
export function bindingInputsOf(chosen: Readonly<Record<string, string>>): PackageBindingInput[] {
  return Object.entries(chosen)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([slot, upstream]) => ({ slot, upstream }));
}

/**
 * Builds a plan request from the fields as typed.
 *
 * @param typed - The source and ref fields.
 * @param typed.source - The source, or an installed package's name.
 * @param typed.ref - The ref; blank leaves it to the server.
 * @param chosen - Slot key to upstream id.
 * @returns The request, trimmed.
 */
export function planRequestOf(
  typed: { source: string; ref: string },
  chosen: Readonly<Record<string, string>>,
): PlanRequest {
  const ref = typed.ref.trim();
  return { source: typed.source.trim(), ref: ref === '' ? null : ref, bindings: bindingInputsOf(chosen) };
}

/**
 * Whether two plan requests fetch and bind the same package.
 *
 * @param left - One request.
 * @param right - The other.
 * @returns True when the source, the ref and every binding match.
 */
export function isSameRequest(left: PlanRequest, right: PlanRequest): boolean {
  const isSameTarget = left.source === right.source && left.ref === right.ref;
  const isSameBindings =
    left.bindings.length === right.bindings.length &&
    left.bindings.every(
      (binding, index) =>
        binding.slot === right.bindings[index]?.slot && binding.upstream === right.bindings[index]?.upstream,
    );
  return isSameTarget && isSameBindings;
}

/** Where a plan stands against what is on screen. */
export interface PlanState {
  /** The plan last fetched, or undefined before the first preview. */
  plan: { canApply: boolean } | undefined;
  /** What that plan was fetched for. */
  planned: PlanRequest | undefined;
  /** What the fields and slot choices ask for now. */
  wanted: PlanRequest;
  /** A plan is being fetched. */
  isPlanning: boolean;
}

/**
 * Whether Install (or Update) may be pressed.
 *
 * @param state - The plan and what is on screen.
 * @returns True only for an applicable plan of exactly what is on screen, with no newer one on its way.
 */
export function canInstall({ plan, planned, wanted, isPlanning }: PlanState): boolean {
  if (plan === undefined || planned === undefined || isPlanning) {
    return false;
  }
  return plan.canApply && isSameRequest(planned, wanted);
}

/**
 * Shortens a commit hash for a row.
 *
 * @param commit - The full hash, or null for a local directory.
 * @returns Its first seven characters, or null.
 */
export function shortCommit(commit: string | null): string | null {
  return commit === null ? null : commit.slice(0, SHORT_COMMIT_LENGTH);
}

/**
 * Names an exported package's download.
 *
 * @param name - The package's name.
 * @returns `<name>.tar.gz`.
 */
export function archiveFileName(name: string): string {
  return `${name}.tar.gz`;
}

/**
 * Turns an exported archive back into bytes for a download.
 *
 * @param base64 - `archiveBase64` from exportPackage.
 * @returns The .tar.gz as a blob.
 */
export function archiveBlobOf(base64: string): Blob {
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  return new Blob([bytes], { type: ARCHIVE_TYPE });
}

/**
 * Says why an install, update or uninstall was refused.
 *
 * @param error - What the mutation threw.
 * @returns The plan's problems a refusal carries in `extensions.problems`, or else the error's message.
 */
export function refusalOf(error: unknown): string[] {
  const carried = error instanceof RequestError ? error.extensions?.problems : undefined;
  const problems = Array.isArray(carried) ? carried.filter((problem) => typeof problem === 'string') : [];
  if (problems.length > 0) {
    return problems;
  }
  return [messageOf(error) ?? 'Nothing was changed. Try again.'];
}
