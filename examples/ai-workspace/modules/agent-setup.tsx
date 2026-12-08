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
import { Plus } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';

// agent-router's providers and agents, and the models agents may name: each provider's and each worker's, as
// `<provider>/<model>`. A provider's key is never served, only whether one is stored. agent-router refuses a query that
// costs over 50000, rows times fields, which this stays well under.
const SETUP = gql`
  query AgentSetup {
    providers(limit: 100, orderBy: { name: { direction: asc, priority: 1 } }) {
      id
      name
      baseUrl
      apiKeySet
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

// Adds the provider named $name, or changes it. $apiKey left out keeps the stored key; an empty string removes it.
const SET_PROVIDER = gql`
  mutation SetProvider($name: String!, $baseUrl: String!, $apiKey: String) {
    setProvider(name: $name, baseUrl: $baseUrl, apiKey: $apiKey) {
      id
    }
  }
`;

const DELETE_PROVIDER = gql`
  mutation DeleteProvider($name: String!) {
    deleteProvider(name: $name)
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

/** The rule agent-router checks a provider's or an agent's name against, so the form can say so first. */
const NAME_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;

const NAME_HINT = 'Lowercase letters, digits, dots, dashes and underscores, starting with a letter or digit.';

const URL_PATTERN = /^https?:\/\/\S+$/;

/**
 * llm-router as agent-router's provider, at its address inside the ai-router stack: agent-router reaches it there,
 * not through Symphony. A module cannot learn an upstream's address, so another setup changes it in the form.
 */
const LLM_ROUTER: Pick<Provider, 'name' | 'baseUrl'> = { name: 'llm-router', baseUrl: 'http://llm-router:3000/v1' };

/** A provider whose address is llm-router's host, whichever path it takes (`/v1`, or one workspace's `/w/<slug>/v1`). */
const LLM_ROUTER_HOST = /^https?:\/\/llm-router[:/]/;

interface Provider {
  id: string;
  name: string;
  baseUrl: string;
  apiKeySet: boolean;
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
  offeredModels: { ref: string; available: boolean }[];
}

interface ProviderDraft {
  name: string;
  baseUrl: string;
  apiKey: string;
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
 * Adds or edits a provider: an OpenAI-compatible model server agent-router's agents call, usually llm-router.
 *
 * @param props - The provider being edited (null to add one), and what to do when done.
 * @returns The form.
 */
function ProviderForm({
  provider,
  preset,
  onDone,
}: {
  provider: Provider | null;
  preset?: Pick<Provider, 'name' | 'baseUrl'> | undefined;
  onDone: () => void;
}) {
  const [initial] = useState<ProviderDraft>({
    name: provider?.name ?? preset?.name ?? '',
    baseUrl: provider?.baseUrl ?? preset?.baseUrl ?? '',
    apiKey: '',
  });
  const [draft, setDraft] = useState<ProviderDraft>(initial);
  const [error, setError] = useState<string | null>(null);
  const save = useMutation(SET_PROVIDER);
  const set = (patch: Partial<ProviderDraft>) => setDraft({ ...draft, ...patch });
  const isEdit = provider !== null;
  const isChanged = JSON.stringify(draft) !== JSON.stringify(initial);
  const urlError =
    draft.baseUrl.trim() === '' || URL_PATTERN.test(draft.baseUrl.trim()) ? undefined : 'An http or https URL.';
  const isReady =
    draft.name.trim() !== '' &&
    draft.baseUrl.trim() !== '' &&
    nameError(draft.name) === undefined &&
    urlError === undefined;

  // The key is sent only when one is typed: left out, agent-router keeps the stored one, and '' removes it.
  const submit = async (apiKey: string | undefined) => {
    setError(null);
    try {
      await save.mutate({ name: draft.name.trim(), baseUrl: draft.baseUrl.trim(), apiKey });
      onDone();
    } catch (thrown) {
      setError(messageOf(thrown));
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
      title={isEdit ? `Edit ${provider.name}` : 'New provider'}
      description="A model server agent-router's agents call: anything that speaks OpenAI's API."
      hasUnsavedChanges={isChanged && save.isPending === false}
      contentSlot={
        <div className="flex flex-col gap-3">
          <FormField
            label="Name"
            required
            description={
              isEdit
                ? 'A provider is kept by its name, so it cannot be renamed.'
                : 'Agents name its models as <name>/<model>.'
            }
            error={nameError(draft.name)}
            controlSlot={(props) => (
              <Input {...props} value={draft.name} disabled={isEdit} onChangeText={(name) => set({ name })} />
            )}
          />
          <FormField
            label="Base URL"
            required
            description="Its OpenAI address, /v1 included. To call llm-router from inside the stack: http://llm-router:3000/v1, or http://llm-router:3000/w/<slug>/v1 for one workspace's models."
            error={urlError}
            controlSlot={(props) => (
              <Input
                {...props}
                placeholder="http://llm-router:3000/v1"
                value={draft.baseUrl}
                onChangeText={(baseUrl) => set({ baseUrl })}
              />
            )}
          />
          <FormField
            label="API key"
            description={
              provider?.apiKeySet
                ? 'A key is stored. Leave this blank to keep it, or type a new one to replace it. It is never shown again.'
                : 'Sent as Authorization: Bearer with every call to it. Storing one needs AGENT_ROUTER_SECRET_KEY on agent-router.'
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
          {error === null ? null : <Alert variant="destructive" title="Not saved" description={error} />}
        </div>
      }
      footerActionsSlot={(close) => (
        <>
          {provider?.apiKeySet ? (
            <ConfirmButton
              variant="destructive-outline"
              content="Clear key"
              title={`Clear ${provider.name}'s key?`}
              description="Its calls go out with no Authorization header. Your other changes here are saved with it."
              confirmLabel="Clear key"
              disabled={isReady === false}
              loading={save.isPending}
              onConfirm={() => submit('')}
            />
          ) : null}
          <Button variant="outline" content="Cancel" onClick={close} />
          <Button
            variant="positive"
            content={isEdit ? 'Save changes' : 'Add provider'}
            loading={save.isPending}
            disabled={isReady === false || (isEdit && isChanged === false)}
            onClick={() => submit(draft.apiKey.trim() === '' ? undefined : draft.apiKey.trim())}
          />
        </>
      )}
    />
  );
}

/**
 * Adds or edits an agent: its name (the model an app asks for), the model it calls, and its system prompt. An edit
 * saves a new revision, which goes live at once.
 *
 * @param props - The agent being edited (null to add one), the models it may name, and what to do when done.
 * @returns The form.
 */
function AgentForm({
  agent,
  models,
  onDone,
}: {
  agent: Agent | null;
  models: Setup['offeredModels'];
  onDone: () => void;
}) {
  const [initial] = useState<AgentDraft>(agentDraftOf(agent));
  const [draft, setDraft] = useState<AgentDraft>(initial);
  const [error, setError] = useState<string | null>(null);
  const create = useMutation(CREATE_AGENT);
  const saveRevision = useMutation(SAVE_AGENT);
  const isSaving = create.isPending || saveRevision.isPending;
  const set = (patch: Partial<AgentDraft>) => setDraft({ ...draft, ...patch });
  const isEdit = agent !== null;
  const isChanged = JSON.stringify(draft) !== JSON.stringify(initial);
  const isReady = draft.name.trim() !== '' && draft.model.trim() !== '' && nameError(draft.name) === undefined;
  const options = models.map((model) => ({
    value: model.ref,
    label: `${model.ref}${model.available ? '' : ' (no worker free now)'}`,
  }));

  const submit = async () => {
    setError(null);
    try {
      const document = documentOf(draft, agent);
      if (agent === null) {
        await create.mutate({ document });
      } else {
        await saveRevision.mutate({ id: agent.id, document, message: 'Saved in Symphony' });
      }
      onDone();
    } catch (thrown) {
      setError(messageOf(thrown));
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
      description="An agent is what an OpenAI client asks for by name on agent-router's /v1."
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
            description="<provider>/<model>: a provider above and one of its models. A model nothing offers saves, but its runs fail."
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
 * One provider: its name, address and whether a key is stored, with Edit and Delete.
 *
 * @param props - The provider, and what to do to edit it.
 * @returns The row.
 */
function ProviderRow({ provider, onEdit }: { provider: Provider; onEdit: (provider: Provider) => void }) {
  const remove = useMutation(DELETE_PROVIDER);
  return (
    <ListItem
      title={provider.name}
      description={provider.baseUrl}
      meta={
        <Badge variant={provider.apiKeySet ? 'positive-soft' : 'outline'}>
          {provider.apiKeySet ? 'Key set' : 'No key'}
        </Badge>
      }
      actionSlot={
        <span className="flex gap-1">
          <Button variant="outline" size="xs" content="Edit" onClick={() => onEdit(provider)} />
          <ConfirmButton
            variant="destructive-outline"
            size="xs"
            content="Delete"
            title={`Delete ${provider.name}?`}
            description="The agents naming it stop running."
            loading={remove.isPending}
            onConfirm={() => remove.mutate({ name: provider.name })}
          />
        </span>
      }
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
  return (
    <ListItem
      title={agent.name}
      description={[document?.name === agent.name ? null : document?.name, document?.model?.model, ...warnings]
        .filter(Boolean)
        .join(' · ')}
      meta={
        <span className="flex gap-1">
          {warnings.length === 0 ? null : <Badge variant="warning-soft">Warnings</Badge>}
          {agent.liveRevision === null ? null : <Badge variant="outline">{`r${agent.liveRevision.number}`}</Badge>}
        </span>
      }
      actionSlot={
        <span className="flex gap-1">
          <Button variant="outline" size="xs" content="Edit" onClick={() => onEdit(agent)} />
          <ConfirmButton
            variant="destructive-outline"
            size="xs"
            content="Delete"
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
 * agent-router's providers and agents: what the workspace form's agent picker chooses from, with forms to add, edit
 * and delete each.
 *
 * @returns The module.
 */
/**
 * One press to make llm-router agent-router's provider, at its address in the stack; the form for any other address.
 *
 * @param props - What to do to open the provider form at llm-router's address.
 * @returns The offer.
 */
function LinkLlmRouter({ onOtherAddress }: { onOtherAddress: () => void }) {
  const link = useMutation(SET_PROVIDER);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setError(null);
    try {
      await link.mutate({ ...LLM_ROUTER });
    } catch (thrown) {
      setError(messageOf(thrown));
    }
  };
  return (
    <Alert
      variant={error === null ? 'info' : 'destructive'}
      title={error === null ? 'Link llm-router' : 'Not linked'}
      description={
        error ??
        `Makes llm-router agent-router's provider, at ${LLM_ROUTER.baseUrl}: its address inside the ai-router stack. Its pools and providers then serve the agents' models.`
      }
      actionSlot={
        <div className="flex gap-2">
          <Button variant="outline" size="sm" content="Other address…" onClick={onOtherAddress} />
          <Button
            variant="info"
            size="sm"
            content="Link llm-router"
            loading={link.isPending}
            loadingLabel="Linking…"
            onClick={submit}
          />
        </div>
      }
    />
  );
}

export default function AgentSetup() {
  const [editingProvider, setEditingProvider] = useState<Provider | 'new' | 'llm-router' | null>(null);
  const [editingAgent, setEditingAgent] = useState<Agent | 'new' | null>(null);
  const query = useQuery<Setup>(SETUP);
  const providers = query.data?.providers ?? [];
  const agents = query.data?.agents ?? [];
  // Until agent-router answers, LoadState says why, and neither list claims to be empty.
  const isLoaded = query.data !== undefined;
  const isLinked = providers.some((provider) => LLM_ROUTER_HOST.test(provider.baseUrl));
  return (
    <CardLayout
      title="Agents"
      description="agent-router's model providers, and the agents a workspace may run on its OpenAI-compatible /v1."
      contentSlot={
        <div className="flex flex-col gap-6">
          {editingProvider === null ? null : (
            <ProviderForm
              provider={typeof editingProvider === 'string' ? null : editingProvider}
              preset={editingProvider === 'llm-router' ? LLM_ROUTER : undefined}
              onDone={() => setEditingProvider(null)}
            />
          )}
          {editingAgent === null ? null : (
            <AgentForm
              agent={editingAgent === 'new' ? null : editingAgent}
              models={query.data?.offeredModels ?? []}
              onDone={() => setEditingAgent(null)}
            />
          )}
          <LoadState query={query} what="agent-router's providers and agents" count={1} compact />
          <Section
            level={2}
            title="Providers"
            description="Where agents' models come from, usually llm-router. Until one is set, no agent can run."
            actionSlot={
              <Button
                variant="positive-outline"
                size="sm"
                iconSlot={<Plus />}
                content="New provider"
                onClick={() => setEditingProvider('new')}
              />
            }
            contentSlot={
              <div className="flex flex-col gap-3">
                {isLoaded && isLinked === false ? (
                  <LinkLlmRouter onOtherAddress={() => setEditingProvider('llm-router')} />
                ) : null}
                {isLoaded && providers.length === 0 ? (
                  <EmptyState compact title="No providers yet." />
                ) : (
                  <List
                    label="Providers"
                    contentSlot={providers.map((provider) => (
                      <ProviderRow key={provider.id} provider={provider} onEdit={setEditingProvider} />
                    ))}
                  />
                )}
              </div>
            }
          />
          <Section
            level={2}
            title="Agents"
            description="Each is a model on /v1, by its name. Give a workspace the ones it may run in its edit form."
            actionSlot={
              <Button
                variant="positive-outline"
                size="sm"
                iconSlot={<Plus />}
                content="New agent"
                onClick={() => setEditingAgent('new')}
              />
            }
            contentSlot={
              isLoaded && agents.length === 0 ? (
                <EmptyState compact title="No agents yet." />
              ) : (
                <List
                  label="Agents"
                  contentSlot={agents.map((agent) => (
                    <AgentRow key={agent.id} agent={agent} onEdit={setEditingAgent} />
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
