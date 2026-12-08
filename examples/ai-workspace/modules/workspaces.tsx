import { useState } from 'react';
import { gql, useMutation, useQuery } from 'symphony';
import { CardLayout } from '@/components/card-layout';
import { ConfirmButton } from '@/components/confirm-button';
import { DialogLayout } from '@/components/dialog-layout';
import { EmptyState } from '@/components/empty-state';
import { FieldRow } from '@/components/field-row';
import { FormField } from '@/components/form-field';
import { List } from '@/components/list';
import { ListItem } from '@/components/list-item';
import { LoadState } from '@/components/load-state';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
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

const CREATE = gql`
  mutation CreateWorkspace(
    $shared: WorkspaceShared!
    $agents: WorkspaceAgentsOwn
    $llm: WorkspaceLlmOwn
    $mcp: WorkspaceMcpOwn
    $in: [WorkspaceApp!]
  ) {
    workspaceCreate(shared: $shared, agents: $agents, llm: $llm, mcp: $mcp, in: $in) {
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
  apps: App[];
}

const EMPTY_DRAFT: Draft = {
  name: '',
  slug: '',
  description: '',
  maxConcurrentRuns: '',
  llmEnabled: true,
  mcpEnabled: true,
  apps: APPS.map((one) => one.app),
};

/**
 * Lists what went wrong in a write, one line per service that failed.
 *
 * @param result - The write's per-service results.
 * @returns The failures, or null when every service took it.
 */
function failures(result: WriteResult): string | null {
  const failed = result.results.filter((one) => one.ok === false).map((one) => `${one.app}: ${one.error ?? 'failed'}`);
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
    apps: workspace.presence.filter((one) => one.status !== 'MISSING').map((one) => one.app),
  };
}

/**
 * The create and edit dialog. On edit, a service the workspace is not in yet is attached when ticked. Closing it
 * with changes asks before throwing them away.
 *
 * @param props - The workspace being edited (null to create one), what it is in, and what to do when done.
 * @returns The form.
 */
function WorkspaceForm({ workspace, onDone }: { workspace: Workspace | null; onDone: () => void }) {
  const [initial] = useState<Draft>(workspace === null ? EMPTY_DRAFT : draftOf(workspace));
  const [draft, setDraft] = useState<Draft>(initial);
  const isChanged = JSON.stringify(draft) !== JSON.stringify(initial);
  const [error, setError] = useState<string | null>(null);
  const create = useMutation<{ workspaceCreate: WriteResult }>(CREATE);
  const update = useMutation<{ workspaceUpdate: WriteResult }>(UPDATE);
  const attach = useMutation<{ workspaceAttach: WriteResult }>(ATTACH);
  const isSaving = create.isPending || update.isPending || attach.isPending;
  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  const toggle = (app: App, isOn: boolean) =>
    set({ apps: isOn ? [...draft.apps, app] : draft.apps.filter((one) => one !== app) });
  const runs = draft.maxConcurrentRuns.trim() === '' ? null : Number(draft.maxConcurrentRuns);
  const own = {
    agents: { maxConcurrentRuns: runs },
    llm: { llmEnabled: draft.llmEnabled },
    mcp: { mcpEnabled: draft.mcpEnabled },
  };
  // An empty description is sent as '', not null: agent-router keeps it NOT NULL, and refuses a null.
  const shared = { name: draft.name, slug: draft.slug, description: draft.description };

  // Every write that reached the services, so one that failed somewhere keeps the form open with why.
  const write = async (): Promise<WriteResult[]> => {
    if (workspace === null) {
      return [(await create.mutate({ shared, ...own, in: draft.apps })).workspaceCreate];
    }
    const updated = (await update.mutate({ id: workspace.id, shared, ...own })).workspaceUpdate;
    const before = draftOf(workspace).apps;
    const added = draft.apps.filter((app) => before.includes(app) === false);
    const ownOf = { AGENTS: own.agents, LLM: own.llm, MCP: own.mcp };
    const attached = await Promise.all(
      added.map(async (app) => (await attach.mutate({ id: workspace.id, app, own: ownOf[app] })).workspaceAttach),
    );
    return [updated, ...attached];
  };

  const save = async () => {
    setError(null);
    try {
      const problems = (await write()).flatMap((result) => failures(result) ?? []);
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
      description="Shared fields go to every service it is in; the rest belong to one service."
      hasUnsavedChanges={isChanged && isSaving === false}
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
          <FormField
            label="Services"
            asGroup
            description={workspace === null ? 'Where to create it.' : 'Tick a service to add the workspace to it.'}
            controlSlot={
              <div className="flex gap-4">
                {APPS.map(({ app, label }) => {
                  const isIn = workspace !== null && draftOf(workspace).apps.includes(app);
                  return (
                    <label key={app} className="flex items-center gap-2 text-sm" htmlFor={`in-${app}`}>
                      <Checkbox
                        id={`in-${app}`}
                        checked={draft.apps.includes(app)}
                        disabled={isIn}
                        onCheckedChange={(checked) => toggle(app, checked === true)}
                      />
                      {label}
                    </label>
                  );
                })}
              </div>
            }
            error={error === null ? undefined : <span className="whitespace-pre-line">{error}</span>}
          />
        </div>
      }
      footerActionsSlot={(close) => (
        <>
          <Button variant="outline" content="Cancel" onClick={close} />
          <Button
            variant="positive"
            content={workspace === null ? 'Create' : 'Save'}
            loading={isSaving}
            disabled={draft.name.trim() === '' || draft.slug.trim() === '' || draft.apps.length === 0}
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
  const label = (app: App) => APPS.find((one) => one.app === app)?.label ?? app;
  return (
    <ListItem
      title={workspace.name ?? workspace.id}
      description={[workspace.slug, workspace.description].filter(Boolean).join(' · ')}
      meta={
        <span className="flex gap-1">
          {workspace.presence.map((one) => (
            <Badge key={one.app} variant={STATUS_VARIANT[one.status]} label={one.error ?? one.status}>
              {label(one.app)}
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
