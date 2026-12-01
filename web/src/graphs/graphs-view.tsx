import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { EmptyState } from '@/components/empty-state';
import { List } from '@/components/list';
import { ListItem } from '@/components/list-item';
import { LoadState } from '@/components/load-state';
import { PageLayout } from '@/components/page-layout';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Ellipsis, GitBranch, Layers, Pencil, Plus, Trash2 } from '@/components/ui/icons';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ui/menu';
import { ComposedStateBadge, ComposedStatusCard } from '@/concepts/composed-status-card';
import { ProblemAlert } from '@/core/problem-alert';
import { messageOf } from '@/lib/error-message';
import { formatCount } from '@/lib/format';
import { GraphDialog } from './graph-dialog.tsx';
import { type Graph, useDeleteGraph, useGraphs, useUnifiedStatus } from './use-graphs.ts';

/** Which dialog the screen has open, fresh each time by its session. */
type OpenDialog = { graph: Graph | undefined; session: number } | null;

/** The graphs screen: every graph with its upstreams and state, then the unified API composed from them. */
export function GraphsView() {
  const query = useGraphs();
  const unifiedQuery = useUnifiedStatus();
  const graphs = query.data ?? [];
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const [sessions, setSessions] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);

  /**
   * Opens the graph dialog with a fresh form.
   *
   * @param graph - The graph to edit, or undefined to add one.
   */
  const openDialog = (graph: Graph | undefined): void => {
    setSessions(sessions + 1);
    setDialog({ graph, session: sessions + 1 });
  };

  const addButton = (
    <Button size="sm" variant="info" iconSlot={<Plus />} content="Add graph" onClick={() => openDialog(undefined)} />
  );

  return (
    <>
      <PageLayout
        title="Graphs"
        description="Groups of upstreams that share concepts, each composed into one API a module can be written against."
        actionSlot={addButton}
        contentSlot={
          <>
            <ProblemAlert problem={problem} onDismiss={() => setProblem(null)} />
            <LoadState
              query={query}
              what="your graphs"
              count={graphs.length}
              emptySlot={
                <EmptyState
                  iconSlot={<Layers />}
                  title="No graphs yet"
                  description="Until there is one, the unified API is every upstream side by side. Group the ones that share concepts."
                  actionSlot={addButton}
                />
              }
            />
            {graphs.length === 0 ? null : (
              <List
                label="Graphs"
                contentSlot={graphs.map((graph) => (
                  <GraphRow key={graph.id} graph={graph} onEdit={() => openDialog(graph)} onProblem={setProblem} />
                ))}
              />
            )}
            <ComposedStatusCard
              title="Unified API"
              description="Every graph, and the upstreams in none. Where two use one name the older keeps it, and the newer's is prefixed with its graph."
              query={unifiedQuery}
              status={unifiedQuery.data}
            />
          </>
        }
      />
      {dialog === null ? null : (
        <GraphDialog
          key={dialog.session}
          open
          onOpenChange={(isOpen) => {
            if (isOpen === false) {
              setDialog(null);
            }
          }}
          graph={dialog.graph}
        />
      )}
    </>
  );
}

interface GraphRowProps {
  graph: Graph;
  onEdit: () => void;
  /** Told what went wrong when a delete fails. */
  onProblem: (problem: string) => void;
}

/** One graph: its name, upstreams and state; opening it shows its concepts. */
function GraphRow({ graph, onEdit, onProblem }: GraphRowProps) {
  const deleteGraph = useDeleteGraph();
  const [isConfirmingDelete, setIsConfirmingDelete] = useState(false);
  const names = graph.upstreams.map((upstream) => upstream.name).join(', ');

  /** Deletes the graph, and says so when the server refuses. */
  const remove = (): void => {
    deleteGraph.mutate(graph.id, {
      onError: (error) => onProblem(`Couldn't delete ${graph.name}. ${messageOf(error) ?? ''}`.trim()),
    });
  };

  return (
    <>
      <ListItem
        title={graph.name}
        description={names === '' ? 'No upstreams' : `${formatCount(graph.upstreams.length, 'upstream')}: ${names}`}
        meta={<ComposedStateBadge state={graph.status.state} />}
        linkSlot={<Link to="/concepts" search={{ graph: graph.name }} />}
        actionSlot={
          <Menu>
            <MenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`Actions for ${graph.name}`}
                iconSlot={<Ellipsis />}
                loading={deleteGraph.isPending}
              />
            </MenuTrigger>
            <MenuContent align="end">
              <MenuItem iconSlot={<Pencil />} label="Edit" onSelect={onEdit} />
              <MenuItem
                iconSlot={<GitBranch />}
                label="Wiring"
                linkSlot={<Link to="/wiring" search={{ graph: graph.name }} />}
              />
              <MenuSeparator />
              <MenuItem iconSlot={<Trash2 />} label="Delete" destructive onSelect={() => setIsConfirmingDelete(true)} />
            </MenuContent>
          </Menu>
        }
      />
      <ConfirmDialog
        open={isConfirmingDelete}
        onOpenChange={setIsConfirmingDelete}
        title={`Delete ${graph.name}?`}
        description="Its concepts, proposals and wiring are deleted with it. Its upstreams and their data are not touched, and go back to the unified API. This can't be undone."
        confirmLabel="Delete graph"
        requireText={graph.name}
        onConfirm={remove}
      />
    </>
  );
}
