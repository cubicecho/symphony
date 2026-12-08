import { useState } from 'react';
import { gql, RouteLink, Routes, useMutation, useQuery, useRoute } from 'symphony';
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
import { ArrowLeft, Pencil, Plus, Trash2 } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { SwitchField } from '@/components/ui/switch-field';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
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

// An agent-router provider: the shared llm-router endpoint, or the workspace's own. setProvider adds or changes it by name.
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

/** Each service: the router that holds it (named only in errors), and the feature it is to the reader. */
const APPS: { app: App; router: string; feature: string }[] = [
  { app: 'AGENTS', router: 'agent-router', feature: 'Agents' },
  { app: 'LLM', router: 'llm-router', feature: 'Models' },
  { app: 'MCP', router: 'mcp-router', feature: 'Tools' },
];

/**
 * mcp-router and llm-router at their addresses inside the ai-router stack, where agent-router reaches them, not
 * through Symphony. A module cannot learn an upstream's address, so another setup changes these.
 */
const MCP_ROUTER_URL = 'http://mcp-router:3000';
const LLM_ROUTER_URL = 'http://llm-router:3000';

/** Where an OpenAI client reaches agent-router when it says no public address: inside the stack, and outside it. */
const AGENT_ROUTER_STACK_URL = 'http://agent-router:3100/v1';
const AGENT_ROUTER_HOST_URL = 'http://<host>:3100/v1';

/** The rule agent-router checks a provider's name against. */
const PROVIDER_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;

/** agent-router's provider for the models every workspace shares, which agents use by default. */
const SHARED_LLM_PROVIDER: AgentProvider = { name: 'llm-router', baseUrl: `${LLM_ROUTER_URL}/v1` };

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

/** The workspace page's sub-tabs, each its own route. */
const WorkspaceTab = { General: 'general', Models: 'models', Tools: 'tools', Agents: 'agents' } as const;
type WorkspaceTab = (typeof WorkspaceTab)[keyof typeof WorkspaceTab];

type Status = 'PRESENT' | 'DRIFTED' | 'MISSING' | 'ERROR';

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

/** What a workspace is called, everywhere. */
interface SharedDraft {
  name: string;
  slug: string;
  description: string;
}

/** The General tab: the shared fields and each service's own. */
interface GeneralDraft extends SharedDraft {
  maxConcurrentRuns: string;
  llmEnabled: boolean;
  mcpEnabled: boolean;
}

/** What a create leaves for the workspace page to say: the steps that failed. */
interface CreateNotice {
  id: string;
  problems: string[];
}

/** Something a workspace can be given in a router: a pool, a provider or a server. */
interface Choice {
  id: string;
  name: string;
  displayName: string | null;
  enabled: boolean;
}

interface McpChoices {
  routerStatus: { mcpOpen: boolean };
  servers: Choice[];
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

/** What the Models tab holds: the pools the workspace serves, and the providers it serves models from. */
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

/** What `linkAgentRouter` needs to know about the workspace it links. */
interface LinkTarget {
  workspaceId: string;
  slug: string;
  /** Whether llm-router holds it, so its own models provider has something to serve. */
  isInLlm: boolean;
  /** Whether mcp-router holds it, so its tools endpoint exists. */
  isInMcp: boolean;
  /** The MCP link agent-router holds now, or null for none. */
  currentLink: WorkspaceMcp | null;
  /** The mcp-router API key typed; empty for none. */
  typedKey: string;
}

/** Whether a workspace is ready, and what to fix when it is not. */
interface Health {
  isReady: boolean;
  issues: string[];
}

/**
 * Finds a service's names.
 *
 * @param app - The service, as the concept names it in any case (`llm`, `LLM`).
 * @returns Its router and feature, or the app itself for both when it is not one of the three.
 */
function appOf(app: string): { router: string; feature: string } {
  return APPS.find((one) => one.app === app.toUpperCase()) ?? { router: app, feature: app };
}

/**
 * Writes a thrown value as a line for an error alert.
 *
 * @param thrown - What was thrown.
 * @returns Its message.
 */
function messageOf(thrown: unknown): string {
  return thrown instanceof Error ? thrown.message : String(thrown);
}

/**
 * Lists what went wrong in a concept write, one line per service that refused it.
 *
 * @param result - The write's per-service results.
 * @returns The failures, empty when every service took it.
 */
function failures(result: WriteResult): string[] {
  return result.results
    .filter((one) => one.ok === false)
    .map((one) => `Couldn't save in ${appOf(one.app).router}: ${one.error ?? 'failed'}`);
}

/**
 * Runs one save in one router, catching its failure as a line for the error alert.
 *
 * @param app - The router's service.
 * @param run - The save.
 * @param step - What the save is, when the router has several.
 * @returns Why it failed, or null when it saved.
 */
async function attempt(app: App, run: () => Promise<unknown>, step?: string): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (thrown) {
    const what = step === undefined ? '' : ` (${step})`;
    return `Couldn't save in ${appOf(app).router}${what}: ${messageOf(thrown)}`;
  }
}

/**
 * Reads a service's own fields from the workspace's presence there.
 *
 * @param workspace - The workspace.
 * @param app - The service.
 * @returns Its data, empty when the service holds none.
 */
function dataOf(workspace: Workspace, app: App): Record<string, unknown> {
  return workspace.presence.find((one) => one.app === app)?.data ?? {};
}

/**
 * Fills the General tab from a workspace as the concept reads it, owned fields from their owner's presence.
 *
 * @param workspace - The workspace.
 * @returns The draft.
 */
function generalDraftOf(workspace: Workspace): GeneralDraft {
  const runs = dataOf(workspace, 'AGENTS').maxConcurrentRuns;
  return {
    name: workspace.name ?? '',
    slug: workspace.slug ?? '',
    description: workspace.description ?? '',
    maxConcurrentRuns: typeof runs === 'number' ? String(runs) : '',
    llmEnabled: dataOf(workspace, 'LLM').llmEnabled !== false,
    mcpEnabled: dataOf(workspace, 'MCP').mcpEnabled !== false,
  };
}

/**
 * Tells whether a workspace is in a service, so its selection there can be read and saved.
 *
 * @param workspace - The workspace.
 * @param app - The service.
 * @returns Whether the service holds it.
 */
function isIn(workspace: Workspace, app: App): boolean {
  const status = workspace.presence.find((one) => one.app === app)?.status;
  return status === 'PRESENT' || status === 'DRIFTED';
}

/**
 * Tells whether any write reached a service.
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
 * The workspace's mcp-router endpoint, as agent-router reaches it.
 *
 * @param slug - The workspace's slug.
 * @returns Such as `http://mcp-router:3000/mcp/w/agents`.
 */
function mcpUrlOf(slug: string): string {
  return `${MCP_ROUTER_URL}/mcp/w/${slug}`;
}

/**
 * agent-router's provider for the workspace's own llm-router endpoint, which serves only the workspace's members,
 * allowed models and pools.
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
 * credentials are chosen: a key typed, else the one agent-router stores, else none when /mcp is open.
 *
 * @param link - The link agent-router holds, or null for none.
 * @param url - The endpoint it should point at.
 * @param typedKey - The mcp-router API key typed; empty for none.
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
 * Says what a service's presence needs, when it needs anything.
 *
 * @param presence - The workspace in one service.
 * @returns The checklist line, or null when the service holds it as it should.
 */
function presenceIssueOf(presence: Presence): string | null {
  const { router, feature } = appOf(presence.app);
  if (presence.status === 'MISSING') {
    return `Not in ${feature} yet: added when General is saved.`;
  }
  if (presence.status === 'DRIFTED') {
    return `${feature} holds other details: saving General writes them again.`;
  }
  if (presence.status === 'ERROR') {
    return `Failed in ${router}: ${presence.error ?? 'unknown error'}`;
  }
  return null;
}

/**
 * The path of one of a workspace's sub-tabs.
 *
 * @param id - The workspace's id.
 * @param tab - The sub-tab.
 * @returns Such as `/w/<id>/tools`.
 */
function tabPathOf(id: string, tab: WorkspaceTab): string {
  return `/w/${encodeURIComponent(id)}/${tab}`;
}

/**
 * Whether a workspace is ready: in all three services, with agent-router's tools link set to its endpoint. It reads
 * agent-router's selection for the workspace, which the Agents & keys tab reads too.
 *
 * @param workspace - The workspace.
 * @returns The health, or null while it is still being checked.
 */
function useHealth(workspace: Workspace): Health | null {
  const isInAgents = isIn(workspace, 'AGENTS');
  const isLinkable = isInAgents && isIn(workspace, 'MCP');
  const agentSelection = useQuery<AgentSelection>(AGENT_SELECTION, {
    variables: { id: workspace.id },
    enabled: isInAgents,
  });
  const mcpChoices = useQuery<McpChoices>(MCP_CHOICES);
  const presenceIssues = workspace.presence.map(presenceIssueOf).filter((issue) => issue !== null);
  const linkIssue = () => {
    if (agentSelection.error !== null) {
      return `Couldn't read agent-router: ${agentSelection.error.message}`;
    }
    const link = agentSelection.data?.workspace?.mcp ?? null;
    if (link?.url === mcpUrlOf(workspace.slug ?? '')) {
      return null;
    }
    const canReach = link?.keySet === true || mcpChoices.data?.routerStatus.mcpOpen === true;
    return canReach
      ? "Tools aren't linked: save Tools to link them."
      : "Tools aren't linked: paste the mcp-router API key in Tools.";
  };
  const isChecking = isLinkable && agentSelection.data === undefined && agentSelection.error === null;
  if (isChecking) {
    return null;
  }
  const link = isLinkable ? linkIssue() : null;
  const issues = link === null ? presenceIssues : [...presenceIssues, link];
  return { isReady: issues.length === 0, issues };
}

/**
 * Links a workspace in agent-router: the shared models provider every agent may use, the workspace's own models
 * provider, and its tools endpoint. Each is set only when agent-router lacks it, and each failure is its own line.
 *
 * @returns The link step, whether it is running, and whether mcp-router's /mcp takes clients without a key.
 */
function useAgentRouterLinks() {
  const agentChoices = useQuery<AgentChoices>(AGENT_CHOICES);
  const mcpChoices = useQuery<McpChoices>(MCP_CHOICES);
  const setProvider = useMutation(SET_PROVIDER);
  const linkMcp = useMutation(LINK_MCP);
  const providers = agentChoices.data?.providers ?? [];
  const isMcpOpen = mcpChoices.data?.routerStatus.mcpOpen === true;

  const ensureProvider = (provider: AgentProvider) => {
    const isStored = providers.some((one) => one.name === provider.name && one.baseUrl === provider.baseUrl);
    return isStored ? null : attempt('AGENTS', () => setProvider.mutate(provider), `provider ${provider.name}`);
  };

  const link = async ({ workspaceId, slug, isInLlm, isInMcp, currentLink, typedKey }: LinkTarget) => {
    const sharedProblem = await ensureProvider(SHARED_LLM_PROVIDER);
    const own = llmProviderOf(slug);
    const ownProblem = own !== null && isInLlm ? await ensureProvider(own) : null;
    const url = mcpUrlOf(slug);
    const { action, key } = mcpLinkStep(currentLink, url, typedKey, isMcpOpen);
    const linkProblem =
      action === McpLinkAction.Link && isInMcp
        ? await attempt('AGENTS', () => linkMcp.mutate({ workspaceId, url, key }), 'tools link')
        : null;
    return [sharedProblem, ownProblem, linkProblem].filter((problem) => problem !== null);
  };

  return { link, isLinking: setProvider.isPending || linkMcp.isPending, isMcpOpen };
}

/**
 * The status badge: Ready, or Needs attention, with nothing while it is being checked.
 *
 * @param props - The workspace's health.
 * @returns The badge.
 */
function HealthBadge({ health }: { health: Health | null }) {
  if (health === null) {
    return null;
  }
  return health.isReady ? (
    <Badge variant="positive-soft">Ready</Badge>
  ) : (
    <Badge variant="warning-soft">Needs attention</Badge>
  );
}

/**
 * A tab's error alert: what failed, one line each.
 *
 * @param props - The lines, and the alert's title.
 * @returns The alert, or nothing when there are none.
 */
function ProblemsAlert({ problems, title }: { problems: string[]; title: string }) {
  if (problems.length === 0) {
    return null;
  }
  return (
    <Alert
      variant="destructive"
      title={title}
      description={problems.map((line) => (
        <span key={line} className="block">
          {line}
        </span>
      ))}
    />
  );
}

/**
 * A tab's Save, at the end of the tab.
 *
 * @param props - Whether it is saving, whether it is refused and why, and what it does.
 * @returns The button.
 */
function SaveBar({
  isSaving,
  disabled = false,
  hint,
  onClick,
}: {
  isSaving: boolean;
  disabled?: boolean;
  hint?: string;
  onClick: () => void;
}) {
  return (
    <div className="flex justify-end">
      <Button variant="positive" content="Save" loading={isSaving} disabled={disabled} hint={hint} onClick={onClick} />
    </div>
  );
}

/**
 * A multi-select over one router's pools, providers, servers or agents, in a labelled field.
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
 * Says a tab's service does not hold the workspace yet, so the tab has nothing to save there.
 *
 * @param props - The feature the tab is.
 * @returns The alert.
 */
function NotInYet({ feature }: { feature: string }) {
  return <Alert variant="info" description={`Not in ${feature} yet: save General to add it, then come back here.`} />;
}

/**
 * The General tab: the shared fields, the run limit and the on/off switches. A save updates the concept, attaches
 * the workspace to any service it is missing from, and links it in agent-router (again, when the slug changed).
 *
 * @param props - The workspace.
 * @returns The tab.
 */
function GeneralTab({ workspace }: { workspace: Workspace }) {
  const [draft, setDraft] = useState<GeneralDraft>(generalDraftOf(workspace));
  const [problems, setProblems] = useState<string[]>([]);
  const update = useMutation<{ workspaceUpdate: WriteResult }>(UPDATE);
  const attach = useMutation<{ workspaceAttach: WriteResult }>(ATTACH);
  const agentSelection = useQuery<AgentSelection>(AGENT_SELECTION, {
    variables: { id: workspace.id },
    enabled: isIn(workspace, 'AGENTS'),
  });
  const { link, isLinking } = useAgentRouterLinks();
  const set = (patch: Partial<GeneralDraft>) => setDraft({ ...draft, ...patch });
  const savedSlug = workspace.slug ?? '';
  const isSlugChanged = savedSlug !== '' && draft.slug !== savedSlug;
  const isSaving = update.isPending || attach.isPending || isLinking;
  const isIncomplete = draft.name.trim() === '' || draft.slug.trim() === '';

  const save = async () => {
    setProblems([]);
    const runs = draft.maxConcurrentRuns.trim() === '' ? null : Number(draft.maxConcurrentRuns);
    const own = {
      AGENTS: { maxConcurrentRuns: runs },
      LLM: { llmEnabled: draft.llmEnabled },
      MCP: { mcpEnabled: draft.mcpEnabled },
    };
    // An empty description is sent as '', not null: agent-router keeps it NOT NULL, and refuses a null.
    const shared = { name: draft.name, slug: draft.slug, description: draft.description };
    const missing = workspace.presence.filter((one) => one.status === 'MISSING').map((one) => one.app);
    try {
      const updated = (
        await update.mutate({ id: workspace.id, shared, agents: own.AGENTS, llm: own.LLM, mcp: own.MCP })
      ).workspaceUpdate;
      const attached = await Promise.all(
        missing.map(async (app) => (await attach.mutate({ id: workspace.id, app, own: own[app] })).workspaceAttach),
      );
      const written = [updated, ...attached];
      const isHeld = (app: App) => isIn(workspace, app) || isWrittenTo(written, app);
      const linkProblems = isHeld('AGENTS')
        ? await link({
            workspaceId: workspace.id,
            slug: draft.slug,
            isInLlm: isHeld('LLM'),
            isInMcp: isHeld('MCP'),
            currentLink: agentSelection.data?.workspace?.mcp ?? null,
            typedKey: '',
          })
        : [];
      setProblems([...written.flatMap(failures), ...linkProblems]);
    } catch (thrown) {
      setProblems([messageOf(thrown)]);
    }
  };

  return (
    <div className="flex flex-col gap-3">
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
        description="How many agent runs this workspace may have going at once. Empty for no limit."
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
        label="Model calls"
        description="Off refuses this workspace's model calls."
        checked={draft.llmEnabled}
        onCheckedChange={(llmEnabled) => set({ llmEnabled })}
      />
      <SwitchField
        id="mcp-enabled"
        label="Tools"
        description="Off hides this workspace's tools."
        checked={draft.mcpEnabled}
        onCheckedChange={(mcpEnabled) => set({ mcpEnabled })}
      />
      {isSlugChanged ? (
        <Alert
          variant="info"
          description={`Saving moves the workspace's endpoints to the new slug and makes the models provider llm-${draft.slug}. llm-${savedSlug} stays, as agents may still use it: remove it in the Agents tab.`}
        />
      ) : null}
      <ProblemsAlert problems={problems} title="Not everything was saved" />
      <SaveBar
        isSaving={isSaving}
        disabled={isIncomplete}
        hint={isIncomplete ? 'Give it a name and a slug' : undefined}
        onClick={save}
      />
    </div>
  );
}

/**
 * The Models tab: the pools the workspace serves, and the providers whose models it serves.
 *
 * @param props - The workspace.
 * @returns The tab.
 */
function ModelsTab({ workspace }: { workspace: Workspace }) {
  const isHeld = isIn(workspace, 'LLM');
  const choices = useQuery<{ pools: Choice[]; providers: Choice[] }>(LLM_CHOICES);
  const selection = useQuery<LlmSelection>(LLM_SELECTION, { variables: { id: workspace.id }, enabled: isHeld });
  const save = useMutation(LLM_SAVE);
  // Null until the reader changes it, so an untouched pick shows what llm-router holds.
  const [pick, setPick] = useState<LlmPick | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  if (isHeld === false) {
    return <NotInYet feature="Models" />;
  }
  const value = pick ?? llmPickOf(selection.data?.workspace);
  const isLoading = selection.isLoading;

  const saveModels = async () => {
    setProblems([]);
    const problem = await attempt('LLM', () =>
      save.mutate({
        workspaceId: workspace.id,
        poolIds: value.poolIds,
        members: llmMembersOf(selection.data?.workspace?.members ?? [], value.providerIds),
      }),
    );
    if (problem === null) {
      setPick(null);
      return;
    }
    setProblems([problem]);
  };

  return (
    <div className="flex flex-col gap-3">
      <LoadState query={choices} what="the pools and providers" count={1} compact />
      <PickField
        label="Pools"
        description="Each asked for by name. A pool brings its own targets, whatever the providers below."
        choices={choices.data?.pools ?? []}
        value={value.poolIds}
        disabled={isLoading}
        onValueChange={(poolIds) => setPick({ ...value, poolIds })}
      />
      <PickField
        label="Providers"
        description="Every model of each, as <provider>/<model>."
        choices={choices.data?.providers ?? []}
        value={value.providerIds}
        disabled={isLoading}
        onValueChange={(providerIds) => setPick({ ...value, providerIds })}
      />
      <ProblemsAlert problems={problems} title="Models weren't saved" />
      <SaveBar isSaving={save.isPending} disabled={isLoading} onClick={saveModels} />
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
      description="The stack's MCP_ROUTER_API_KEY. It is stored for this workspace and never shown again."
      controlSlot={(props) => (
        <PasswordInput
          {...props}
          autoComplete="off"
          showLabel="Show the API key"
          hideLabel="Hide the API key"
          value={value}
          onChangeText={onValueChange}
        />
      )}
    />
  );
}

/**
 * The Tools tab: the servers behind the workspace's endpoint, and whether its agents are linked to them. A save
 * saves the servers, then links the endpoint in agent-router, which lists the servers it has just been given.
 *
 * @param props - The workspace.
 * @returns The tab.
 */
function ToolsTab({ workspace }: { workspace: Workspace }) {
  const isHeld = isIn(workspace, 'MCP');
  const isInAgents = isIn(workspace, 'AGENTS');
  const choices = useQuery<McpChoices>(MCP_CHOICES);
  const selection = useQuery<McpSelection>(MCP_SELECTION, { variables: { id: workspace.id }, enabled: isHeld });
  const agentSelection = useQuery<AgentSelection>(AGENT_SELECTION, {
    variables: { id: workspace.id },
    enabled: isInAgents,
  });
  const save = useMutation(MCP_SAVE);
  const { link, isLinking, isMcpOpen } = useAgentRouterLinks();
  const [serverIds, setServerIds] = useState<string[] | null>(null);
  const [mcpKey, setMcpKey] = useState('');
  const [problems, setProblems] = useState<string[]>([]);
  if (isHeld === false) {
    return <NotInYet feature="Tools" />;
  }
  const stored = selection.data?.workspace?.members ?? [];
  const picked = serverIds ?? stored.map((one) => one.serverId);
  const slug = workspace.slug ?? '';
  const currentLink = agentSelection.data?.workspace?.mcp ?? null;
  const { action } = mcpLinkStep(currentLink, mcpUrlOf(slug), mcpKey, isMcpOpen);
  const isKeyNeeded = currentLink?.keySet !== true && isMcpOpen === false;
  const serverNames = (currentLink?.servers ?? []).map((server) => server.name).join(', ');
  const linkHint = [currentLink?.keySet ? 'Key stored' : null, action === McpLinkAction.Link ? 'Linked on save' : null]
    .filter(Boolean)
    .join(' · ');

  const saveTools = async () => {
    setProblems([]);
    // saveWorkspace replaces the whole workspace, so it is sent the shared fields and switch it holds now.
    const serversProblem = await attempt('MCP', () =>
      save.mutate({
        input: {
          id: workspace.id,
          name: workspace.name ?? '',
          slug,
          description: workspace.description ?? '',
          enabled: dataOf(workspace, 'MCP').mcpEnabled !== false,
          members: mcpMembersOf(stored, picked),
        },
      }),
    );
    const linkProblems = isInAgents
      ? await link({
          workspaceId: workspace.id,
          slug,
          isInLlm: isIn(workspace, 'LLM'),
          isInMcp: true,
          currentLink,
          typedKey: mcpKey,
        })
      : [];
    const all = serversProblem === null ? linkProblems : [serversProblem, ...linkProblems];
    setProblems(all);
    if (all.length === 0) {
      setServerIds(null);
      setMcpKey('');
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <LoadState query={choices} what="the servers" count={1} compact />
      <PickField
        label="Servers"
        description="A server kept keeps its settings for this workspace."
        choices={choices.data?.servers ?? []}
        value={picked}
        disabled={selection.isLoading}
        onValueChange={setServerIds}
      />
      {isInAgents ? (
        <PropertyList
          contentSlot={
            <PropertyRow
              label="Agents reach"
              value={currentLink === null ? 'Not linked' : serverNames === '' ? 'No servers listed' : serverNames}
              hint={linkHint === '' ? undefined : linkHint}
            />
          }
        />
      ) : (
        <Alert variant="info" description="Not in Agents yet, so agents can't reach these tools: save General." />
      )}
      {isInAgents && isKeyNeeded ? <McpKeyField value={mcpKey} onValueChange={setMcpKey} /> : null}
      {isInAgents && action === McpLinkAction.WaitForKey ? (
        <Alert
          variant="info"
          title="Tools aren't linked yet"
          description="Agents need the mcp-router API key to reach these servers. Saving without it leaves them unlinked."
        />
      ) : null}
      <ProblemsAlert problems={problems} title="Not everything was saved" />
      <SaveBar isSaving={save.isPending || isLinking} disabled={selection.isLoading} onClick={saveTools} />
    </div>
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
function ConnectClient({ publicUrl, agentNames }: { publicUrl: string | null; agentNames: string[] }) {
  const baseUrl = publicUrl === null ? AGENT_ROUTER_STACK_URL : `${publicUrl}/v1`;
  return (
    <Section
      level={3}
      title="Connect a client"
      description="Any OpenAI-compatible client, with one of the keys below."
      contentSlot={
        <div className="flex flex-col gap-3">
          <PropertyList
            contentSlot={
              <>
                <PropertyRow
                  label="Base URL"
                  value={baseUrl}
                  copyValue={baseUrl}
                  code
                  hint={publicUrl === null ? `Inside the stack. From outside it: ${AGENT_ROUTER_HOST_URL}` : undefined}
                />
                <PropertyRow label="Key header" value="Authorization: Bearer <key>, or x-api-key: <key>" code />
                <PropertyRow
                  label="Model"
                  value={agentNames.length === 0 ? 'An agent’s name' : agentNames.join(', ')}
                  hint="The agent's name. GET /v1/models lists what the key may run."
                  code={agentNames.length > 0}
                />
              </>
            }
          />
          <Alert
            variant="info"
            description="Agents use the shared models (llm-router/<model>) or only this workspace's (llm-<slug>/<model>), chosen per agent in Agents."
          />
        </div>
      }
    />
  );
}

/**
 * A workspace's keys: each listed by name and the start of its secret, a field to make one, whose secret is shown
 * once, and Revoke on each.
 *
 * @param props - The workspace's id and its keys.
 * @returns The section.
 */
function Keys({ workspaceId, keys }: { workspaceId: string; keys: WorkspaceKey[] }) {
  const [name, setName] = useState('');
  const [made, setMade] = useState<{ name: string; secret: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const create = useMutation<{ createWorkspaceKey: { key: { id: string }; secret: string } }>(CREATE_KEY);
  const revoke = useMutation(REVOKE_KEY);
  const isNameEmpty = name.trim() === '';

  const makeKey = async () => {
    setError(null);
    try {
      const { secret } = (await create.mutate({ workspaceId, name: name.trim() })).createWorkspaceKey;
      setMade({ name: name.trim(), secret });
      setName('');
    } catch (thrown) {
      setError(`Couldn't save in agent-router: ${messageOf(thrown)}`);
    }
  };

  return (
    <Section
      level={3}
      title="Keys"
      description="One key runs every agent the workspace may run."
      contentSlot={
        <div className="flex flex-col gap-3">
          {made === null ? null : (
            <Alert
              variant="warning"
              title={`Copy ${made.name} now`}
              description={
                <span className="flex flex-col gap-2">
                  <span>It won't be shown again.</span>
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
            label="Key name"
            description="Name it for the app that will use it."
            error={error ?? undefined}
            controlSlot={(props) => (
              <span className="flex gap-2">
                <Input
                  {...props}
                  placeholder="min-agent"
                  value={name}
                  onChangeText={setName}
                  onSubmitEditing={isNameEmpty ? undefined : makeKey}
                />
                <Button
                  variant="info-outline"
                  iconSlot={<Plus />}
                  content="New key"
                  loading={create.isPending}
                  disabled={isNameEmpty}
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
                      size="icon-xs"
                      aria-label={`Revoke ${key.name}`}
                      iconSlot={<Trash2 />}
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
      }
    />
  );
}

/**
 * The Agents & keys tab: the agents the workspace may run, its keys, and how a client connects. A save links each
 * agent added and unlinks each taken out, after making sure agent-router has the workspace's providers and tools.
 *
 * @param props - The workspace.
 * @returns The tab.
 */
function AgentsTab({ workspace }: { workspace: Workspace }) {
  const isHeld = isIn(workspace, 'AGENTS');
  const choices = useQuery<AgentChoices>(AGENT_CHOICES);
  const selection = useQuery<AgentSelection>(AGENT_SELECTION, {
    variables: { id: workspace.id },
    enabled: isHeld,
  });
  const grantAgent = useMutation(GRANT_AGENT);
  const ungrantAgent = useMutation(UNGRANT_AGENT);
  const { link, isLinking } = useAgentRouterLinks();
  const [agentIds, setAgentIds] = useState<string[] | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  if (isHeld === false) {
    return <NotInYet feature="Agents" />;
  }
  const held = selection.data?.workspace ?? null;
  const links = held?.agents ?? [];
  const picked = agentIds ?? links.map((one) => one.agentId);
  const agents = choices.data?.agents ?? [];
  const agentNames = agents.filter((agent) => picked.includes(agent.id)).map((agent) => agent.name);

  // A link is made for each agent added, and deleted for each taken out.
  const saveAgentLinks = () => {
    const added = picked.filter((agentId) => links.every((one) => one.agentId !== agentId));
    const removed = links.filter((one) => picked.includes(one.agentId) === false);
    return Promise.all([
      ...added.map((agentId) => grantAgent.mutate({ values: { workspaceId: workspace.id, agentId } })),
      ...removed.map((one) => ungrantAgent.mutate({ id: one.id })),
    ]);
  };

  const saveAgents = async () => {
    setProblems([]);
    const linkProblems = await link({
      workspaceId: workspace.id,
      slug: workspace.slug ?? '',
      isInLlm: isIn(workspace, 'LLM'),
      isInMcp: isIn(workspace, 'MCP'),
      currentLink: held?.mcp ?? null,
      typedKey: '',
    });
    const agentProblem = await attempt('AGENTS', saveAgentLinks, 'agents');
    const all = agentProblem === null ? linkProblems : [...linkProblems, agentProblem];
    setProblems(all);
    if (all.length === 0) {
      setAgentIds(null);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <LoadState query={choices} what="the agents" count={1} compact />
        <PickField
          label="Agents"
          description="Each is a model on /v1, by its name. Make agents in the Agents tab."
          choices={agents.map(({ id, name }) => ({ id, name, displayName: null, enabled: true }))}
          value={picked}
          disabled={selection.isLoading}
          onValueChange={setAgentIds}
        />
        <ProblemsAlert problems={problems} title="Not everything was saved" />
        <SaveBar
          isSaving={grantAgent.isPending || ungrantAgent.isPending || isLinking}
          disabled={selection.isLoading}
          onClick={saveAgents}
        />
      </div>
      {held === null ? null : <Keys workspaceId={held.id} keys={held.keys} />}
      <ConnectClient publicUrl={choices.data?.publicUrl ?? null} agentNames={agentNames} />
    </div>
  );
}

/** The sub-tabs, in order, with their labels. */
const TABS: { tab: WorkspaceTab; label: string }[] = [
  { tab: WorkspaceTab.General, label: 'General' },
  { tab: WorkspaceTab.Models, label: 'Models' },
  { tab: WorkspaceTab.Tools, label: 'Tools' },
  { tab: WorkspaceTab.Agents, label: 'Agents & keys' },
];

/**
 * One workspace's page: its status, what needs attention, and a sub-tab per part, each with its own Save.
 *
 * @param props - The open sub-tab, what the create that made the workspace could not do, and how to forget it.
 * @returns The page.
 */
function WorkspacePage({
  tab,
  notice,
  onDismissNotice,
}: {
  tab: WorkspaceTab;
  notice: CreateNotice | null;
  onDismissNotice: () => void;
}) {
  const { params } = useRoute();
  const id = params.id ?? '';
  const query = useQuery<{ workspaceList: Workspace[] }>(WORKSPACES);
  const workspace = query.data?.workspaceList.find((one) => one.id === id);
  const backSlot = (
    <Button variant="outline" size="sm" iconSlot={<ArrowLeft />} content="Workspaces" linkSlot={<RouteLink to="/" />} />
  );
  return (
    <CardLayout
      title={workspace?.name ?? 'Workspace'}
      description={workspace?.slug ?? undefined}
      actionSlot={workspace === undefined ? null : <WorkspaceHealthBadge workspace={workspace} />}
      contentSlot={
        <div className="flex flex-col gap-4">
          <div>{backSlot}</div>
          <LoadState
            query={query}
            what="this workspace"
            record={workspace}
            notFoundLabel="Workspace not found"
            description="It may have been deleted."
            level={2}
          />
          {workspace === undefined ? null : (
            <WorkspaceBody
              workspace={workspace}
              tab={tab}
              notice={notice?.id === workspace.id ? notice : null}
              onDismissNotice={onDismissNotice}
            />
          )}
        </div>
      }
    />
  );
}

/**
 * The status badge of one workspace.
 *
 * @param props - The workspace.
 * @returns The badge.
 */
function WorkspaceHealthBadge({ workspace }: { workspace: Workspace }) {
  return <HealthBadge health={useHealth(workspace)} />;
}

/**
 * The workspace page under its heading: the checklist, what the create could not do, and the sub-tabs.
 *
 * @param props - The workspace, the open sub-tab, the create's notice for it, and how to forget that.
 * @returns The body.
 */
function WorkspaceBody({
  workspace,
  tab,
  notice,
  onDismissNotice,
}: {
  workspace: Workspace;
  tab: WorkspaceTab;
  notice: CreateNotice | null;
  onDismissNotice: () => void;
}) {
  const health = useHealth(workspace);
  const issues = health?.issues ?? [];
  return (
    <>
      {notice === null || notice.problems.length === 0 ? null : (
        <Alert
          variant="destructive"
          title="Created, but not everything was saved"
          description={notice.problems.map((line) => (
            <span key={line} className="block">
              {line}
            </span>
          ))}
          actionSlot={<Button variant="outline" size="xs" content="Dismiss" onClick={onDismissNotice} />}
        />
      )}
      {issues.length === 0 ? null : (
        <Alert
          variant="warning"
          title="Needs attention"
          description={issues.map((line) => (
            <span key={line} className="block">
              {line}
            </span>
          ))}
        />
      )}
      <Tabs value={tab}>
        <TabsList aria-label="Workspace">
          {TABS.map((one) => (
            <TabsTrigger key={one.tab} value={one.tab} linkSlot={<RouteLink to={tabPathOf(workspace.id, one.tab)} />}>
              {one.label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value={tab} className="pt-2">
          {tab === WorkspaceTab.General ? <GeneralTab workspace={workspace} /> : null}
          {tab === WorkspaceTab.Models ? <ModelsTab workspace={workspace} /> : null}
          {tab === WorkspaceTab.Tools ? <ToolsTab workspace={workspace} /> : null}
          {tab === WorkspaceTab.Agents ? <AgentsTab workspace={workspace} /> : null}
        </TabsContent>
      </Tabs>
    </>
  );
}

/**
 * The New workspace dialog: a name, a slug and a description. Create writes the workspace to all three services
 * with defaults (every server that is on, the agent-router links, no agents). When it reached any service the
 * workspace exists, so it hands over to the workspace's page with what failed; when it reached none, it stays open
 * with why.
 *
 * @param props - What to do on close, and once the workspace exists.
 * @returns The dialog.
 */
function NewWorkspaceDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (notice: CreateNotice, isInAgents: boolean) => void;
}) {
  const [draft, setDraft] = useState<SharedDraft>({ name: '', slug: '', description: '' });
  const [problems, setProblems] = useState<string[]>([]);
  const create = useMutation<{ workspaceCreate: WriteResult }>(CREATE);
  const saveMcp = useMutation(MCP_SAVE);
  const mcpChoices = useQuery<McpChoices>(MCP_CHOICES);
  const { link, isLinking } = useAgentRouterLinks();
  const set = (patch: Partial<SharedDraft>) => setDraft({ ...draft, ...patch });
  const isSaving = create.isPending || saveMcp.isPending || isLinking;
  const isIncomplete = draft.name.trim() === '' || draft.slug.trim() === '';
  // A new workspace starts with every server, so Create waits for the servers to be known.
  const isWaiting = mcpChoices.data === undefined;
  const isDirty = draft.name !== '' || draft.slug !== '' || draft.description !== '';

  const createWorkspace = async () => {
    setProblems([]);
    try {
      const result = (
        await create.mutate({
          shared: draft,
          agents: { maxConcurrentRuns: null },
          llm: { llmEnabled: true },
          mcp: { mcpEnabled: true },
        })
      ).workspaceCreate;
      const written = [result];
      const isAnywhere = result.results.some((one) => one.ok);
      if (isAnywhere === false) {
        setProblems(failures(result));
        return;
      }
      const serverIds = (mcpChoices.data?.servers ?? []).filter((server) => server.enabled).map((server) => server.id);
      const serversProblem = isWrittenTo(written, 'MCP')
        ? await attempt('MCP', () =>
            saveMcp.mutate({
              input: { id: result.id, ...draft, enabled: true, members: mcpMembersOf([], serverIds) },
            }),
          )
        : null;
      const isInAgents = isWrittenTo(written, 'AGENTS');
      const linkProblems = isInAgents
        ? await link({
            workspaceId: result.id,
            slug: draft.slug,
            isInLlm: isWrittenTo(written, 'LLM'),
            isInMcp: isWrittenTo(written, 'MCP'),
            currentLink: null,
            typedKey: '',
          })
        : [];
      const all = [...failures(result), serversProblem, ...linkProblems].filter((one) => one !== null);
      onCreated({ id: result.id, problems: all }, isInAgents);
    } catch (thrown) {
      setProblems([messageOf(thrown)]);
    }
  };

  return (
    <DialogLayout
      open
      onOpenChange={(isOpen) => {
        if (isOpen === false) {
          onClose();
        }
      }}
      size="md"
      title="New workspace"
      description="It starts with every tool server and no agents; set the rest on its page."
      hasUnsavedChanges={isDirty && isSaving === false}
      contentSlot={
        <div className="flex flex-col gap-3">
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
          <ProblemsAlert problems={problems} title="The workspace wasn't created" />
        </div>
      }
      footerActionsSlot={(close) => (
        <>
          <Button variant="outline" content="Cancel" onClick={close} />
          <Button
            variant="positive"
            content="Create"
            loading={isSaving}
            disabled={isIncomplete || isWaiting}
            onClick={createWorkspace}
          />
        </>
      )}
    />
  );
}

/**
 * One workspace in the list: its name and slug, its status, and Edit and Delete.
 *
 * @param props - The workspace.
 * @returns The row.
 */
function WorkspaceRow({ workspace }: { workspace: Workspace }) {
  const remove = useMutation<{ workspaceDelete: WriteResult }>(DELETE);
  const health = useHealth(workspace);
  const name = workspace.name ?? workspace.id;
  const path = tabPathOf(workspace.id, WorkspaceTab.General);
  return (
    <ListItem
      title={name}
      description={workspace.slug ?? undefined}
      linkSlot={<RouteLink to={path} />}
      meta={<HealthBadge health={health} />}
      actionSlot={
        <span className="flex gap-1">
          <Button
            variant="outline"
            size="icon-xs"
            aria-label={`Edit ${name}`}
            iconSlot={<Pencil />}
            linkSlot={<RouteLink to={path} />}
          />
          <ConfirmButton
            size="icon-xs"
            aria-label={`Delete ${name}`}
            iconSlot={<Trash2 />}
            title={`Delete ${name}?`}
            description="It is deleted from models, tools and agents, with everything each keeps under it."
            loading={remove.isPending}
            onConfirm={() => remove.mutate({ id: workspace.id })}
          />
        </span>
      }
    />
  );
}

/**
 * The list of workspaces, with New workspace.
 *
 * @param props - What to do once a create made a workspace, before its page opens.
 * @returns The list page.
 */
function WorkspaceList({ onCreated }: { onCreated: (notice: CreateNotice) => void }) {
  const { navigate } = useRoute();
  const [isCreating, setIsCreating] = useState(false);
  const query = useQuery<{ workspaceList: Workspace[] }>(WORKSPACES);
  const workspaces = query.data?.workspaceList ?? [];
  return (
    <CardLayout
      title="Workspaces"
      description="Each workspace's models, tools, agents and keys, in one place."
      actionSlot={
        <Button
          variant="info-outline"
          iconSlot={<Plus />}
          content="New workspace"
          onClick={() => setIsCreating(true)}
        />
      }
      contentSlot={
        <div className="flex flex-col gap-4">
          {isCreating ? (
            <NewWorkspaceDialog
              onClose={() => setIsCreating(false)}
              onCreated={(notice, isInAgents) => {
                onCreated(notice);
                const id = encodeURIComponent(notice.id);
                navigate(isInAgents ? `/w/${id}/agents` : `/w/${id}/general`);
              }}
            />
          ) : null}
          <LoadState
            query={query}
            what="the workspaces"
            count={workspaces.length}
            emptySlot={<EmptyState compact title="No workspaces yet." />}
            compact
          />
          <List
            label="Workspaces"
            contentSlot={workspaces.map((workspace) => <WorkspaceRow key={workspace.id} workspace={workspace} />)}
          />
        </div>
      }
    />
  );
}

/**
 * Every workspace across models, tools and agents: the list at `/`, and each workspace's page at `/w/:id/<tab>`.
 *
 * @returns The module.
 */
export default function Workspaces() {
  // Held here, above the routes, so the page a create opens can say what the create could not do.
  const [notice, setNotice] = useState<CreateNotice | null>(null);
  const page = (tab: WorkspaceTab) => (
    <WorkspacePage tab={tab} notice={notice} onDismissNotice={() => setNotice(null)} />
  );
  return (
    <Routes
      routes={{
        '/': () => <WorkspaceList onCreated={setNotice} />,
        '/w/:id': () => page(WorkspaceTab.General),
        '/w/:id/general': () => page(WorkspaceTab.General),
        '/w/:id/models': () => page(WorkspaceTab.Models),
        '/w/:id/tools': () => page(WorkspaceTab.Tools),
        '/w/:id/agents': () => page(WorkspaceTab.Agents),
      }}
    />
  );
}
