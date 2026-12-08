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
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Pencil, Plus, Trash2 } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';

// agent-router's agents, its providers (to see whether the shared one is there yet), and the models agents may name,
// as `<provider>/<model>`. agent-router refuses a query that costs over 50000, rows times fields, which this stays well
// under.
const SETUP = gql`
  query AgentSetup {
    providers(limit: 100) {
      name
      baseUrl
    }
    agents(limit: 200, orderBy: { name: { direction: asc, priority: 1 } }) {
      id
      name
      liveRevision {
        id
        number
        document
        warnings
      }
    }
    offeredModels {
      ref
      available
    }
  }
`;

// Adds the provider named $name, or moves it to $baseUrl. Its stored key, if any, is kept.
const SET_PROVIDER = gql`
  mutation SetProvider($name: String!, $baseUrl: String!) {
    setProvider(name: $name, baseUrl: $baseUrl) {
      id
    }
  }
`;

// Adds an agent from its document, named by the document's id; its first revision goes live.
const CREATE_AGENT = gql`
  mutation CreateAgent($document: JSON!) {
    createAgent(document: $document) {
      id
    }
  }
`;

// Saves a new revision of the agent, which goes live at once.
const SAVE_AGENT = gql`
  mutation SaveAgent($id: UUID!, $document: JSON!, $message: String) {
    saveAgent(id: $id, document: $document, message: $message) {
      id
    }
  }
`;

const DELETE_AGENT = gql`
  mutation DeleteAgent($id: UUID!) {
    deleteAgent(where: { id: { eq: $id } }) {
      id
    }
  }
`;

/** The format of an agent's document that agent-router stores. */
const AGENT_SPEC = 'cubicecho.agent/2';

/** The name of the prompt part a new agent's system prompt is saved as. */
const IDENTITY_PART = 'identity';

/** The rule agent-router checks an agent's name against, so the form can say so first. */
const NAME_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;

const NAME_HINT = 'Lowercase letters, digits, dots, dashes and underscores, starting with a letter or digit.';

/**
 * The provider every agent's shared models come from: llm-router's /v1, at its address inside the ai-router stack,
 * which is where agent-router reaches it. Made on the first save of an agent, so nobody has to set it up.
 */
const SHARED_PROVIDER: Provider = { name: 'llm-router', baseUrl: 'http://llm-router:3000/v1' };

/** A workspace's own provider is `llm-<slug>`, at llm-router's `/w/<slug>/v1`, as the workspace form links it. */
const WORKSPACE_PROVIDER = /^llm-(.+)$/;

interface Provider {
  name: string;
  baseUrl: string;
}

interface OfferedModel {
  ref: string;
  available: boolean;
}

/** One row of the model picker, as `Combobox` takes it. */
interface ModelOption {
  value: string;
  label: string;
  group: string;
  keywords?: string[];
  hint: string | undefined;
  className: string;
}

/** One part of an agent's prompt, as its document holds it. */
interface PromptPart {
  role?: string;
  name?: string;
  content?: unknown;
}

/** The parts of an agent's document this form reads; the rest is kept as it is. */
interface AgentDocument {
  name?: string;
  model?: { model?: string };
  prompt?: PromptPart[];
  [field: string]: unknown;
}

interface Agent {
  id: string;
  name: string;
  liveRevision: { id: string; number: number; document: AgentDocument; warnings: string[] | null } | null;
}

interface Setup {
  providers: Provider[];
  agents: Agent[];
  offeredModels: OfferedModel[];
}

interface AgentDraft {
  name: string;
  displayName: string;
  model: string;
  prompt: string;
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
 * Turns a thrown value into the line the form shows.
 *
 * @param thrown - What the save threw.
 * @returns Its message.
 */
function messageOf(thrown: unknown): string {
  return thrown instanceof Error ? thrown.message : String(thrown);
}

/**
 * Finds the prompt part the form edits as the system prompt: the first with the system role.
 *
 * @param document - The agent's document.
 * @returns Its index, or -1 when it has none.
 */
function systemPartIndex(document: AgentDocument): number {
  return (document.prompt ?? []).findIndex((part) => part.role === 'system');
}

/**
 * Fills the agent form from an agent's live document, or empty for a new one.
 *
 * @param agent - The agent, or null.
 * @returns The draft.
 */
function agentDraftOf(agent: Agent | null): AgentDraft {
  const document = agent?.liveRevision?.document ?? {};
  const content = (document.prompt ?? [])[systemPartIndex(document)]?.content;
  return {
    name: agent?.name ?? '',
    displayName: typeof document.name === 'string' ? document.name : '',
    model: document.model?.model ?? '',
    prompt: typeof content === 'string' ? content : '',
  };
}

/**
 * Writes the form into an agent's document. A new agent is made from the form alone; an edit keeps everything else in
 * the live document, and changes only its name, its model and its first system part (dropped when left empty).
 *
 * @param draft - The form.
 * @param agent - The agent being edited, or null for a new one.
 * @returns The document to save.
 */
function documentOf(draft: AgentDraft, agent: Agent | null): AgentDocument {
  const live = agent?.liveRevision?.document ?? { spec: AGENT_SPEC, id: draft.name.trim() };
  const prompt = [...(live.prompt ?? [])];
  const index = systemPartIndex(live);
  const content = draft.prompt.trim();
  if (index === -1 && content !== '') {
    prompt.unshift({ role: 'system', name: IDENTITY_PART, content });
  } else if (index !== -1 && content === '') {
    prompt.splice(index, 1);
  } else if (index !== -1) {
    prompt[index] = { ...prompt[index], content };
  }
  return {
    ...live,
    name: draft.displayName.trim() === '' ? draft.name.trim() : draft.displayName.trim(),
    model: { ...live.model, model: draft.model.trim() },
    prompt,
  };
}

/**
 * Turns the models agents may name into the picker's options: the shared ones first, then each workspace's own under
 * its own heading, then anything else agent-router offers.
 *
 * @param models - What agent-router offers, as `<provider>/<model>`.
 * @returns The options, in that order.
 */
function modelOptionsOf(models: OfferedModel[]): ModelOption[] {
  const shared: ModelOption[] = [];
  const workspaces: ModelOption[] = [];
  const others: ModelOption[] = [];
  for (const { ref, available } of models) {
    const slash = ref.indexOf('/');
    const provider = ref.slice(0, slash);
    const model = ref.slice(slash + 1);
    const workspace = WORKSPACE_PROVIDER.exec(provider)?.[1];
    const hint = available ? undefined : 'No worker free now';
    if (provider === SHARED_PROVIDER.name) {
      shared.push({ value: ref, label: model, group: 'Shared', keywords: [ref], hint, className: 'font-mono' });
    } else if (workspace === undefined) {
      others.push({ value: ref, label: ref, group: 'Other', hint, className: 'font-mono' });
    } else {
      workspaces.push({
        value: ref,
        label: `${model} (workspace ${workspace})`,
        group: `Only in workspace ${workspace}`,
        keywords: [ref],
        hint,
        className: 'font-mono',
      });
    }
  }
  workspaces.sort((a, b) => a.group.localeCompare(b.group));
  return [...shared, ...workspaces, ...others];
}

/**
 * Adds or edits an agent: its name (the model an app asks for), the model it calls, and its system prompt. An edit
 * saves a new revision, which goes live at once. Either first makes sure the shared provider is there, at its address,
 * so the shared models resolve.
 *
 * @param props - The agent being edited (null to add one), the models it may name, the shared provider as agent-router
 * has it (undefined when it has none), and what to do when done.
 * @returns The form.
 */
function AgentForm({
  agent,
  models,
  sharedProvider,
  onDone,
}: {
  agent: Agent | null;
  models: OfferedModel[];
  sharedProvider: Provider | undefined;
  onDone: () => void;
}) {
  const options = modelOptionsOf(models);
  const hasShared = options.some((option) => option.group === 'Shared');
  const [initial] = useState<AgentDraft>(() => {
    const draft = agentDraftOf(agent);
    const suggested = hasShared ? options[0]?.value : undefined;
    return agent === null && suggested !== undefined ? { ...draft, model: suggested } : draft;
  });
  const [draft, setDraft] = useState<AgentDraft>(initial);
  const [error, setError] = useState<string | null>(null);
  const linkShared = useMutation(SET_PROVIDER);
  const create = useMutation(CREATE_AGENT);
  const saveRevision = useMutation(SAVE_AGENT);
  const isSaving = linkShared.isPending || create.isPending || saveRevision.isPending;
  const set = (patch: Partial<AgentDraft>) => setDraft({ ...draft, ...patch });
  const isEdit = agent !== null;
  const isChanged = JSON.stringify(draft) !== JSON.stringify(initial);
  const isReady = draft.name.trim() !== '' && draft.model.trim() !== '' && nameError(draft.name) === undefined;
  const isSharedLinked = sharedProvider?.baseUrl === SHARED_PROVIDER.baseUrl;

  const submit = async () => {
    setError(null);
    try {
      if (isSharedLinked === false) {
        await linkShared.mutate({ ...SHARED_PROVIDER });
      }
      const document = documentOf(draft, agent);
      if (agent === null) {
        await create.mutate({ document });
      } else {
        await saveRevision.mutate({ id: agent.id, document, message: 'Saved in Symphony' });
      }
      onDone();
    } catch (thrown) {
      setError(`Couldn't save in agent-router: ${messageOf(thrown)}`);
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
      title={isEdit ? `Edit ${agent.name}` : 'New agent'}
      description="Apps ask for an agent by its name, as the model on /v1."
      hasUnsavedChanges={isChanged && isSaving === false}
      contentSlot={
        <div className="flex flex-col gap-3">
          <FieldRow
            contentSlot={[
              <FormField
                key="name"
                label="Name"
                required
                description={isEdit ? 'An agent keeps its name.' : 'Apps send it as model. It cannot change.'}
                error={nameError(draft.name)}
                controlSlot={(props) => (
                  <Input {...props} value={draft.name} disabled={isEdit} onChangeText={(name) => set({ name })} />
                )}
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
            label="Model"
            required
            description={
              hasShared
                ? "Shared models run in every workspace; a workspace's own run only there. A model nothing offers saves, but its runs fail."
                : 'Models appear once the first agent is saved. Until then, type one as <provider>/<model>.'
            }
            controlSlot={(props) => (
              <Combobox
                {...props}
                freeText
                options={options}
                value={draft.model === '' ? undefined : draft.model}
                placeholder={options.length === 0 ? 'Type <provider>/<model>' : 'Choose or type a model'}
                searchPlaceholder="Search or type a model"
                popoverLabel="Model"
                onValueChange={(model) => set({ model })}
              />
            )}
          />
          <FormField
            label="System prompt"
            description={
              isEdit
                ? "Its first system part. The document's other parts and settings are kept as they are."
                : 'What the agent is told before every conversation.'
            }
            controlSlot={(props) => (
              <Textarea {...props} rows={6} value={draft.prompt} onChangeText={(prompt) => set({ prompt })} />
            )}
          />
          {error === null ? null : <Alert variant="destructive" title="Not saved" description={error} />}
        </div>
      }
      footerActionsSlot={(close) => (
        <>
          <Button variant="outline" content="Cancel" onClick={close} />
          <Button
            variant="positive"
            content={isEdit ? 'Save revision' : 'Add agent'}
            loading={isSaving}
            disabled={isReady === false || (isEdit && isChanged === false)}
            onClick={submit}
          />
        </>
      )}
    />
  );
}

/**
 * One agent: its name, the model it calls and its live revision's warnings, with Edit and Delete.
 *
 * @param props - The agent, and what to do to edit it.
 * @returns The row.
 */
function AgentRow({ agent, onEdit }: { agent: Agent; onEdit: (agent: Agent) => void }) {
  const remove = useMutation(DELETE_AGENT);
  const document = agent.liveRevision?.document;
  const warnings = agent.liveRevision?.warnings ?? [];
  const displayName = document?.name === agent.name ? null : document?.name;
  return (
    <ListItem
      title={agent.name}
      description={[displayName, document?.model?.model, ...warnings].filter(Boolean).join(' · ')}
      meta={
        <span className="flex gap-1">
          {warnings.length === 0 ? null : <Badge variant="warning-soft">Warnings</Badge>}
          {agent.liveRevision === null ? null : <Badge variant="outline">{`r${agent.liveRevision.number}`}</Badge>}
        </span>
      }
      actionSlot={
        <span className="flex gap-1">
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={`Edit ${agent.name}`}
            iconSlot={<Pencil />}
            onClick={() => onEdit(agent)}
          />
          <ConfirmButton
            variant="destructive-outline"
            size="icon-sm"
            aria-label={`Delete ${agent.name}`}
            iconSlot={<Trash2 />}
            title={`Delete ${agent.name}?`}
            description="Apps asking for it are refused, and it leaves every workspace that may run it."
            loading={remove.isPending}
            onConfirm={() => remove.mutate({ id: agent.id })}
          />
        </span>
      }
    />
  );
}

/**
 * The agents a workspace may run, each a model on /v1 by its name, with forms to add, edit and delete them.
 *
 * @returns The module.
 */
export default function AgentSetup() {
  const [editing, setEditing] = useState<Agent | 'new' | null>(null);
  const query = useQuery<Setup>(SETUP);
  const agents = query.data?.agents ?? [];
  // Until agent-router answers, LoadState says why, and the list doesn't claim to be empty.
  const isLoaded = query.data !== undefined;
  return (
    <CardLayout
      title="Agents"
      description="Each is a model on /v1 by its name. A workspace picks the ones it may run."
      actionSlot={
        <Button
          variant="info-outline"
          size="sm"
          iconSlot={<Plus />}
          content="New agent"
          onClick={() => setEditing('new')}
        />
      }
      contentSlot={
        <div className="flex flex-col gap-3">
          {editing === null ? null : (
            <AgentForm
              agent={editing === 'new' ? null : editing}
              models={query.data?.offeredModels ?? []}
              sharedProvider={query.data?.providers.find((provider) => provider.name === SHARED_PROVIDER.name)}
              onDone={() => setEditing(null)}
            />
          )}
          <LoadState query={query} what="the agents" count={1} compact />
          {isLoaded && agents.length === 0 ? (
            <EmptyState compact title="No agents yet." />
          ) : (
            <List
              label="Agents"
              contentSlot={agents.map((agent) => <AgentRow key={agent.id} agent={agent} onEdit={setEditing} />)}
            />
          )}
        </div>
      }
    />
  );
}
