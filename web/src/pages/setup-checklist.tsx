import { Link } from '@tanstack/react-router';
import { type ReactNode, useState } from 'react';
import { CardLayout } from '@/components/card-layout';
import { List } from '@/components/list';
import { ListItem } from '@/components/list-item';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/ui/copy-button';
import { CircleCheck, ListChecks, Plus, RefreshCw, X } from '@/components/ui/icons';
import { useServerStatus } from '@/core/use-server-status';
import { useGraphs } from '@/graphs/use-graphs';
import { messageOf } from '@/lib/error-message';
import type { SlotNode } from '@/lib/utils';
import { mcpUrl } from '@/modules/mcp-note';
import { useModules } from '@/modules/use-modules';
import { SecretKeyAlert } from '@/upstreams/secret-key-alert';
import { type Upstream, useRefreshSchema, useUpstreams } from '@/upstreams/use-upstreams';
import { SetupStep, type SetupStepState, setupProgressOf } from './setup-progress.ts';
import { usePages } from './use-pages.ts';

/** Where the browser remembers that the checklist was hidden. */
const DISMISSED_STORAGE_KEY = 'symphony.setup-checklist.dismissed';

/** Each step's words. */
const STEP_TEXT: Readonly<Record<SetupStep, { title: string; description: string }>> = {
  [SetupStep.AddUpstream]: {
    title: 'Add an upstream',
    description: 'A GraphQL API, or a REST API with an OpenAPI document, for modules to read.',
  },
  [SetupStep.CacheSchemas]: {
    title: 'Fetch each upstream’s schema',
    description: 'Symphony checks modules against the schema it keeps for each upstream.',
  },
  [SetupStep.GroupInGraph]: {
    title: 'Group upstreams in a graph',
    description: 'Upstreams that share entities can be composed into one API, and modules written against it.',
  },
  [SetupStep.WriteModule]: {
    title: 'Write a module',
    description: 'A React component over an upstream’s data, written in the editor.',
  },
  [SetupStep.PlaceModule]: {
    title: 'Place a module on a page',
    description: 'Add a module that compiles to Home, or to a page of its own.',
  },
};

/**
 * Whether the checklist was hidden in this browser before.
 *
 * @returns True once someone hid it.
 */
function wasDismissed(): boolean {
  return window.localStorage.getItem(DISMISSED_STORAGE_KEY) === 'true';
}

interface SetupChecklistProps {
  /** Opens the dialog that places a module on this page. */
  onAddModule: () => void;
  /** Told what went wrong when a schema refresh fails. */
  onProblem: (problem: string) => void;
}

/**
 * Home's first-run checklist: the steps from an empty Symphony to a module on a page, each with where to do it.
 * Drawn until every step that matters is done, or until it is hidden; never while what it reads is loading.
 */
export function SetupChecklist({ onAddModule, onProblem }: SetupChecklistProps) {
  const [isDismissed, setIsDismissed] = useState(wasDismissed);
  const upstreams = useUpstreams();
  const graphs = useGraphs();
  const modules = useModules();
  const pages = usePages();
  const serverStatus = useServerStatus();

  const isLoaded = upstreams.isSuccess && graphs.isSuccess && modules.isSuccess && pages.isSuccess;
  if (isDismissed || isLoaded === false) {
    return null;
  }
  const progress = setupProgressOf({
    upstreams: upstreams.data,
    graphCount: graphs.data.length,
    moduleCount: modules.data.length,
    placedCount: pages.data.flatMap((page) => page.items).length,
    // Unknown, or unreadable: say nothing rather than warn about a key the server may have.
    secretsAvailable: serverStatus.data?.secretsAvailable ?? true,
  });
  if (progress.isComplete) {
    return null;
  }

  /** Hides the checklist in this browser for good. */
  const dismiss = (): void => {
    window.localStorage.setItem(DISMISSED_STORAGE_KEY, 'true');
    setIsDismissed(true);
  };

  /**
   * What a step offers to get it done.
   *
   * @param state - The step.
   * @returns Its buttons; none once it is done.
   */
  const actionOf = (state: SetupStepState): SlotNode => {
    if (state.done) {
      return null;
    }
    switch (state.step) {
      case SetupStep.AddUpstream:
        return <Button size="sm" variant="info" linkSlot={<Link to="/upstreams" />} content="Add upstream" />;
      case SetupStep.CacheSchemas:
        // Before any upstream is added there is nothing to refresh: the step above comes first.
        return progress.missingSchemas.length === 0 ? null : (
          <RefreshSchemasButton upstreams={progress.missingSchemas} onProblem={onProblem} />
        );
      case SetupStep.GroupInGraph:
        return <Button size="sm" variant="outline" linkSlot={<Link to="/graphs" />} content="Open graphs" />;
      case SetupStep.WriteModule:
        return (
          <>
            <CopyButton value={mcpUrl()} label="Copy MCP address" size="sm" variant="outline" />
            <Button size="sm" variant="outline" linkSlot={<Link to="/modules/new" />} content="Write a module" />
          </>
        );
      case SetupStep.PlaceModule:
        return <Button size="sm" variant="outline" iconSlot={<Plus />} content="Add module" onClick={onAddModule} />;
    }
  };

  /**
   * A step's line under its title, with what holds it back.
   *
   * @param state - The step.
   * @returns The description.
   */
  const descriptionOf = (state: SetupStepState): ReactNode => {
    const { description } = STEP_TEXT[state.step];
    const missing = progress.missingSchemas.map((upstream) => upstream.name);
    if (state.step === SetupStep.CacheSchemas && missing.length > 0) {
      return `${description} Not fetched yet: ${missing.join(', ')}.`;
    }
    if (state.step === SetupStep.WriteModule) {
      return (
        <>
          {description} Or point an agent at the MCP server, <span className="break-all font-mono">{mcpUrl()}</span>,
          and it can submit one with <code className="font-mono">submit_module</code>.
        </>
      );
    }
    return description;
  };

  const doneCount = progress.steps.filter((state) => state.done).length;

  return (
    <CardLayout
      level={2}
      iconSlot={<ListChecks />}
      title="Get started"
      description={`${doneCount} of ${progress.steps.length} done. From an empty Symphony to live data on this page.`}
      actionSlot={
        <Button size="icon-sm" variant="ghost" aria-label="Hide the checklist" iconSlot={<X />} onClick={dismiss} />
      }
      contentSlot={
        <div className="grid gap-4">
          <List
            label="Setup steps"
            contentSlot={progress.steps.map((state) => (
              <ListItem
                key={state.step}
                leadingSlot={
                  state.done ? (
                    <CircleCheck className="size-5 text-positive" aria-label="Done" />
                  ) : (
                    <span className="size-5 rounded-full border-2 border-foreground/30" role="img" aria-label="To do" />
                  )
                }
                title={STEP_TEXT[state.step].title}
                titleClassName={state.done ? 'text-foreground/60 line-through' : undefined}
                description={state.done ? undefined : descriptionOf(state)}
                meta={state.optional ? <Badge variant="info-soft">Optional</Badge> : undefined}
                actionSlot={actionOf(state)}
              />
            ))}
          />
          {progress.unsealable.length === 0 ? null : (
            <SecretKeyAlert affected={progress.unsealable.map((upstream) => upstream.name)} />
          )}
        </div>
      }
    />
  );
}

interface RefreshSchemasButtonProps {
  /** The upstreams to introspect again. */
  upstreams: readonly Upstream[];
  onProblem: (problem: string) => void;
}

/** Introspects every upstream that has no schema yet, and says which failed. */
function RefreshSchemasButton({ upstreams, onProblem }: RefreshSchemasButtonProps) {
  const refreshSchema = useRefreshSchema();
  const [isRefreshing, setIsRefreshing] = useState(false);

  /** Refreshes them all at once, and reports the failures together. */
  const refreshAll = async (): Promise<void> => {
    setIsRefreshing(true);
    const outcomes = await Promise.all(
      upstreams.map(async (upstream) => {
        try {
          await refreshSchema.mutateAsync(upstream.id);
          return null;
        } catch (error) {
          return `${upstream.name}: ${messageOf(error) ?? 'failed'}`;
        }
      }),
    );
    setIsRefreshing(false);
    const failures = outcomes.filter((outcome) => outcome !== null);
    if (failures.length > 0) {
      onProblem(`Couldn't fetch every schema. ${failures.join('; ')}`);
    }
  };

  return (
    <Button
      size="sm"
      variant="outline"
      iconSlot={<RefreshCw />}
      content={upstreams.length === 1 ? 'Refresh schema' : 'Refresh schemas'}
      loading={isRefreshing}
      loadingLabel="Refreshing…"
      onClick={() => void refreshAll()}
    />
  );
}
