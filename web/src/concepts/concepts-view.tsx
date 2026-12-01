import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { EmptyState } from '@/components/empty-state';
import { List } from '@/components/list';
import { ListItem } from '@/components/list-item';
import { LoadState } from '@/components/load-state';
import { PageLayout } from '@/components/page-layout';
import { Button } from '@/components/ui/button';
import { GitBranch, Layers, Plus, Sparkles, Trash2 } from '@/components/ui/icons';
import { ProblemAlert } from '@/core/problem-alert';
import { GraphPicker } from '@/graphs/graph-picker';
import { NoGraphs } from '@/graphs/no-graphs';
import { useGraphs } from '@/graphs/use-graphs';
import { messageOf } from '@/lib/error-message';
import { formatCount } from '@/lib/format';
import { ComposedStatusCard } from './composed-status-card.tsx';
import { ConceptServableBadge } from './concept-servable-badge.tsx';
import { summarizeDefinition } from './concept-summary.ts';
import { ProposalsSection } from './proposals-section.tsx';
import { RemoveConceptDialog } from './remove-concept-dialog.tsx';
import { type Concept, useConcepts, useRemoveConcept } from './use-concepts.ts';

interface ConceptsViewProps {
  /** The graph to show, by name. Left out, or unknown, the oldest. */
  graphName: string | undefined;
  onGraphChange: (name: string) => void;
}

/** The concepts screen: one graph's state, then its concepts, whether each is served, and its problems. */
export function ConceptsView({ graphName, onGraphChange }: ConceptsViewProps) {
  const graphsQuery = useGraphs();
  const graphs = graphsQuery.data ?? [];
  const graph = graphs.find((one) => one.name === graphName) ?? graphs[0];
  const query = useConcepts(graph?.id);
  const concepts = query.data ?? [];
  const [problem, setProblem] = useState<string | null>(null);
  const search = graph === undefined ? {} : { graph: graph.name };
  const newButton = (
    <Button
      size="sm"
      variant="info"
      iconSlot={<Plus />}
      content="New concept"
      linkSlot={<Link to="/concepts/new" search={search} />}
    />
  );
  if (graph === undefined) {
    return (
      <PageLayout
        title="Concepts"
        loading={graphsQuery.isPending}
        contentSlot={
          <LoadState query={graphsQuery} what="your graphs" count={graphs.length} emptySlot={<NoGraphs />} />
        }
      />
    );
  }

  return (
    <PageLayout
      title="Concepts"
      description="Entities that live in several upstreams, read and written as one through their graph."
      actionSlot={
        <>
          <Button
            size="sm"
            variant="outline"
            iconSlot={<GitBranch />}
            content="Wiring"
            linkSlot={<Link to="/wiring" search={search} />}
          />
          <Button
            size="sm"
            variant="outline"
            iconSlot={<Sparkles />}
            content="Propose concepts"
            linkSlot={<Link to="/concepts/propose" search={search} />}
          />
          {newButton}
        </>
      }
      contentSlot={
        <>
          <GraphPicker graphs={graphs} value={graph.name} onValueChange={onGraphChange} />
          <ComposedStatusCard
            title={graph.name}
            description="Its upstreams and servable concepts, composed into one GraphQL endpoint."
            query={graphsQuery}
            status={graph.status}
          />
          <ProblemAlert problem={problem} onDismiss={() => setProblem(null)} />
          <LoadState
            query={query}
            what="your concepts"
            count={concepts.length}
            emptySlot={
              <EmptyState
                iconSlot={<Layers />}
                title="No concepts yet"
                description="A concept names the fields its members share and own, and the documents that read and write it in each upstream."
                actionSlot={newButton}
              />
            }
          />
          {concepts.length === 0 ? null : (
            <List
              label="Concepts"
              contentSlot={concepts.map((concept) => (
                <ConceptRow key={concept.id} concept={concept} onProblem={setProblem} />
              ))}
            />
          )}
          <ProposalsSection graph={graph.id} />
        </>
      }
    />
  );
}

interface ConceptRowProps {
  concept: Concept;
  /** Told what went wrong when a remove fails. */
  onProblem: (problem: string) => void;
}

/** One concept: its name, its members, whether it is served and how many problems keep it from being. */
function ConceptRow({ concept, onProblem }: ConceptRowProps) {
  const removeConcept = useRemoveConcept();
  const [isConfirmingRemove, setIsConfirmingRemove] = useState(false);
  const { members, shared, owned } = summarizeDefinition(concept.definition);
  const memberNames = members.map((member) => member.upstream).join(', ');
  const fieldCount = formatCount(shared.length + owned.length, 'field');

  /** Removes the concept, and says so when the server refuses. */
  const remove = (): void => {
    removeConcept.mutate(concept.id, {
      onError: (error) => onProblem(`Couldn't remove ${concept.name}. ${messageOf(error) ?? ''}`.trim()),
    });
  };

  return (
    <>
      <ListItem
        title={concept.name}
        description={memberNames === '' ? fieldCount : `${fieldCount} across ${memberNames}`}
        meta={
          <span className="flex items-center gap-2">
            <ConceptServableBadge servable={concept.servable} />
            {concept.problems.length === 0 ? null : (
              <span className="text-foreground/60 text-xs">{formatCount(concept.problems.length, 'problem')}</span>
            )}
          </span>
        }
        linkSlot={<Link to="/concepts/$name" params={{ name: concept.id }} />}
        actionSlot={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Remove ${concept.name}`}
            iconSlot={<Trash2 />}
            loading={removeConcept.isPending}
            onClick={() => setIsConfirmingRemove(true)}
          />
        }
      />
      <RemoveConceptDialog
        name={concept.name}
        open={isConfirmingRemove}
        onOpenChange={setIsConfirmingRemove}
        onConfirm={remove}
      />
    </>
  );
}
