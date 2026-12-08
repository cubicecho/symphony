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
import { Section } from '@/components/section';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SwitchField } from '@/components/ui/switch-field';
import { Textarea } from '@/components/ui/textarea';

// The Workspace concept lists the ids every service has, joined, and reads each from every service.
const WORKSPACES = gql`
  query Workspaces {
    workspaceList(limit: 100) {
      id
      name
      slug
      description
      presence {
        app
        status
        error
        data
      }
    }
  }
`;

// Left without `in`, a create lands in every service.
const CREATE = gql`
  mutation CreateWorkspace(
    $shared: WorkspaceShared!
    $agents: WorkspaceAgentsOwn
    $llm: WorkspaceLlmOwn
    $mcp: WorkspaceMcpOwn
  ) {
    workspaceCreate(shared: $shared, agents: $agents, llm: $llm, mcp: $mcp) {
      id
      partial
      results {
        app
        ok
        error
      }
    }
  }
`;

const UPDATE = gql`
  mutation UpdateWorkspace(
    $id: UUID!
    $shared: WorkspaceSharedPatch
    $agents: WorkspaceAgentsOwnPatch
    $llm: WorkspaceLlmOwnPatch
    $mcp: WorkspaceMcpOwnPatch
  ) {
    workspaceUpdate(id: $id, shared: $shared, agents: $agents, llm: $llm, mcp: $mcp) {
      id
      partial
      results {
        app
        ok
        error
      }
    }
  }
`;

const ATTACH = gql`
  mutation AttachWorkspace($id: UUID!, $app: WorkspaceApp!, $own: JSON) {
    workspaceAttach(id: $id, app: $app, own: $own) {
      id
      partial
      results {
        app
        ok
        error
      }
    }
  }
`;

const DELETE = gql`
  mutation DeleteWorkspace($id: UUID!) {
    workspaceDelete(id: $id) {
      id
      partial
      results {
        app
        ok
        error
      }
    }
  }
`;

// llm-router's own API, sent to it directly: what a workspace can serve, what it serves, and the two mutations
// that replace its pools and its members by the workspace's id.
const LLM_CHOICES = gql.from('llm')`
  query LlmChoices {
    pools(limit: 200, orderBy: { name: { direction: asc, priority: 1 } }) {
      id
      name
      displayName
      enabled
    }
    providers(limit: 200, orderBy: { name: { direction: asc, priority: 1 } }) {
      id
      name
      displayName
      enabled
    }
  }
`;

const LLM_SELECTION = gql.from('llm')`
  query LlmSelection($id: UUID!) {
    workspace(where: { id: { eq: $id } }) {
      id
      pools {
        id
      }
      members {
        providerId
        enabled
        models
      }
    }
  }
`;

const LLM_SAVE = gql.from('llm')`
  mutation SaveLlmSelection($workspaceId: UUID!, $poolIds: [UUID!]!, $members: [MemberInput!]!) {
    setWorkspacePools(workspaceId: $workspaceId, poolIds: $poolIds) {
      id
    }
    setWorkspaceMembers(workspaceId: $workspaceId, members: $members) {
      id
    }
  }
`;

// mcp-router's own API: its servers, a workspace's members, and saveWorkspace, which replaces the workspace (by id)
// with its whole member list.
const MCP_CHOICES = gql.from('mcp')`
  query McpChoices {
    servers(limit: 200, orderBy: { name: { direction: asc, priority: 1 } }) {
      id
      name
      displayName
      enabled
    }
  }
`;

const MCP_SELECTION = gql.from('mcp')`
  query McpSelection($id: UUID!) {
    workspace(where: { id: { eq: $id } }) {
      id
      members {
        serverId
        enabled
        args
        env
        headers
        url
      }
    }
  }
`;

const MCP_SAVE = gql.from('mcp')`
  mutation SaveMcpSelection($input: SaveWorkspaceInput!) {
    saveWorkspace(input: $input) {
      id
    }
  }
`;

type App = 'AGENTS' | 'LLM' | 'MCP';

const APPS: { app: App; label: string }[] = [
  { app: 'AGENTS', label: 'agent-router' },
  { app: 'LLM', label: 'llm-router' },
  { app: 'MCP', label: 'mcp-router' },
];

const STATUS_VARIANT = {
  PRESENT: 'positive-soft',
  DRIFTED: 'warning-soft',
  MISSING: 'outline',
  ERROR: 'destructive-soft',
} as const;

type Status = keyof typeof STATUS_VARIANT;

interface Presence {
  app: App;
  status: Status;
  error: string | null;
  data: Record<string, unknown> | null;
}

interface Workspace {
  id: string;
  name: string | null;
  slug: string | null;
  description: string | null;
  presence: Presence[];
}

interface WriteResult {
  id: string;
  partial: boolean;
  results: { app: string; ok: boolean; error: string | null }[];
}

interface Draft {
  name: string;
  slug: string;
  description: string;
  maxConcurrentRuns: string;
  llmEnabled: boolean;
  mcpEnabled: boolean;
}

const EMPTY_DRAFT: Draft = {
  name: '',
  slug: '',
  description: '',
  maxConcurrentRuns: '',
  llmEnabled: true,
  mcpEnabled: true,
};

/** Something a workspace can be given in a router: a pool, a provider or a server. */
interface Choice {
  id: string;
  name: string;
  displayName: string | null;
  enabled: boolean;
}

/** A workspace's llm-router member, as llm-router stores it. */
interface LlmMember {
  providerId: string;
  enabled: boolean;
  /** The provider's models it serves; null serves every one. */
  models: (string | null)[] | null;
}

interface LlmSelection {
  workspace: { id: string; pools: { id: string }[]; members: LlmMember[] } | null;
}

/** What the llm-router picker holds: the pools the workspace serves, and the providers it serves models from. */
interface LlmPick {
  poolIds: string[];
  providerIds: string[];
}

/** A workspace's mcp-router member, overrides and all. */
interface McpMember {
  serverId: string;
  enabled: boolean;
  args: unknown;
  env: unknown;
  headers: unknown;
  url: string | null;
}

interface McpSelection {
  workspace: { id: string; members: McpMember[] } | null;
}

/** What the mcp-router picker holds: the servers the workspace exposes. */
interface McpPick {
  serverIds: string[];
}

/**
 * Names a service the way the form shows it.
 *
 * @param app - The service, as the concept names it in any case (`llm`, `LLM`).
 * @returns Its router's name, or the app itself when it is not one of the three.
 */
function labelOf(app: string): string {
  return APPS.find((one) => one.app === app.toUpperCase())?.label ?? app;
}

/**
 * Lists what went wrong in a write, one line per service that failed.
 *
 * @param result - The write's per-service results.
 * @returns The failures, or null when every service took it.
 */
function failures(result: WriteResult): string | null {
  const failed = result.results
    .filter((one) => one.ok === false)
    .map((one) => `${labelOf(one.app)}: ${one.error ?? 'failed'}`);
  return failed.length > 0 ? failed.join('\n') : null;
}

/**
 * Fills the form from a workspace as the concept reads it, owned fields from their owner's presence.
 *
 * @param workspace - The workspace.
 * @returns The draft.
 */
function draftOf(workspace: Workspace): Draft {
  const dataOf = (app: App) => workspace.presence.find((one) => one.app === app)?.data ?? {};
  const runs = dataOf('AGENTS').maxConcurrentRuns;
  return {
    name: workspace.name ?? '',
    slug: workspace.slug ?? '',
    description: workspace.description ?? '',
    maxConcurrentRuns: typeof runs === 'number' ? String(runs) : '',
    llmEnabled: dataOf('LLM').llmEnabled !== false,
    mcpEnabled: dataOf('MCP').mcpEnabled !== false,
  };
}

/**
 * Reads a create's result as the workspace it made, present where the create reached and missing elsewhere.
 *
 * @param result - The create's result.
 * @param draft - What it was made from.
 * @returns The workspace, or null when the create reached no service.
 */
function createdWorkspace(result: WriteResult, draft: Draft): Workspace | null {
  const isAnywhere = result.results.some((one) => one.ok);
  if (isAnywhere === false) {
    return null;
  }
  const presence: Presence[] = APPS.map(({ app }) => ({
    app,
    status: isWrittenTo([result], app) ? 'PRESENT' : 'MISSING',
    error: null,
    data: null,
  }));
  return { id: result.id, name: draft.name, slug: draft.slug, description: draft.description, presence };
}

/**
 * Lists the services a workspace is not in yet, which a save attaches it to.
 *
 * @param workspace - The workspace, or null for a new one (which every service gets).
 * @returns The services it is missing from.
 */
function missingFrom(workspace: Workspace | null): App[] {
  return (workspace?.presence ?? []).filter((one) => one.status === 'MISSING').map((one) => one.app);
}

/**
 * Tells whether a workspace is in a service, so its selection there can be read.
 *
 * @param workspace - The workspace, or null for a new one.
 * @param app - The service.
 * @returns Whether the service holds it.
 */
function isIn(workspace: Workspace | null, app: App): boolean {
  const status = workspace?.presence.find((one) => one.app === app)?.status;
  return status === 'PRESENT' || status === 'DRIFTED';
}

/**
 * Tells whether any write reached a service, so its own selection can be saved there.
 *
 * @param written - The concept's writes.
 * @param app - The service.
 * @returns Whether one of them wrote the workspace to it.
 */
function isWrittenTo(written: WriteResult[], app: App): boolean {
  return written.some((result) => result.results.some((one) => one.ok && one.app.toUpperCase() === app));
}

/**
 * Reads what a workspace serves in llm-router: its pools, and the providers whose members are on.
 *
 * @param selection - The workspace as llm-router holds it; null when it has none yet.
 * @returns The pick.
 */
function llmPickOf(selection: LlmSelection['workspace'] | undefined): LlmPick {
  return {
    poolIds: (selection?.pools ?? []).map((pool) => pool.id),
    providerIds: (selection?.members ?? []).filter((member) => member.enabled).map((member) => member.providerId),
  };
}

/**
 * Builds the members `setWorkspaceMembers` takes. A provider taken out keeps its member, switched off, and with it
 * the models chosen for it, as the ai-router UI does; a new one serves every model.
 *
 * @param stored - The members llm-router holds.
 * @param providerIds - The providers picked.
 * @returns Every member to keep.
 */
function llmMembersOf(stored: LlmMember[], providerIds: string[]) {
  const kept = stored.map(({ providerId, models }) => ({
    providerId,
    enabled: providerIds.includes(providerId),
    ...(models === null ? {} : { models: models.filter((model) => model !== null) }),
  }));
  const added = providerIds
    .filter((providerId) => stored.every((member) => member.providerId !== providerId))
    .map((providerId) => ({ providerId, enabled: true }));
  return [...kept, ...added];
}

/**
 * Builds the members mcp-router's `saveWorkspace` takes. A server kept is sent back as stored, its overrides and its
 * own switch untouched; a new one runs with the server's own settings.
 *
 * @param stored - The members mcp-router holds.
 * @param serverIds - The servers picked.
 * @returns One member per picked server.
 */
function mcpMembersOf(stored: McpMember[], serverIds: string[]) {
  return serverIds.map((serverId) => {
    const member = stored.find((one) => one.serverId === serverId);
    if (member === undefined) {
      return { serverId };
    }
    const { enabled, args, env, headers, url } = member;
    return {
      serverId,
      enabled,
      ...(args === null ? {} : { args }),
      ...(env === null ? {} : { env }),
      ...(headers === null ? {} : { headers }),
      ...(url === null ? {} : { url }),
    };
  });
}

/**
 * Turns a router's pools, providers or servers into a combobox's options, an off one said so.
 *
 * @param choices - What can be picked.
 * @returns The options.
 */
function optionsOf(choices: Choice[]) {
  return choices.map((choice) => ({
    value: choice.id,
    label: `${choice.displayName ?? choice.name}${choice.enabled ? '' : ' (off)'}`,
    keywords: [choice.name],
  }));
}

/**
 * Runs one service's own save, catching its failure as a line for the form.
 *
 * @param app - The service.
 * @param run - The save.
 * @returns Why it failed, or null when it saved.
 */
async function attempt(app: App, run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (thrown) {
    return `${labelOf(app)}: ${thrown instanceof Error ? thrown.message : String(thrown)}`;
  }
}

/**
 * A multi-select over one router's pools, providers or servers, in a labelled field.
 *
 * @param props - The field's label and hint, what can be picked, what is, and what to do on a change.
 * @returns The field.
 */
function PickField({
  label,
  description,
  choices,
  value,
  disabled,
  onValueChange,
}: {
  label: string;
  description: string;
  choices: Choice[];
  value: string[];
  disabled: boolean;
  onValueChange: (value: string[]) => void;
}) {
  return (
    <FormField
      label={label}
      description={description}
      controlSlot={(props) => (
        <Combobox
          {...props}
          multiple
          options={optionsOf(choices)}
          value={value}
          disabled={disabled || choices.length === 0}
          placeholder={choices.length === 0 ? `No ${label.toLowerCase()} yet` : `Choose ${label.toLowerCase()}`}
          searchPlaceholder={`Search ${label.toLowerCase()}`}
          popoverLabel={label}
          onValueChange={onValueChange}
        />
      )}
    />
  );
}

/**
 * What the workspace serves in llm-router: its pools, and the providers whose models it serves.
 *
 * @param props - The pick, whether the workspace's current one is still loading, and what to do on a change.
 * @returns The section.
 */
function LlmPicker({
  value,
  isLoading,
  onValueChange,
}: {
  value: LlmPick;
  isLoading: boolean;
  onValueChange: (value: LlmPick) => void;
}) {
  const choices = useQuery<{ pools: Choice[]; providers: Choice[] }>(LLM_CHOICES);
  const pools = choices.data?.pools ?? [];
  const providers = choices.data?.providers ?? [];
  return (
    <Section
      level={3}
      title="llm-router"
      description="The pools it serves, each asked for by name, and the providers whose models it serves."
      contentSlot={
        <div className="flex flex-col gap-3">
          <LoadState query={choices} what="llm-router's pools and providers" count={1} compact />
          <PickField
            label="Pools"
            description="A pool brings its own targets, whatever the providers below."
            choices={pools}
            value={value.poolIds}
            disabled={isLoading}
            onValueChange={(poolIds) => onValueChange({ ...value, poolIds })}
          />
          <PickField
            label="Providers"
            description="Every model of each, as <provider>/<model>. Choose single models in llm-router."
            choices={providers}
            value={value.providerIds}
            disabled={isLoading}
            onValueChange={(providerIds) => onValueChange({ ...value, providerIds })}
          />
        </div>
      }
    />
  );
}

/**
 * What the workspace exposes in mcp-router: the servers behind its endpoint.
 *
 * @param props - The pick, whether the workspace's current one is still loading, and what to do on a change.
 * @returns The section.
 */
function McpPicker({
  value,
  isLoading,
  onValueChange,
}: {
  value: McpPick;
  isLoading: boolean;
  onValueChange: (value: McpPick) => void;
}) {
  const choices = useQuery<{ servers: Choice[] }>(MCP_CHOICES);
  return (
    <Section
      level={3}
      title="mcp-router"
      description="The MCP servers behind its endpoint, /mcp/w/<slug>."
      contentSlot={
        <div className="flex flex-col gap-3">
          <LoadState query={choices} what="mcp-router's servers" count={1} compact />
          <PickField
            label="Servers"
            description="A server kept keeps what it runs with here; set overrides in mcp-router."
            choices={choices.data?.servers ?? []}
            value={value.serverIds}
            disabled={isLoading}
            onValueChange={(serverIds) => onValueChange({ serverIds })}
          />
        </div>
      }
    />
  );
}

/**
 * The create and edit dialog. A workspace is in every service: a create makes it in all three, and an edit attaches
 * it to any it is missing from. Its pools, providers and servers are saved in llm-router and mcp-router after the
 * concept's write, once that write reached them. A create that fails somewhere but reached a service turns the form
 * into that workspace's edit form, so saving again finishes it rather than making a second one. Closing it with
 * changes asks before throwing them away.
 *
 * @param props - The workspace being edited (null to create one), and what to do when done.
 * @returns The form.
 */
function WorkspaceForm({ workspace: given, onDone }: { workspace: Workspace | null; onDone: () => void }) {
  const [workspace, setWorkspace] = useState<Workspace | null>(given);
  const [initial] = useState<Draft>(given === null ? EMPTY_DRAFT : draftOf(given));
  const [draft, setDraft] = useState<Draft>(initial);
  // Null until the reader changes a pick, so an untouched one shows (and keeps) what the router holds.
  const [llmPick, setLlmPick] = useState<LlmPick | null>(null);
  const [mcpPick, setMcpPick] = useState<McpPick | null>(null);
  const isChanged = JSON.stringify(draft) !== JSON.stringify(initial) || llmPick !== null || mcpPick !== null;
  const [error, setError] = useState<string | null>(null);
  const id = workspace?.id ?? '';
  const llmSelection = useQuery<LlmSelection>(LLM_SELECTION, { variables: { id }, enabled: isIn(workspace, 'LLM') });
  const mcpSelection = useQuery<McpSelection>(MCP_SELECTION, { variables: { id }, enabled: isIn(workspace, 'MCP') });
  const create = useMutation<{ workspaceCreate: WriteResult }>(CREATE);
  const update = useMutation<{ workspaceUpdate: WriteResult }>(UPDATE);
  const attach = useMutation<{ workspaceAttach: WriteResult }>(ATTACH);
  const saveLlm = useMutation(LLM_SAVE);
  const saveMcp = useMutation(MCP_SAVE);
  const isSaving = create.isPending || update.isPending || attach.isPending || saveLlm.isPending || saveMcp.isPending;
  const missing = missingFrom(workspace);
  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  const runs = draft.maxConcurrentRuns.trim() === '' ? null : Number(draft.maxConcurrentRuns);
  const own = {
    agents: { maxConcurrentRuns: runs },
    llm: { llmEnabled: draft.llmEnabled },
    mcp: { mcpEnabled: draft.mcpEnabled },
  };
  // An empty description is sent as '', not null: agent-router keeps it NOT NULL, and refuses a null.
  const shared = { name: draft.name, slug: draft.slug, description: draft.description };

  // Every concept write that reached the services, so one that failed somewhere keeps the form open with why.
  const write = async (): Promise<WriteResult[]> => {
    if (workspace === null) {
      return [(await create.mutate({ shared, ...own })).workspaceCreate];
    }
    const updated = (await update.mutate({ id: workspace.id, shared, ...own })).workspaceUpdate;
    const ownOf = { AGENTS: own.agents, LLM: own.llm, MCP: own.mcp };
    const attached = await Promise.all(
      missing.map(async (app) => (await attach.mutate({ id: workspace.id, app, own: ownOf[app] })).workspaceAttach),
    );
    return [updated, ...attached];
  };

  // Each router's own selection, by the workspace's id, in a router the concept's write reached. mcp-router's
  // saveWorkspace replaces the whole workspace, so it is sent the shared fields and switch the concept just wrote.
  const saveSelections = (written: WriteResult[], workspaceId: string) =>
    Promise.all([
      llmPick !== null && isWrittenTo(written, 'LLM')
        ? attempt('LLM', () =>
            saveLlm.mutate({
              workspaceId,
              poolIds: llmPick.poolIds,
              members: llmMembersOf(llmSelection.data?.workspace?.members ?? [], llmPick.providerIds),
            }),
          )
        : null,
      mcpPick !== null && isWrittenTo(written, 'MCP')
        ? attempt('MCP', () =>
            saveMcp.mutate({
              input: {
                id: workspaceId,
                ...shared,
                enabled: draft.mcpEnabled,
                members: mcpMembersOf(mcpSelection.data?.workspace?.members ?? [], mcpPick.serverIds),
              },
            }),
          )
        : null,
    ]);

  const save = async () => {
    setError(null);
    try {
      const written = await write();
      const [first] = written;
      const made = workspace === null && first !== undefined ? createdWorkspace(first, draft) : null;
      if (made !== null) {
        setWorkspace(made);
      }
      const selectionProblems = first === undefined ? [] : await saveSelections(written, first.id);
      const problems = [...written.map(failures), ...selectionProblems].filter((one) => one !== null);
      if (problems.length > 0) {
        setError(problems.join('\n'));
        return;
      }
      onDone();
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : String(thrown));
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
      title={workspace === null ? 'New workspace' : `Edit ${workspace.name ?? workspace.id}`}
      description="Shared fields go to every service; the rest belong to one service."
      hasUnsavedChanges={isChanged && isSaving === false}
      contentSlot={
        <div className="flex flex-col gap-3">
          {missing.length === 0 ? null : (
            <Alert
              variant="info"
              description={`Not in ${missing.map(labelOf).join(' or ')} yet: it is added there on save.`}
            />
          )}
          <FieldRow
            contentSlot={[
              <FormField
                key="name"
                label="Name"
                required
                controlSlot={(props) => <Input {...props} value={draft.name} onChangeText={(name) => set({ name })} />}
              />,
              <FormField
                key="slug"
                label="Slug"
                required
                controlSlot={(props) => <Input {...props} value={draft.slug} onChangeText={(slug) => set({ slug })} />}
              />,
            ]}
          />
          <FormField
            label="Description"
            controlSlot={(props) => (
              <Textarea {...props} value={draft.description} onChangeText={(description) => set({ description })} />
            )}
          />
          <FormField
            label="Max concurrent runs"
            description="agent-router's own field. Empty for no limit."
            controlSlot={(props) => (
              <Input
                {...props}
                type="number"
                min={1}
                value={draft.maxConcurrentRuns}
                onChangeText={(maxConcurrentRuns) => set({ maxConcurrentRuns })}
              />
            )}
          />
          <SwitchField
            id="llm-enabled"
            label="Enabled in llm-router"
            checked={draft.llmEnabled}
            onCheckedChange={(llmEnabled) => set({ llmEnabled })}
          />
          <SwitchField
            id="mcp-enabled"
            label="Enabled in mcp-router"
            checked={draft.mcpEnabled}
            onCheckedChange={(mcpEnabled) => set({ mcpEnabled })}
          />
          <LlmPicker
            value={llmPick ?? llmPickOf(llmSelection.data?.workspace)}
            isLoading={llmSelection.isLoading}
            onValueChange={setLlmPick}
          />
          <McpPicker
            value={mcpPick ?? { serverIds: (mcpSelection.data?.workspace?.members ?? []).map((one) => one.serverId) }}
            isLoading={mcpSelection.isLoading}
            onValueChange={setMcpPick}
          />
          {error === null ? null : (
            <Alert
              variant="destructive"
              title="Not everything was saved"
              description={error.split('\n').map((line) => (
                <span key={line} className="block">
                  {line}
                </span>
              ))}
            />
          )}
        </div>
      }
      footerActionsSlot={(close) => (
        <>
          <Button variant="outline" content="Cancel" onClick={close} />
          <Button
            variant="positive"
            content={workspace === null ? 'Create' : 'Save'}
            loading={isSaving}
            disabled={draft.name.trim() === '' || draft.slug.trim() === ''}
            onClick={save}
          />
        </>
      )}
    />
  );
}

/**
 * One workspace, as the concept reads it: its shared fields and where it exists.
 *
 * @param props - The workspace, and what to do to edit it.
 * @returns The row.
 */
function WorkspaceRow({ workspace, onEdit }: { workspace: Workspace; onEdit: (workspace: Workspace) => void }) {
  const remove = useMutation<{ workspaceDelete: WriteResult }>(DELETE);
  return (
    <ListItem
      title={workspace.name ?? workspace.id}
      description={[workspace.slug, workspace.description].filter(Boolean).join(' · ')}
      meta={
        <span className="flex gap-1">
          {workspace.presence.map((one) => (
            <Badge key={one.app} variant={STATUS_VARIANT[one.status]} label={one.error ?? one.status}>
              {labelOf(one.app)}
            </Badge>
          ))}
        </span>
      }
      actionSlot={
        <span className="flex gap-1">
          <Button variant="outline" size="xs" content="Edit" onClick={() => onEdit(workspace)} />
          <ConfirmButton
            variant="destructive-outline"
            size="xs"
            content="Delete"
            title={`Delete ${workspace.name ?? 'this workspace'}?`}
            description="It is deleted from every service it is in, with what each service keeps under it."
            loading={remove.isPending}
            onConfirm={() => remove.mutate({ id: workspace.id })}
          />
        </span>
      }
    />
  );
}

/**
 * Every workspace across agent-router, llm-router and mcp-router, with where each exists, and a form to create,
 * edit and delete them.
 *
 * @returns The module.
 */
export default function AiWorkspaces() {
  const [editing, setEditing] = useState<Workspace | 'new' | null>(null);
  const query = useQuery<{ workspaceList: Workspace[] }>(WORKSPACES);
  const workspaces = query.data?.workspaceList ?? [];
  return (
    <CardLayout
      title="AI workspaces"
      description="One workspace across agent-router, llm-router and mcp-router, under one id."
      actionSlot={<Button variant="positive-outline" content="New workspace" onClick={() => setEditing('new')} />}
      contentSlot={
        <div className="flex flex-col gap-4">
          {editing === null ? null : (
            <WorkspaceForm workspace={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />
          )}
          <LoadState
            query={query}
            what="the workspaces"
            count={workspaces.length}
            emptySlot={<EmptyState compact title="No workspaces yet." />}
            compact
          />
          <List
            label="Workspaces"
            contentSlot={workspaces.map((workspace) => (
              <WorkspaceRow key={workspace.id} workspace={workspace} onEdit={setEditing} />
            ))}
          />
        </div>
      }
    />
  );
}
