import { useState } from 'react';
import { gql, useMutation, useQuery } from 'symphony';
import { CardLayout } from '@/components/card-layout';
import { Combobox } from '@/components/combobox';
import { ConfirmButton } from '@/components/confirm-button';
import { DialogLayout } from '@/components/dialog-layout';
import { EmptyState } from '@/components/empty-state';
import { FieldRow } from '@/components/field-row';
import { FormField } from '@/components/form-field';
import { List } from '@/components/list';
import { ListItem } from '@/components/list-item';
import { LoadState } from '@/components/load-state';
import { PasswordInput } from '@/components/password-input';
import { Section } from '@/components/section';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ChevronDown, ChevronUp, Ellipsis, KeyRound, Pencil, Plus, Trash2 } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/menu';
import { Switch } from '@/components/ui/switch';
import { SwitchField } from '@/components/ui/switch-field';
import { Textarea } from '@/components/ui/textarea';

/**
 * The most targets read per pool. llm-router refuses a query that costs over 10000, rows times fields, so the setup
 * query asks for 100 providers, 50 pools and this many targets each. Its literal in SETUP must match.
 */
const MAX_TARGETS = 25;

// Everything the workspace form's llm-router pickers choose from: the providers, and the pools with their targets in
// the order each pool lists them. An API key is never served, only whether one is stored.
const SETUP = gql`
  query LlmSetup {
    providers(limit: 100, orderBy: { name: { direction: asc, priority: 1 } }) {
      id
      name
      displayName
      description
      baseUrl
      headers
      enabled
      apiKeySet
    }
    pools(limit: 50, orderBy: { name: { direction: asc, priority: 1 } }) {
      id
      name
      displayName
      description
      enabled
      strategy
      affinity
      maxLoadFactor
      targets(limit: 25, orderBy: { position: { direction: asc, priority: 1 } }) {
        id
        providerId
        model
      }
    }
  }
`;

// What a provider lists now, asked of the provider itself, to suggest a target's model.
const PROVIDER_MODELS = gql`
  query ProviderModels($id: UUID!) {
    providerModels(id: $id) {
      models {
        upstreamId
      }
      skipped {
        error
      }
    }
  }
`;

// Creates a provider, or changes the one named $name, with its key, in one transaction. $apiKey left out keeps the
// stored key; null removes it.
const SAVE_PROVIDER = gql`
  mutation SaveProvider($name: String, $values: SaveProviderInput!, $apiKey: String) {
    saveProvider(name: $name, values: $values, apiKey: $apiKey) {
      id
    }
  }
`;

const DELETE_PROVIDER = gql`
  mutation DeleteProvider($id: UUID!) {
    deleteProvider(where: { id: { eq: $id } }) {
      id
    }
  }
`;

// Creates a pool, or changes the one named $name, with its whole target list, in one transaction.
const SAVE_POOL = gql`
  mutation SavePool($name: String, $values: SavePoolInput!, $targets: [SaveTargetInput!]) {
    savePool(name: $name, values: $values, targets: $targets) {
      id
    }
  }
`;

const DELETE_POOL = gql`
  mutation DeletePool($id: UUID!) {
    deletePool(where: { id: { eq: $id } }) {
      id
    }
  }
`;

/** The rule llm-router checks a provider's or a pool's name against, so the form can say so first. */
const NAME_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;

const NAME_HINT = 'Lowercase letters, digits, dots, dashes and underscores, starting with a letter or digit.';

const URL_PATTERN = /^https?:\/\/\S+$/;

/** The least load factor llm-router takes: a target is never moved off below the average. */
const MIN_LOAD_FACTOR = 1;

const STRATEGIES = [
  { value: 'LEAST_BUSY', label: 'Least busy' },
  { value: 'ROUND_ROBIN', label: 'In turn' },
  { value: 'RANDOM', label: 'At random' },
];

const AFFINITIES = [
  { value: 'STICKY', label: 'Keep a conversation on one target' },
  { value: 'NONE', label: 'Place every call on its own' },
];

interface Provider {
  id: string;
  name: string;
  displayName: string | null;
  description: string | null;
  baseUrl: string;
  headers: Record<string, unknown>;
  enabled: boolean;
  apiKeySet: boolean;
}

interface Pool {
  id: string;
  name: string;
  displayName: string | null;
  description: string | null;
  enabled: boolean;
  strategy: string;
  affinity: string;
  maxLoadFactor: number | null;
  targets: { id: string; providerId: string; model: string }[];
}

interface Setup {
  providers: Provider[];
  pools: Pool[];
}

interface ProviderDraft {
  name: string;
  displayName: string;
  baseUrl: string;
  headers: string;
  description: string;
  enabled: boolean;
  apiKey: string;
}

interface PoolDraft {
  name: string;
  displayName: string;
  strategy: string;
  affinity: string;
  maxLoadFactor: string;
  description: string;
  enabled: boolean;
  /** In the pool's order. `key` tells rows apart, as one target may be listed twice. */
  targets: { key: string; providerId: string; model: string }[];
}

/**
 * Says why a name would be refused.
 *
 * @param name - The name typed.
 * @returns The rule, or undefined when the name keeps it.
 */
function nameError(name: string): string | undefined {
  return name.trim() === '' || NAME_PATTERN.test(name.trim()) ? undefined : NAME_HINT;
}

/**
 * Writes a provider's headers as the lines the form edits, one `Name: value` to a line.
 *
 * @param headers - The headers llm-router holds.
 * @returns The lines.
 */
function headerLinesOf(headers: Record<string, unknown>): string {
  return Object.entries(headers)
    .map(([name, value]) => `${name}: ${String(value)}`)
    .join('\n');
}

/**
 * Reads the form's header lines back into the record a provider is saved with. A blank line is skipped.
 *
 * @param lines - The lines typed.
 * @returns The headers, or the first line that has no `Name:` in front of its value.
 */
function headersOf(lines: string): { headers: Record<string, string> } | { badLine: string } {
  const headers: Record<string, string> = {};
  for (const line of lines.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') {
      continue;
    }
    const colon = trimmed.indexOf(':');
    const name = colon < 1 ? '' : trimmed.slice(0, colon).trim();
    if (name === '') {
      return { badLine: trimmed };
    }
    headers[name] = trimmed.slice(colon + 1).trim();
  }
  return { headers };
}

/**
 * Fills the provider form from a provider, or empty for a new one. The key is never filled: it is never served.
 *
 * @param provider - The provider, or null.
 * @returns The draft.
 */
function providerDraftOf(provider: Provider | null): ProviderDraft {
  return {
    name: provider?.name ?? '',
    displayName: provider?.displayName ?? '',
    baseUrl: provider?.baseUrl ?? '',
    headers: provider === null ? '' : headerLinesOf(provider.headers),
    description: provider?.description ?? '',
    enabled: provider?.enabled ?? true,
    apiKey: '',
  };
}

/**
 * Fills the pool form from a pool, or with llm-router's defaults for a new one.
 *
 * @param pool - The pool, or null.
 * @returns The draft.
 */
function poolDraftOf(pool: Pool | null): PoolDraft {
  return {
    name: pool?.name ?? '',
    displayName: pool?.displayName ?? '',
    strategy: pool?.strategy ?? 'LEAST_BUSY',
    affinity: pool?.affinity ?? 'STICKY',
    maxLoadFactor: pool?.maxLoadFactor === null || pool === null ? '' : String(pool.maxLoadFactor),
    description: pool?.description ?? '',
    enabled: pool?.enabled ?? true,
    targets: (pool?.targets ?? []).map(({ id, providerId, model }) => ({ key: id, providerId, model })),
  };
}

/**
 * Sums a pool up in one line: how it places calls and how many targets it has.
 *
 * @param pool - The pool.
 * @returns Such as "Least busy · sticky · 2 targets".
 */
function poolSummary(pool: Pool): string {
  const strategy = STRATEGIES.find((one) => one.value === pool.strategy)?.label ?? pool.strategy;
  const count = pool.targets.length;
  const targets = count === 0 ? 'no targets' : `${count} target${count === 1 ? '' : 's'}`;
  return [strategy, pool.affinity === 'STICKY' ? 'sticky' : null, targets].filter(Boolean).join(' · ');
}

/**
 * Turns a thrown value into the line the form shows.
 *
 * @param thrown - What the save threw.
 * @returns Its message.
 */
function messageOf(thrown: unknown): string {
  return thrown instanceof Error ? thrown.message : String(thrown);
}

/**
 * Says why llm-router refused a change, naming it so a failure still says which service refused.
 *
 * @param thrown - What the change threw.
 * @returns The line to show.
 */
function refusalOf(thrown: unknown): string {
  return `Couldn't save in llm-router: ${messageOf(thrown)}`;
}

/**
 * Runs a change made from a row, and reports a refusal, since a row has no form to show it in.
 *
 * @param change - The change.
 * @param onError - Told the refusal, or null as the change starts.
 * @returns Once the change has settled.
 */
async function changeFromRow(change: () => Promise<unknown>, onError: (error: string | null) => void): Promise<void> {
  onError(null);
  try {
    await change();
  } catch (thrown) {
    onError(refusalOf(thrown));
  }
}

/**
 * A provider's values as they are now, to save it again with one of them changed.
 *
 * @param provider - The provider.
 * @returns Its saved values.
 */
function providerValuesOf(provider: Provider) {
  const { name, displayName, baseUrl, headers, description, enabled } = provider;
  return { name, displayName, baseUrl, headers, description, enabled };
}

/**
 * A pool's values as they are now, to save it again with one of them changed. Its targets are not among them.
 *
 * @param pool - The pool.
 * @returns Its saved values.
 */
function poolValuesOf(pool: Pool) {
  const { name, displayName, strategy, affinity, maxLoadFactor, description, enabled } = pool;
  return { name, displayName, strategy, affinity, maxLoadFactor, description, enabled };
}

/**
 * Adds or edits a provider: a model server calls are forwarded to, its address, headers, key and switch.
 *
 * @param props - The provider being edited (null to add one), and what to do when done.
 * @returns The form.
 */
function ProviderForm({ provider, onDone }: { provider: Provider | null; onDone: () => void }) {
  const [initial] = useState<ProviderDraft>(providerDraftOf(provider));
  const [draft, setDraft] = useState<ProviderDraft>(initial);
  const [error, setError] = useState<string | null>(null);
  const save = useMutation(SAVE_PROVIDER);
  const set = (patch: Partial<ProviderDraft>) => setDraft({ ...draft, ...patch });
  const isEdit = provider !== null;
  const isChanged = JSON.stringify(draft) !== JSON.stringify(initial);
  const parsed = headersOf(draft.headers);
  const urlError =
    draft.baseUrl.trim() === '' || URL_PATTERN.test(draft.baseUrl.trim()) ? undefined : 'An http or https URL.';
  const headersError = 'badLine' in parsed ? `"${parsed.badLine}" has no name: write Name: value.` : undefined;
  const isReady =
    draft.name.trim() !== '' &&
    draft.baseUrl.trim() !== '' &&
    nameError(draft.name) === undefined &&
    urlError === undefined &&
    headersError === undefined;

  const submit = async () => {
    setError(null);
    try {
      await save.mutate({
        name: provider?.name,
        // Sent only when one is typed: left out, llm-router keeps the stored key.
        apiKey: draft.apiKey.trim() === '' ? undefined : draft.apiKey.trim(),
        values: {
          name: draft.name.trim(),
          displayName: draft.displayName.trim() === '' ? null : draft.displayName.trim(),
          baseUrl: draft.baseUrl.trim(),
          headers: 'headers' in parsed ? parsed.headers : {},
          description: draft.description,
          enabled: draft.enabled,
        },
      });
      onDone();
    } catch (thrown) {
      setError(refusalOf(thrown));
    }
  };

  return (
    <DialogLayout
      open
      onOpenChange={(isOpen) => {
        if (isOpen === false) {
          onDone();
        }
      }}
      size="md"
      title={isEdit ? `Edit ${provider.name}` : 'New provider'}
      description="A model server calls are forwarded to: anything that speaks OpenAI's API."
      hasUnsavedChanges={isChanged && save.isPending === false}
      contentSlot={
        <div className="flex flex-col gap-3">
          <FieldRow
            contentSlot={[
              <FormField
                key="name"
                label="Name"
                required
                description={
                  isEdit
                    ? 'Clients name its models as <name>/<model>, so renaming breaks those that use the old name.'
                    : 'Clients name its models as <name>/<model>.'
                }
                error={nameError(draft.name)}
                controlSlot={(props) => <Input {...props} value={draft.name} onChangeText={(name) => set({ name })} />}
              />,
              <FormField
                key="displayName"
                label="Display name"
                controlSlot={(props) => (
                  <Input {...props} value={draft.displayName} onChangeText={(displayName) => set({ displayName })} />
                )}
              />,
            ]}
          />
          <FormField
            label="Base URL"
            required
            description="Its OpenAI address, version path included, such as http://ollama:11434/v1."
            error={urlError}
            controlSlot={(props) => (
              <Input {...props} value={draft.baseUrl} onChangeText={(baseUrl) => set({ baseUrl })} />
            )}
          />
          <FormField
            label="API key"
            description={
              provider?.apiKeySet
                ? "A key is stored. Leave this blank to keep it, or type a new one to replace it. Clear it from the row's ⋯ menu."
                : 'Sent as Authorization: Bearer with every call to it. Once saved it is never shown again.'
            }
            controlSlot={(props) => (
              <PasswordInput
                {...props}
                autoComplete="off"
                placeholder={provider?.apiKeySet ? 'Stored: leave blank to keep it' : 'None'}
                showLabel="Show API key"
                hideLabel="Hide API key"
                value={draft.apiKey}
                onChangeText={(apiKey) => set({ apiKey })}
              />
            )}
          />
          <FormField
            label="Extra headers"
            description="One Name: value to a line, sent with every call to it. They are shown here, so put a key in the API key instead."
            error={headersError}
            controlSlot={(props) => (
              <Textarea
                {...props}
                rows={3}
                className="font-mono"
                value={draft.headers}
                onChangeText={(headers) => set({ headers })}
              />
            )}
          />
          <FormField
            label="Description"
            controlSlot={(props) => (
              <Textarea
                {...props}
                rows={2}
                value={draft.description}
                onChangeText={(description) => set({ description })}
              />
            )}
          />
          <SwitchField
            id="provider-enabled"
            label="Takes calls"
            description="Off, it serves no models anywhere, and pools pass it over."
            checked={draft.enabled}
            onCheckedChange={(enabled) => set({ enabled })}
          />
          {error === null ? null : <Alert variant="destructive" title="Not saved" description={error} />}
        </div>
      }
      footerActionsSlot={(close) => (
        <>
          <Button variant="outline" content="Cancel" onClick={close} />
          <Button
            variant="positive"
            content={isEdit ? 'Save changes' : 'Add provider'}
            loading={save.isPending}
            disabled={isReady === false || (isEdit && isChanged === false)}
            onClick={submit}
          />
        </>
      )}
    />
  );
}

/**
 * A pool's targets as one ordered list, with a row to add one: a provider and the model's id there, suggested from
 * what the provider lists now.
 *
 * @param props - The targets, every provider a target may name, and what to do on a change.
 * @returns The field.
 */
function TargetsField({
  targets,
  providers,
  onValueChange,
}: {
  targets: PoolDraft['targets'];
  providers: Provider[];
  onValueChange: (targets: PoolDraft['targets']) => void;
}) {
  const [providerId, setProviderId] = useState<string | undefined>(undefined);
  const [model, setModel] = useState('');
  const [added, setAdded] = useState(0);
  const listing = useQuery<{ providerModels: { models: { upstreamId: string }[]; skipped: { error: string }[] } }>(
    PROVIDER_MODELS,
    { variables: { id: providerId }, enabled: providerId !== undefined },
  );
  const listed = listing.data?.providerModels;
  const modelOptions = (listed?.models ?? []).map((one) => ({ value: one.upstreamId, label: one.upstreamId }));
  const skipped = listed?.skipped[0]?.error;
  const nameOf = (id: string) => providers.find((one) => one.id === id)?.name ?? 'gone';
  const canAdd = providerId !== undefined && model.trim() !== '';
  const move = (from: number, to: number) => {
    const next = [...targets];
    const [moved] = next.splice(from, 1);
    if (moved !== undefined) {
      next.splice(to, 0, moved);
    }
    onValueChange(next);
  };
  const add = () => {
    if (providerId === undefined) {
      return;
    }
    onValueChange([...targets, { key: `added-${added}`, providerId, model: model.trim() }]);
    setAdded(added + 1);
    setModel('');
  };

  return (
    <Section
      level={3}
      title="Targets"
      description="Where a call to this pool may go, picked by its strategy. List a target twice to give it twice the calls; with none, calls naming it are refused."
      contentSlot={
        <div className="flex flex-col gap-3">
          {targets.length === 0 ? (
            <EmptyState compact title="No targets yet." />
          ) : (
            <List
              label="Targets"
              contentSlot={targets.map((target, index) => {
                const id = `${nameOf(target.providerId)}/${target.model}`;
                return (
                  <ListItem
                    key={target.key}
                    title={id}
                    titleClassName="font-mono"
                    actionSlot={
                      <span className="flex gap-1">
                        <Button
                          variant="outline"
                          size="icon-sm"
                          aria-label={`Move ${id} up`}
                          disabled={index === 0}
                          iconSlot={<ChevronUp />}
                          onClick={() => move(index, index - 1)}
                        />
                        <Button
                          variant="outline"
                          size="icon-sm"
                          aria-label={`Move ${id} down`}
                          disabled={index === targets.length - 1}
                          iconSlot={<ChevronDown />}
                          onClick={() => move(index, index + 1)}
                        />
                        <Button
                          variant="destructive-outline"
                          size="icon-sm"
                          aria-label={`Remove ${id}`}
                          iconSlot={<Trash2 />}
                          onClick={() => onValueChange(targets.filter((_, at) => at !== index))}
                        />
                      </span>
                    }
                  />
                );
              })}
            />
          )}
          <div className="grid gap-2 sm:grid-cols-[12rem_1fr_auto] sm:items-end">
            <Combobox
              aria-label="Provider"
              placeholder={providers.length === 0 ? 'No providers yet' : 'Provider'}
              disabled={providers.length === 0}
              options={providers.map((one) => ({ value: one.id, label: one.name }))}
              value={providerId}
              onValueChange={(next) => {
                setProviderId(next);
                setModel('');
              }}
            />
            <Combobox
              aria-label="Model at the provider"
              placeholder="Model at the provider, such as qwen3:8b"
              searchable
              freeText
              popoverLabel="Model at the provider"
              disabled={providerId === undefined}
              options={modelOptions}
              emptyMessage={listing.isLoading ? 'Loading its models…' : (skipped ?? 'It lists no models. Type the id.')}
              value={model === '' ? undefined : model}
              onValueChange={setModel}
            />
            <Button
              variant="info-outline"
              iconSlot={<Plus />}
              content="Add"
              disabled={canAdd === false}
              onClick={add}
            />
          </div>
        </div>
      }
    />
  );
}

/**
 * Makes or edits a pool: one model name served by several targets, how it picks one, and the targets themselves,
 * saved together.
 *
 * @param props - The pool being edited (null to make one), every provider a target may name, and what to do when done.
 * @returns The form.
 */
function PoolForm({ pool, providers, onDone }: { pool: Pool | null; providers: Provider[]; onDone: () => void }) {
  const [initial] = useState<PoolDraft>(poolDraftOf(pool));
  const [draft, setDraft] = useState<PoolDraft>(initial);
  const [error, setError] = useState<string | null>(null);
  const save = useMutation(SAVE_POOL);
  const set = (patch: Partial<PoolDraft>) => setDraft({ ...draft, ...patch });
  const isEdit = pool !== null;
  const isChanged = JSON.stringify(draft) !== JSON.stringify(initial);
  const loadFactor = draft.maxLoadFactor.trim() === '' ? null : Number(draft.maxLoadFactor);
  const loadFactorError =
    loadFactor === null || loadFactor >= MIN_LOAD_FACTOR ? undefined : `At least ${MIN_LOAD_FACTOR}, or empty for off.`;
  // A save replaces the pool's whole target list, so a pool that may have more than were read is not saved from here.
  const isCut = (pool?.targets.length ?? 0) >= MAX_TARGETS;
  const isReady =
    isCut === false && draft.name.trim() !== '' && nameError(draft.name) === undefined && loadFactorError === undefined;
  const providerName = (id: string) => providers.find((one) => one.id === id)?.name;

  const submit = async () => {
    setError(null);
    try {
      await save.mutate({
        name: pool?.name,
        values: {
          name: draft.name.trim(),
          displayName: draft.displayName.trim() === '' ? null : draft.displayName.trim(),
          strategy: draft.strategy,
          affinity: draft.affinity,
          maxLoadFactor: loadFactor,
          description: draft.description,
          enabled: draft.enabled,
        },
        targets: draft.targets.flatMap(({ providerId, model }) => {
          const provider = providerName(providerId);
          return provider === undefined ? [] : [{ provider, model }];
        }),
      });
      onDone();
    } catch (thrown) {
      setError(refusalOf(thrown));
    }
  };

  return (
    <DialogLayout
      open
      onOpenChange={(isOpen) => {
        if (isOpen === false) {
          onDone();
        }
      }}
      size="lg"
      title={isEdit ? `Edit ${pool.name}` : 'New pool'}
      description="One model name served by several targets, the router picking one for each call."
      hasUnsavedChanges={isChanged && save.isPending === false}
      contentSlot={
        <div className="flex flex-col gap-3">
          <FieldRow
            contentSlot={[
              <FormField
                key="name"
                label="Name"
                required
                description={
                  isEdit
                    ? 'Clients ask for the pool by it, so renaming breaks those that use the old name.'
                    : 'Clients ask for the pool by it, as their model.'
                }
                error={nameError(draft.name)}
                controlSlot={(props) => <Input {...props} value={draft.name} onChangeText={(name) => set({ name })} />}
              />,
              <FormField
                key="displayName"
                label="Display name"
                controlSlot={(props) => (
                  <Input {...props} value={draft.displayName} onChangeText={(displayName) => set({ displayName })} />
                )}
              />,
            ]}
          />
          <FieldRow
            contentSlot={[
              <FormField
                key="strategy"
                label="Picks a target"
                controlSlot={(props) => (
                  <Combobox
                    {...props}
                    options={STRATEGIES}
                    value={draft.strategy}
                    onValueChange={(strategy) => set({ strategy })}
                  />
                )}
              />,
              <FormField
                key="affinity"
                label="Conversations"
                controlSlot={(props) => (
                  <Combobox
                    {...props}
                    options={AFFINITIES}
                    value={draft.affinity}
                    onValueChange={(affinity) => set({ affinity })}
                  />
                )}
              />,
            ]}
          />
          <FormField
            label="Load factor"
            description="A kept conversation moves on once its target holds more than this times the average. Empty is off; 1.25 is a good start."
            error={loadFactorError}
            controlSlot={(props) => (
              <Input
                {...props}
                type="number"
                min={MIN_LOAD_FACTOR}
                step={0.05}
                value={draft.maxLoadFactor}
                onChangeText={(maxLoadFactor) => set({ maxLoadFactor })}
              />
            )}
          />
          <FormField
            label="Description"
            controlSlot={(props) => (
              <Textarea
                {...props}
                rows={2}
                value={draft.description}
                onChangeText={(description) => set({ description })}
              />
            )}
          />
          <SwitchField
            id="pool-enabled"
            label="Takes calls"
            description="Off, calls naming it are refused."
            checked={draft.enabled}
            onCheckedChange={(enabled) => set({ enabled })}
          />
          <TargetsField targets={draft.targets} providers={providers} onValueChange={(targets) => set({ targets })} />
          {isCut ? (
            <Alert
              variant="warning"
              title={`Only the first ${MAX_TARGETS} targets are shown`}
              description="Saving would drop the rest, so this pool can't be edited here."
            />
          ) : null}
          {error === null ? null : <Alert variant="destructive" title="Not saved" description={error} />}
        </div>
      }
      footerActionsSlot={(close) => (
        <>
          <Button variant="outline" content="Cancel" onClick={close} />
          <Button
            variant="positive"
            content={isEdit ? 'Save changes' : 'Create pool'}
            loading={save.isPending}
            disabled={isReady === false || (isEdit && isChanged === false)}
            onClick={submit}
          />
        </>
      )}
    />
  );
}

/**
 * One provider: its name, address and key, its on/off switch, Edit and Delete, and Clear key in a ⋯ menu when a key
 * is stored.
 *
 * @param props - The provider, what to do to edit it, and where to report a refused change.
 * @returns The row.
 */
function ProviderRow({
  provider,
  onEdit,
  onError,
}: {
  provider: Provider;
  onEdit: (provider: Provider) => void;
  onError: (error: string | null) => void;
}) {
  const save = useMutation(SAVE_PROVIDER);
  const remove = useMutation(DELETE_PROVIDER);
  const [isClearing, setIsClearing] = useState(false);
  const { name } = provider;
  // apiKey left out keeps the stored key; null removes it.
  const saveWith = (patch: { enabled?: boolean; apiKey?: null }) =>
    changeFromRow(
      () =>
        save.mutate({
          name,
          values: { ...providerValuesOf(provider), enabled: patch.enabled ?? provider.enabled },
          apiKey: patch.apiKey,
        }),
      onError,
    );
  return (
    <ListItem
      title={provider.displayName ?? name}
      description={[provider.displayName === null ? null : name, provider.baseUrl].filter(Boolean).join(' · ')}
      meta={
        <Badge variant={provider.apiKeySet ? 'positive-soft' : 'outline'}>
          {provider.apiKeySet ? 'Key set' : 'No key'}
        </Badge>
      }
      actionSlot={
        <span className="flex items-center gap-1">
          <Switch
            aria-label={`${name} takes calls`}
            hint="Takes calls"
            checked={provider.enabled}
            disabled={save.isPending}
            onCheckedChange={(enabled) => saveWith({ enabled })}
          />
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={`Edit ${name}`}
            iconSlot={<Pencil />}
            onClick={() => onEdit(provider)}
          />
          <ConfirmButton
            size="icon-sm"
            aria-label={`Delete ${name}`}
            iconSlot={<Trash2 />}
            title={`Delete ${name}?`}
            description="Its models stop being served, it leaves every workspace and pool, and its usage counts go with it."
            loading={remove.isPending}
            onConfirm={() => changeFromRow(() => remove.mutate({ id: provider.id }), onError)}
          />
          {provider.apiKeySet ? (
            <>
              <Menu>
                <MenuTrigger asChild>
                  <Button variant="outline" size="icon-sm" aria-label={`More for ${name}`} iconSlot={<Ellipsis />} />
                </MenuTrigger>
                <MenuContent align="end">
                  <MenuItem
                    iconSlot={<KeyRound />}
                    label="Clear key"
                    destructive
                    onSelect={() => setIsClearing(true)}
                  />
                </MenuContent>
              </Menu>
              <ConfirmDialog
                open={isClearing}
                onOpenChange={setIsClearing}
                title={`Clear ${name}'s key?`}
                description="Its calls go out with no Authorization header, so a server that needs the key refuses them until one is saved again."
                confirmLabel="Clear key"
                onConfirm={() => saveWith({ apiKey: null })}
              />
            </>
          ) : null}
        </span>
      }
    />
  );
}

/**
 * One pool: its name, how it places calls, and its targets, with its on/off switch, Edit and Delete.
 *
 * @param props - The pool, every provider (to name its targets), what to do to edit it, and where to report a
 *   refused change.
 * @returns The row.
 */
function PoolRow({
  pool,
  providers,
  onEdit,
  onError,
}: {
  pool: Pool;
  providers: Provider[];
  onEdit: (pool: Pool) => void;
  onError: (error: string | null) => void;
}) {
  const save = useMutation(SAVE_POOL);
  const remove = useMutation(DELETE_POOL);
  const { name } = pool;
  const targets = pool.targets
    .map((target) => `${providers.find((one) => one.id === target.providerId)?.name ?? 'gone'}/${target.model}`)
    .join(', ');
  // Targets left out are kept as they are, so the switch saves only the pool's values, however many targets it has.
  const setEnabled = (enabled: boolean) =>
    changeFromRow(() => save.mutate({ name, values: { ...poolValuesOf(pool), enabled } }), onError);
  return (
    <ListItem
      title={pool.displayName ?? name}
      description={[pool.displayName === null ? null : name, poolSummary(pool), targets].filter(Boolean).join(' · ')}
      actionSlot={
        <span className="flex items-center gap-1">
          <Switch
            aria-label={`${name} takes calls`}
            hint="Takes calls"
            checked={pool.enabled}
            disabled={save.isPending}
            onCheckedChange={setEnabled}
          />
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={`Edit ${name}`}
            iconSlot={<Pencil />}
            onClick={() => onEdit(pool)}
          />
          <ConfirmButton
            size="icon-sm"
            aria-label={`Delete ${name}`}
            iconSlot={<Trash2 />}
            title={`Delete ${name}?`}
            description="Calls naming it are refused, and it leaves every workspace that serves it."
            loading={remove.isPending}
            onConfirm={() => changeFromRow(() => remove.mutate({ id: pool.id }), onError)}
          />
        </span>
      }
    />
  );
}

/**
 * The Models tab: llm-router's providers and pools, what a workspace's model pickers choose from, with forms to add,
 * edit and delete each and a switch to turn each on or off.
 *
 * @returns The module.
 */
export default function LlmProviders() {
  const [editingProvider, setEditingProvider] = useState<Provider | 'new' | null>(null);
  const [editingPool, setEditingPool] = useState<Pool | 'new' | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  const query = useQuery<Setup>(SETUP);
  const providers = query.data?.providers ?? [];
  const pools = query.data?.pools ?? [];
  // Until llm-router answers, LoadState says why, and neither list claims to be empty.
  const isLoaded = query.data !== undefined;
  return (
    <CardLayout
      title="Models"
      description="Where models come from, and pools that spread one model name over several."
      contentSlot={
        <div className="flex flex-col gap-6">
          {editingProvider === null ? null : (
            <ProviderForm
              provider={editingProvider === 'new' ? null : editingProvider}
              onDone={() => setEditingProvider(null)}
            />
          )}
          {editingPool === null ? null : (
            <PoolForm
              pool={editingPool === 'new' ? null : editingPool}
              providers={providers}
              onDone={() => setEditingPool(null)}
            />
          )}
          <LoadState query={query} what="llm-router's providers and pools" count={1} compact />
          {rowError === null ? null : <Alert variant="destructive" title="Not saved" description={rowError} />}
          <Section
            level={2}
            title="Providers"
            description="Anything that speaks OpenAI's API. A workspace serves every model of the providers it picks."
            actionSlot={
              <Button
                variant="info-outline"
                size="sm"
                iconSlot={<Plus />}
                content="New provider"
                onClick={() => setEditingProvider('new')}
              />
            }
            contentSlot={
              isLoaded && providers.length === 0 ? (
                <EmptyState compact title="No providers yet." />
              ) : (
                <List
                  label="Providers"
                  contentSlot={providers.map((provider) => (
                    <ProviderRow
                      key={provider.id}
                      provider={provider}
                      onEdit={setEditingProvider}
                      onError={setRowError}
                    />
                  ))}
                />
              )
            }
          />
          <Section
            level={2}
            title="Pools"
            description="One model name served by several targets. A workspace serves each pool it picks, by name."
            actionSlot={
              <Button
                variant="info-outline"
                size="sm"
                iconSlot={<Plus />}
                content="New pool"
                onClick={() => setEditingPool('new')}
              />
            }
            contentSlot={
              isLoaded && pools.length === 0 ? (
                <EmptyState compact title="No pools yet." />
              ) : (
                <List
                  label="Pools"
                  contentSlot={pools.map((pool) => (
                    <PoolRow
                      key={pool.id}
                      pool={pool}
                      providers={providers}
                      onEdit={setEditingPool}
                      onError={setRowError}
                    />
                  ))}
                />
              )
            }
          />
        </div>
      }
    />
  );
}
