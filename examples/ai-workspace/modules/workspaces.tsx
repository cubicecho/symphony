import { type ReactNode, useState } from 'react';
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
import { PropertyList, PropertyRow } from '@/components/property-list';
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

// mcp-router's own API: whether /mcp takes clients without a key, its servers, a workspace's members, and saveWorkspace, which replaces the workspace (by id)
// with its whole member list.
const MCP_CHOICES = gql.from('mcp')`
  query McpChoices {
    routerStatus {
      mcpOpen
    }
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

// agent-router's own API: its agents and providers, which agents a workspace may run (one link each), the workspace's
// keys and MCP link, and where the router says apps reach it. A key's secret is served once, by createWorkspaceKey,
// and never read back.
const AGENT_CHOICES = gql.from('agents')`
  query AgentChoices {
    publicUrl
    providers(limit: 200) {
      name
      baseUrl
    }
    agents(limit: 200, orderBy: { name: { direction: asc, priority: 1 } }) {
      id
      name
    }
  }
`;

const AGENT_SELECTION = gql.from('agents')`
  query AgentSelection($id: UUID!) {
    workspace(where: { id: { eq: $id } }) {
      id
      agents(limit: 200) {
        id
        agentId
      }
      keys(limit: 100, orderBy: { createdAt: { direction: desc, priority: 1 } }) {
        id
        name
        start
        createdAt
        expiresAt
      }
      mcp {
        url
        keySet
        servers {
          id
          name
        }
      }
    }
  }
`;

const GRANT_AGENT = gql.from('agents')`
  mutation GrantAgent($values: CreateWorkspaceAgentInput!) {
    createWorkspaceAgent(values: $values) {
      id
    }
  }
`;

const UNGRANT_AGENT = gql.from('agents')`
  mutation UngrantAgent($id: UUID!) {
    deleteWorkspaceAgent(where: { id: { eq: $id } }) {
      id
    }
  }
`;

// agent-router's provider for the workspace's llm-router endpoint. setProvider adds or changes it by name.
const SET_PROVIDER = gql.from('agents')`
  mutation SetWorkspaceProvider($name: String!, $baseUrl: String!) {
    setProvider(name: $name, baseUrl: $baseUrl) {
      id
    }
  }
`;

// Links the workspace to its mcp-router endpoint. A key left out keeps the one agent-router holds.
const LINK_MCP = gql.from('agents')`
  mutation LinkWorkspaceMcp($workspaceId: UUID!, $url: String!, $key: String) {
    setWorkspaceMcp(workspaceId: $workspaceId, url: $url, key: $key) {
      url
    }
  }
`;

const CREATE_KEY = gql.from('agents')`
  mutation CreateWorkspaceKey($workspaceId: UUID!, $name: String!) {
    createWorkspaceKey(workspaceId: $workspaceId, name: $name) {
      key {
        id
      }
      secret
    }
  }
`;

const REVOKE_KEY = gql.from('agents')`
  mutation RevokeWorkspaceKey($id: UUID!) {
    revokeWorkspaceKey(id: $id)
  }
`;

type App = 'AGENTS' | 'LLM' | 'MCP';

const APPS: { app: App; label: string }[] = [
  { app: 'AGENTS', label: 'agent-router' },
  { app: 'LLM', label: 'llm-router' },
  { app: 'MCP', label: 'mcp-router' },
];

/**
 * mcp-router and llm-router at their addresses inside the ai-router stack, where agent-router reaches them, not
 * through Symphony. A module cannot learn an upstream's address, so another setup changes these.
 */
const MCP_ROUTER_URL = 'http://mcp-router:3000';
const LLM_ROUTER_URL = 'http://llm-router:3000';

/** The rule agent-router checks a provider's name against. */
const PROVIDER_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;

/** What a save does about the workspace's MCP link in agent-router. */
const McpLinkAction = {
  /** Linked to the right endpoint already, and no new key typed. */
  Keep: 'keep',
  /** Links it, sending the key typed, or leaving the key out to keep the stored one (or because /mcp is open). */
  Link: 'link',
  /** Not linked, and agent-router has no key to reach /mcp with: it waits for one. */
  WaitForKey: 'wait-for-key',
} as const;
type McpLinkAction = (typeof McpLinkAction)[keyof typeof McpLinkAction];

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

/** A workspace key as agent-router lists it: never its secret, only the start of it. */
interface WorkspaceKey {
  id: string;
  name: string;
  start: string;
  createdAt: string;
  expiresAt: string | null;
}

/** One of agent-router's providers, an OpenAI-compatible endpoint its agents name as `<provider>/<model>`. */
interface AgentProvider {
  name: string;
  baseUrl: string;
}

interface AgentChoices {
  /** Where apps reach agent-router, from its AGENT_ROUTER_PUBLIC_URL; null when that is unset. */
  publicUrl: string | null;
  providers: AgentProvider[];
  agents: { id: string; name: string }[];
}

/** A workspace's link in agent-router to an MCP endpoint, whose servers its agents reach. The key is never served. */
interface WorkspaceMcp {
  url: string;
  keySet: boolean;
  servers: { id: string; name: string }[];
}

interface AgentSelection {
  workspace: {
    id: string;
    agents: { id: string; agentId: string }[];
    keys: WorkspaceKey[];
    mcp: WorkspaceMcp | null;
  } | null;
}

/** What the agent-router picker holds: the agents the workspace may run. */
interface AgentPick {
  agentIds: string[];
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
 * @param step - Which of the service's saves it is, when it has several.
 * @returns Why it failed, or null when it saved.
 */
async function attempt(app: App, run: () => Promise<unknown>, step?: string): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (thrown) {
    const where = step === undefined ? labelOf(app) : `${labelOf(app)}: ${step}`;
    return `${where}: ${thrown instanceof Error ? thrown.message : String(thrown)}`;
  }
}

/**
 * The workspace's mcp-router endpoint, as agent-router reaches it.
 *
 * @param slug - The workspace's slug.
 * @returns Such as `http://mcp-router:3000/mcp/w/agents`.
 */
function mcpUrlOf(slug: string): string {
  return `${MCP_ROUTER_URL}/mcp/w/${slug}`;
}

/**
 * agent-router's provider for the workspace's llm-router endpoint, which serves the workspace's members, allowed
 * models and pools.
 *
 * @param slug - The workspace's slug.
 * @returns The provider, or null when `llm-<slug>` is not a name agent-router takes.
 */
function llmProviderOf(slug: string): AgentProvider | null {
  const name = `llm-${slug}`;
  const isNameValid = slug !== '' && PROVIDER_NAME_PATTERN.test(name);
  return isNameValid ? { name, baseUrl: `${LLM_ROUTER_URL}/w/${slug}/v1` } : null;
}

/**
 * Decides what a save does about the workspace's MCP link, and with which key. The key is the one place the link's
 * credentials are chosen: a key typed in the form, else the one agent-router stores, else none when /mcp is open.
 *
 * @param link - The link agent-router holds, or null for none.
 * @param url - The endpoint it should point at.
 * @param typedKey - The mcp-router API key typed in the form; empty for none.
 * @param isMcpOpen - Whether mcp-router's /mcp takes clients without a key.
 * @returns The action, and the key to send (undefined keeps the stored one).
 */
function mcpLinkStep(
  link: WorkspaceMcp | null,
  url: string,
  typedKey: string,
  isMcpOpen: boolean,
): { action: McpLinkAction; key?: string } {
  if (typedKey !== '') {
    return { action: McpLinkAction.Link, key: typedKey };
  }
  if (link?.url === url) {
    return { action: McpLinkAction.Keep };
  }
  const canReach = link?.keySet === true || isMcpOpen;
  return { action: canReach ? McpLinkAction.Link : McpLinkAction.WaitForKey };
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
 * @param props - The pick, whether the workspace is new (and so starts with every server), whether its current pick
 * is still loading, and what to do on a change.
 * @returns The section.
 */
function McpPicker({
  value,
  isNew,
  isLoading,
  onValueChange,
}: {
  value: McpPick;
  isNew: boolean;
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
            description={
              isNew
                ? 'Every server, to start: untick any this workspace should not have.'
                : 'A server kept keeps what it runs with here; set overrides in mcp-router.'
            }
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
 * Formats a key's time the way the reader's browser writes dates.
 *
 * @param at - The ISO time agent-router gives.
 * @returns Such as "08/12/2026, 14:05".
 */
function whenOf(at: string): string {
  return new Date(at).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
}

/**
 * Where an OpenAI client calls the workspace's agents: agent-router's `/v1`, a key, and an agent's name as the model.
 *
 * @param props - agent-router's public address (null when it has none set), and the names of the agents picked.
 * @returns The facts.
 */
function AgentEndpoint({ publicUrl, agentNames }: { publicUrl: string | null; agentNames: string[] }) {
  const baseUrl = publicUrl === null ? null : `${publicUrl}/v1`;
  return (
    <PropertyList
      contentSlot={
        <>
          {baseUrl === null ? (
            <PropertyRow
              label="Base URL"
              value="agent-router's address + /v1"
              hint="agent-router has no AGENT_ROUTER_PUBLIC_URL set, so it does not say its address. Inside the stack it is http://agent-router:3100/v1."
            />
          ) : (
            <PropertyRow label="Base URL" value={baseUrl} copyValue={baseUrl} code />
          )}
          <PropertyRow
            label="API key"
            value="A key below, as Authorization: Bearer or x-api-key"
            hint="One key runs every agent the workspace may run."
          />
          <PropertyRow
            label="Model"
            value={agentNames.length === 0 ? 'An agent’s name' : agentNames.join(', ')}
            hint="The agent's name, not a provider's model. GET /v1/models lists what the key may run."
            code={agentNames.length > 0}
          />
        </>
      }
    />
  );
}

/**
 * A workspace's keys in agent-router: each listed by name and the start of its secret, a form to make one, whose
 * secret is shown here once, and Revoke on each.
 *
 * @param props - The workspace's id and its keys.
 * @returns The keys.
 */
function AgentKeys({ workspaceId, keys }: { workspaceId: string; keys: WorkspaceKey[] }) {
  const [name, setName] = useState('');
  const [made, setMade] = useState<{ name: string; secret: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const create = useMutation<{ createWorkspaceKey: { key: { id: string }; secret: string } }>(CREATE_KEY);
  const revoke = useMutation(REVOKE_KEY);

  const makeKey = async () => {
    setError(null);
    try {
      const { secret } = (await create.mutate({ workspaceId, name: name.trim() })).createWorkspaceKey;
      setMade({ name: name.trim(), secret });
      setName('');
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : String(thrown));
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {made === null ? null : (
        <Alert
          variant="warning"
          title={`Copy the key for ${made.name} now`}
          description={
            <span className="flex flex-col gap-2">
              <span>It is shown once: agent-router keeps only its start, and it cannot be shown again.</span>
              <PropertyList
                contentSlot={
                  <PropertyRow label="Key" value={made.secret} copyValue={made.secret} copyLabel="Copy key" code />
                }
              />
            </span>
          }
        />
      )}
      <FormField
        label="New key"
        description="Name it for the app that will use it."
        error={error ?? undefined}
        controlSlot={(props) => (
          <span className="flex gap-2">
            <Input
              {...props}
              placeholder="min-agent"
              value={name}
              onChangeText={setName}
              onSubmitEditing={name.trim() === '' ? undefined : makeKey}
            />
            <Button
              variant="positive-outline"
              content="Make key"
              loading={create.isPending}
              disabled={name.trim() === ''}
              onClick={makeKey}
            />
          </span>
        )}
      />
      {keys.length === 0 ? (
        <EmptyState compact title="No keys yet." />
      ) : (
        <List
          label="Keys"
          contentSlot={keys.map((key) => (
            <ListItem
              key={key.id}
              title={key.name}
              description={[
                `${key.start}…`,
                `made ${whenOf(key.createdAt)}`,
                key.expiresAt === null ? null : `ends ${whenOf(key.expiresAt)}`,
              ]
                .filter(Boolean)
                .join(' · ')}
              actionSlot={
                <ConfirmButton
                  variant="destructive-outline"
                  size="xs"
                  content="Revoke"
                  title={`Revoke ${key.name}?`}
                  description="An app using it is refused from its next request."
                  confirmLabel="Revoke"
                  loading={revoke.isPending}
                  onConfirm={() => revoke.mutate({ id: key.id })}
                />
              }
            />
          ))}
        />
      )}
    </div>
  );
}

/**
 * The mcp-router API key agent-router reaches the workspace's endpoint with. A password box, never filled from
 * anything stored: the key is typed once, the first time the workspace is linked, and agent-router keeps it.
 *
 * @param props - The key typed so far, and what to do on a change.
 * @returns The field.
 */
function McpKeyField({ value, onValueChange }: { value: string; onValueChange: (value: string) => void }) {
  return (
    <FormField
      label="mcp-router API key"
      description="The stack's MCP_ROUTER_API_KEY. agent-router stores it for this workspace and never shows it again."
      controlSlot={(props) => (
        <PasswordInput
          {...props}
          autoComplete="off"
          showLabel="Show mcp-router API key"
          hideLabel="Hide mcp-router API key"
          value={value}
          onChangeText={onValueChange}
        />
      )}
    />
  );
}

/**
 * What a save links the workspace to in agent-router: its mcp-router endpoint, whose servers its agents reach, and
 * its llm-router endpoint as a provider, whose models they call. Each is shown as it is now, and as a save leaves it.
 *
 * @param props - The workspace's slug as typed and as stored, agent-router's link and providers, whether mcp-router's
 * /mcp is open, and the key typed with what to do on a change.
 * @returns The links.
 */
function AgentLinks({
  slug,
  savedSlug,
  link,
  providers,
  isMcpOpen,
  mcpKey,
  onMcpKeyChange,
}: {
  slug: string;
  savedSlug: string;
  link: WorkspaceMcp | null;
  providers: AgentProvider[];
  isMcpOpen: boolean;
  mcpKey: string;
  onMcpKeyChange: (value: string) => void;
}) {
  const url = mcpUrlOf(slug);
  const { action } = mcpLinkStep(link, url, mcpKey, isMcpOpen);
  const isKeyNeeded = link?.keySet !== true && isMcpOpen === false;
  const provider = llmProviderOf(slug);
  const isProviderStored = providers.some((one) => one.name === provider?.name && one.baseUrl === provider?.baseUrl);
  const oldProvider = savedSlug === '' || savedSlug === slug ? null : llmProviderOf(savedSlug);
  const serverNames = link === null ? '' : link.servers.map((server) => server.name).join(', ');
  const linkFacts =
    link === null ? [] : [serverNames === '' ? 'no servers listed' : serverNames, link.keySet ? 'key stored' : null];
  const linkPlan = action === McpLinkAction.Link ? `linked to ${url} on save` : null;
  const linkHint = [...linkFacts, linkPlan].filter(Boolean).join(' · ');
  return (
    <div className="flex flex-col gap-3">
      <PropertyList
        contentSlot={
          <>
            <PropertyRow
              label="Tools"
              value={link?.url ?? 'Not linked'}
              code={link !== null}
              hint={linkHint === '' ? undefined : linkHint}
            />
            {provider === null ? (
              <PropertyRow
                label="Models"
                value="Not linked"
                hint={`llm-${slug} is not a provider name agent-router takes: lowercase letters, digits, dots, dashes and underscores.`}
              />
            ) : (
              <PropertyRow
                label="Models"
                value={`${provider.name}/<model>`}
                code
                hint={`Agents in this workspace can use models as ${provider.name}/<model>: agent-router's provider ${provider.name}, at ${provider.baseUrl}, serving the workspace's members, allowed models and pools${isProviderStored ? '' : ', made on save'}. The Agents module suggests them once it refreshes.`}
              />
            )}
          </>
        }
      />
      {isKeyNeeded ? <McpKeyField value={mcpKey} onValueChange={onMcpKeyChange} /> : null}
      {action === McpLinkAction.WaitForKey ? (
        <Alert
          variant="info"
          title="Tools aren't linked yet"
          description="agent-router needs an mcp-router API key to reach the workspace's servers. Saving without one leaves the tools unlinked."
        />
      ) : null}
      {oldProvider === null ? null : (
        <Alert
          variant="info"
          description={`The slug changed, so saving makes ${provider?.name ?? 'a new provider'}. ${oldProvider.name} stays, as agents may still use it: remove it in the Agents module.`}
        />
      )}
    </div>
  );
}

/**
 * What the workspace may run in agent-router: its agents, the address an OpenAI client calls them at, and its keys.
 * Keys belong to a workspace agent-router already holds, so a new one gets them once it is created.
 *
 * @param props - The pick, agent-router's selection for the workspace (null for a new one), whether it is still
 * loading, what to do on a change, and the workspace's links to mcp-router and llm-router.
 * @returns The section.
 */
function AgentPicker({
  value,
  selection,
  isLoading,
  onValueChange,
  linksSlot,
}: {
  value: AgentPick;
  selection: AgentSelection | null;
  isLoading: boolean;
  onValueChange: (value: AgentPick) => void;
  linksSlot: ReactNode;
}) {
  const choices = useQuery<AgentChoices>(AGENT_CHOICES);
  const agents = choices.data?.agents ?? [];
  const agentNames = agents.filter((agent) => value.agentIds.includes(agent.id)).map((agent) => agent.name);
  const held = selection?.workspace ?? null;
  return (
    <Section
      level={3}
      title="agent-router"
      description="The agents it may run, the tools and models they reach, and where an OpenAI client calls them with one of its keys."
      contentSlot={
        <div className="flex flex-col gap-3">
          <LoadState query={choices} what="agent-router's agents" count={1} compact />
          <PickField
            label="Agents"
            description="Each is a model on /v1, by its name. Make agents in the Agents module."
            choices={agents.map(({ id, name }) => ({ id, name, displayName: null, enabled: true }))}
            value={value.agentIds}
            disabled={isLoading}
            onValueChange={(agentIds) => onValueChange({ agentIds })}
          />
          {linksSlot}
          <AgentEndpoint publicUrl={choices.data?.publicUrl ?? null} agentNames={agentNames} />
          {held === null ? (
            <Alert variant="info" description="Keys are made here once the workspace is in agent-router." />
          ) : (
            <AgentKeys workspaceId={held.id} keys={held.keys} />
          )}
        </div>
      }
    />
  );
}

/**
 * The create and edit dialog. A workspace is in every service: a create makes it in all three, and an edit attaches
 * it to any it is missing from. Its agents, pools, providers and servers are saved in agent-router, llm-router and
 * mcp-router after the concept's write, once that write reached them. A create that fails somewhere but reached a
 * service turns the form into that workspace's edit form, so saving again finishes it rather than making a second one;
 * so does one that reached agent-router, so a key can be made for it at once. Closing it with changes asks before
 * throwing them away.
 *
 * @param props - The workspace being edited (null to create one), and what to do when done.
 * @returns The form.
 */
function WorkspaceForm({ workspace: given, onDone }: { workspace: Workspace | null; onDone: () => void }) {
  const [workspace, setWorkspace] = useState<Workspace | null>(given);
  const [initial, setInitial] = useState<Draft>(given === null ? EMPTY_DRAFT : draftOf(given));
  const [draft, setDraft] = useState<Draft>(initial);
  // Null until the reader changes a pick, so an untouched one shows (and keeps) what the router holds.
  const [agentPick, setAgentPick] = useState<AgentPick | null>(null);
  const [llmPick, setLlmPick] = useState<LlmPick | null>(null);
  const [mcpPick, setMcpPick] = useState<McpPick | null>(null);
  const [mcpKey, setMcpKey] = useState('');
  const isChanged =
    JSON.stringify(draft) !== JSON.stringify(initial) ||
    agentPick !== null ||
    llmPick !== null ||
    mcpPick !== null ||
    mcpKey !== '';
  const [error, setError] = useState<string | null>(null);
  const [isCreated, setIsCreated] = useState(false);
  const id = workspace?.id ?? '';
  const agentSelection = useQuery<AgentSelection>(AGENT_SELECTION, {
    variables: { id },
    enabled: isIn(workspace, 'AGENTS'),
  });
  const llmSelection = useQuery<LlmSelection>(LLM_SELECTION, { variables: { id }, enabled: isIn(workspace, 'LLM') });
  const mcpSelection = useQuery<McpSelection>(MCP_SELECTION, { variables: { id }, enabled: isIn(workspace, 'MCP') });
  // The same documents the pickers read, from the same cache: agent-router's providers, and whether /mcp is open.
  const agentChoices = useQuery<AgentChoices>(AGENT_CHOICES);
  const mcpChoices = useQuery<{ routerStatus: { mcpOpen: boolean }; servers: Choice[] }>(MCP_CHOICES);
  const isMcpOpen = mcpChoices.data?.routerStatus.mcpOpen === true;
  // A new workspace starts with every server that is on, as the global set does, until the reader narrows it; an
  // edit starts with what mcp-router holds.
  const isNew = workspace === null;
  const mcpServerIds =
    mcpPick?.serverIds ??
    (isNew
      ? (mcpChoices.data?.servers ?? []).filter((server) => server.enabled).map((server) => server.id)
      : (mcpSelection.data?.workspace?.members ?? []).map((one) => one.serverId));
  const isMcpPickSaved = mcpPick !== null || isNew;
  const mcpLink = agentSelection.data?.workspace?.mcp ?? null;
  const providers = agentChoices.data?.providers ?? [];
  const create = useMutation<{ workspaceCreate: WriteResult }>(CREATE);
  const update = useMutation<{ workspaceUpdate: WriteResult }>(UPDATE);
  const attach = useMutation<{ workspaceAttach: WriteResult }>(ATTACH);
  const saveLlm = useMutation(LLM_SAVE);
  const saveMcp = useMutation(MCP_SAVE);
  const grantAgent = useMutation(GRANT_AGENT);
  const ungrantAgent = useMutation(UNGRANT_AGENT);
  const setProvider = useMutation(SET_PROVIDER);
  const linkMcp = useMutation(LINK_MCP);
  const isSaving =
    create.isPending ||
    update.isPending ||
    attach.isPending ||
    saveLlm.isPending ||
    saveMcp.isPending ||
    grantAgent.isPending ||
    ungrantAgent.isPending ||
    setProvider.isPending ||
    linkMcp.isPending;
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
  // agent-router's comes last, as its MCP link lists the servers mcp-router has just been given.
  const saveSelections = async (written: WriteResult[], workspaceId: string) => {
    const routerProblems = await saveRouterPicks(written, workspaceId);
    const agentProblems = isWrittenTo(written, 'AGENTS') ? await saveAgentRouter(written, workspaceId) : [];
    return [...routerProblems, ...agentProblems];
  };

  const saveRouterPicks = (written: WriteResult[], workspaceId: string) =>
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
      isMcpPickSaved && isWrittenTo(written, 'MCP')
        ? attempt('MCP', () =>
            saveMcp.mutate({
              input: {
                id: workspaceId,
                ...shared,
                enabled: draft.mcpEnabled,
                members: mcpMembersOf(mcpSelection.data?.workspace?.members ?? [], mcpServerIds),
              },
            }),
          )
        : null,
    ]);

  // In agent-router, one step after another, each failure its own line: the provider for the workspace's llm-router
  // endpoint, the link to its mcp-router endpoint, then the agents it may run. Each endpoint is linked once the
  // workspace is in its router.
  const saveAgentRouter = async (written: WriteResult[], workspaceId: string) => {
    const provider = llmProviderOf(draft.slug);
    const isProviderStored = providers.some((one) => one.name === provider?.name && one.baseUrl === provider?.baseUrl);
    const providerProblem =
      provider !== null && isProviderStored === false && isWrittenTo(written, 'LLM')
        ? await attempt('AGENTS', () => setProvider.mutate(provider), 'LLM provider')
        : null;
    const url = mcpUrlOf(draft.slug);
    const { action, key } = mcpLinkStep(mcpLink, url, mcpKey, isMcpOpen);
    const linkProblem =
      action === McpLinkAction.Link && isWrittenTo(written, 'MCP')
        ? await attempt('AGENTS', () => linkMcp.mutate({ workspaceId, url, key }), 'MCP link')
        : null;
    const agentProblem =
      agentPick === null ? null : await attempt('AGENTS', () => saveAgentLinks(workspaceId, agentPick.agentIds));
    return [providerProblem, linkProblem, agentProblem];
  };

  // agent-router links a workspace to each agent it may run: a link is made for each agent added, and deleted for each
  // taken out.
  const saveAgentLinks = (workspaceId: string, agentIds: string[]) => {
    const links = agentSelection.data?.workspace?.agents ?? [];
    const added = agentIds.filter((agentId) => links.every((link) => link.agentId !== agentId));
    const removed = links.filter((link) => agentIds.includes(link.agentId) === false);
    return Promise.all([
      ...added.map((agentId) => grantAgent.mutate({ values: { workspaceId, agentId } })),
      ...removed.map((link) => ungrantAgent.mutate({ id: link.id })),
    ]);
  };

  const save = async () => {
    setError(null);
    setIsCreated(false);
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
      // A new workspace in agent-router stays open as its edit form, which is where its keys are made.
      if (made !== null && isIn(made, 'AGENTS')) {
        setInitial(draft);
        setAgentPick(null);
        setLlmPick(null);
        setMcpPick(null);
        setMcpKey('');
        setIsCreated(true);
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
          {isCreated ? (
            <Alert
              variant="info"
              title="Created"
              description="Make a key for an app under agent-router below, or close."
            />
          ) : null}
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
          <AgentPicker
            value={
              agentPick ?? { agentIds: (agentSelection.data?.workspace?.agents ?? []).map((link) => link.agentId) }
            }
            selection={isIn(workspace, 'AGENTS') ? (agentSelection.data ?? null) : null}
            isLoading={agentSelection.isLoading}
            onValueChange={setAgentPick}
            linksSlot={
              <AgentLinks
                slug={draft.slug}
                savedSlug={workspace?.slug ?? ''}
                link={mcpLink}
                providers={providers}
                isMcpOpen={isMcpOpen}
                mcpKey={mcpKey}
                onMcpKeyChange={setMcpKey}
              />
            }
          />
          <LlmPicker
            value={llmPick ?? llmPickOf(llmSelection.data?.workspace)}
            isLoading={llmSelection.isLoading}
            onValueChange={setLlmPick}
          />
          <McpPicker
            value={{ serverIds: mcpServerIds }}
            isNew={isNew}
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
            // A new workspace starts with every server, so Create waits for mcp-router to say which there are.
            disabled={draft.name.trim() === '' || draft.slug.trim() === '' || (isNew && mcpChoices.data === undefined)}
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
