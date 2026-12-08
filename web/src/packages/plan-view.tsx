import { Link } from '@tanstack/react-router';
import { Combobox } from '@/components/combobox';
import { FormField } from '@/components/form-field';
import { List } from '@/components/list';
import { ListItem } from '@/components/list-item';
import { Section } from '@/components/section';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Plus } from '@/components/ui/icons';
import type { Upstream } from '@/upstreams/use-upstreams';
import { bindingSourceNote, canCreateSuggested, groupChanges, isGuessedBinding, shortCommit } from './package-plan.ts';
import type { PackageChange, PackagePlan, PackageSlotPlan } from './use-packages.ts';

/** How each action of a plan is badged on its change's row. */
const ACTION_BADGES = {
  CREATE: { label: 'Create', variant: 'info-soft' },
  UPDATE: { label: 'Update', variant: 'warning-soft' },
  UNCHANGED: { label: 'Unchanged', variant: 'secondary' },
  DELETE: { label: 'Delete', variant: 'destructive-soft' },
} as const satisfies Record<PackageChange['action'], { label: string; variant: string }>;

interface PlanViewProps {
  plan: PackagePlan;
  /** The upstreams a slot may be bound to. */
  upstreams: readonly Upstream[];
  /** Binds a slot to an upstream, by its id; the caller plans again. */
  onBind: (slot: string, upstreamId: string) => void;
  /** Opens the upstream dialog filled from an unbound slot's suggestion; the caller binds the slot once it is saved. */
  onCreateUpstream: (slot: PackageSlotPlan) => void;
  /** A new plan is being fetched for the latest choices. */
  isPlanning: boolean;
}

/** What installing or updating a package would do: what it is, its slots and their bindings, and every change. */
export function PlanView({ plan, upstreams, onBind, onCreateUpstream, isPlanning }: PlanViewProps) {
  const groups = groupChanges(plan.changes);
  return (
    <div className="grid gap-4" aria-busy={isPlanning}>
      <PlanSummary plan={plan} />
      {plan.problems.length === 0 ? null : (
        <Alert variant="destructive" title="Can't install as it stands" description={<Lines lines={plan.problems} />} />
      )}
      {plan.slots.length === 0 ? null : (
        <Section
          level={3}
          title="Slots"
          description="The upstreams the package reads. Bind each slot to one of yours; changing one plans again."
          contentSlot={
            <div className="grid gap-4">
              {plan.slots.map((slot) => (
                <SlotBinding
                  key={slot.key}
                  slot={slot}
                  upstreams={upstreams}
                  disabled={isPlanning}
                  onBind={(upstreamId) => onBind(slot.key, upstreamId)}
                  onCreateUpstream={() => onCreateUpstream(slot)}
                />
              ))}
            </div>
          }
        />
      )}
      {groups.map((group) => (
        <Section
          key={group.kind}
          level={3}
          title={group.label}
          contentSlot={
            <List
              label={group.label}
              contentSlot={group.changes.map((change) => <ChangeRow key={change.key} change={change} />)}
            />
          }
        />
      ))}
    </div>
  );
}

/** The package's name, version, where it comes from, and the version it replaces. */
function PlanSummary({ plan }: { plan: PackagePlan }) {
  const commit = shortCommit(plan.commit);
  const installedCommit = shortCommit(plan.installedCommit);
  const isUpdate = plan.installedVersion !== null;
  return (
    <div className="grid gap-1">
      <p className="font-medium">
        {plan.name} <span className="text-foreground/60">{plan.version}</span>
      </p>
      {plan.description === '' ? null : <p className="text-foreground/80 text-sm">{plan.description}</p>}
      <p className="break-all text-foreground/60 text-xs">
        {plan.source}
        {plan.ref === null ? null : ` @ ${plan.ref}`}
        {commit === null ? null : <span className="font-mono"> ({commit})</span>}
      </p>
      {isUpdate ? (
        <p className="text-foreground/60 text-xs">
          Installed: {plan.installedVersion}
          {installedCommit === null ? null : <span className="font-mono"> ({installedCommit})</span>}
        </p>
      ) : null}
    </div>
  );
}

interface SlotBindingProps {
  slot: PackageSlotPlan;
  upstreams: readonly Upstream[];
  disabled: boolean;
  onBind: (upstreamId: string) => void;
  onCreateUpstream: () => void;
}

/**
 * One slot: a select of upstreams, how the bound one was picked, what it needs and lacks, and what the package
 * suggests adding.
 */
function SlotBinding({ slot, upstreams, disabled, onBind, onCreateUpstream }: SlotBindingProps) {
  const hasTrouble = slot.upstream === null || slot.problems.length > 0;
  const sourceNote = bindingSourceNote(slot.bindingSource);
  return (
    <div className="grid gap-2">
      <FormField
        label={<span className="font-mono">{slot.key}</span>}
        description={slot.description === '' ? undefined : slot.description}
        controlSlot={
          <Combobox
            searchable
            placeholder="Not bound"
            searchPlaceholder="Find an upstream"
            emptyMessage="No upstreams yet."
            disabled={disabled}
            value={slot.upstream?.id}
            onValueChange={onBind}
            options={upstreams.map((upstream) => ({ value: upstream.id, label: upstream.name }))}
          />
        }
      />
      {sourceNote === null ? null : (
        <p className={isGuessedBinding(slot.bindingSource) ? 'text-warning text-xs' : 'text-foreground/60 text-xs'}>
          {sourceNote}
        </p>
      )}
      {slot.requires.length === 0 ? null : (
        <p className="text-foreground/60 text-xs">
          Needs <Coordinates coordinates={slot.requires} />
        </p>
      )}
      {slot.missing.length === 0 ? null : (
        <p className="text-negative text-xs">
          Missing from {slot.upstream?.name ?? 'the upstream'}: <Coordinates coordinates={slot.missing} />
        </p>
      )}
      {slot.problems.length === 0 ? null : (
        <Alert variant="destructive" title="Can't bind" description={<Lines lines={slot.problems} />} />
      )}
      {slot.warnings.length === 0 ? null : <Alert variant="warning" description={<Lines lines={slot.warnings} />} />}
      {hasTrouble && slot.suggest !== null ? (
        <Suggestion
          suggest={slot.suggest}
          onCreate={canCreateSuggested(slot) ? onCreateUpstream : undefined}
          disabled={disabled}
        />
      ) : null}
    </div>
  );
}

interface SuggestionProps {
  suggest: NonNullable<PackageSlotPlan['suggest']>;
  /** Opens the upstream dialog filled from the suggestion; left out for a slot that is bound. */
  onCreate?: (() => void) | undefined;
  disabled: boolean;
}

/** What a package suggests binding a slot to, and where to add it when nothing fits. */
function Suggestion({ suggest, onCreate, disabled }: SuggestionProps) {
  const headers = suggest.headers.join(', ');
  return (
    <Alert
      variant="info"
      title={`Suggested: ${suggest.name ?? 'an upstream'}`}
      actionSlot={
        onCreate === undefined ? undefined : (
          <Button
            size="sm"
            variant="outline"
            iconSlot={<Plus />}
            content="Create upstream"
            disabled={disabled}
            onClick={onCreate}
          />
        )
      }
      description={
        <>
          {suggest.url === null ? null : <span className="block break-all font-mono text-xs">{suggest.url}</span>}
          {headers === '' ? null : <span className="block">Headers it needs: {headers}</span>}
          {onCreate === undefined ? (
            <span className="block">
              If none of yours fits, add it on the{' '}
              <Link to="/upstreams" className="underline">
                Upstreams page
              </Link>
              , then preview again.
            </span>
          ) : (
            <span className="block">If none of yours fits, create it from the suggestion and type its secrets.</span>
          )}
        </>
      }
    />
  );
}

/** One change: its action, what it is, and what will go wrong or be lost if it is applied. */
function ChangeRow({ change }: { change: PackageChange }) {
  const badge = ACTION_BADGES[change.action];
  const notes = [
    ...change.compileErrors.map((error) => `${error.message}${error.line === null ? '' : ` (line ${error.line})`}`),
    ...change.problems,
  ];
  return (
    <ListItem
      title={change.name}
      leadingSlot={<Badge variant={badge.variant}>{badge.label}</Badge>}
      description={
        <>
          <span className="block font-mono text-xs">{change.key}</span>
          {notes.length === 0 ? null : (
            <span className="block text-negative text-xs">
              <Lines lines={notes} />
            </span>
          )}
        </>
      }
      meta={
        change.locallyModified ? (
          <Badge variant="warning-soft">Locally modified — will be overwritten</Badge>
        ) : undefined
      }
    />
  );
}

/** Schema coordinates, in code type, comma separated. */
function Coordinates({ coordinates }: { coordinates: readonly string[] }) {
  return <span className="font-mono">{coordinates.join(', ')}</span>;
}

/** Messages, one per line. */
export function Lines({ lines }: { lines: readonly string[] }) {
  return (
    <>
      {lines.map((line) => (
        <span key={line} className="block">
          {line}
        </span>
      ))}
    </>
  );
}
