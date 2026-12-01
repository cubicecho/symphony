import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { ConceptsView } from '@/concepts/concepts-view';
import { graphSearchOf } from '@/graphs/graph-search';

export const Route = createFileRoute('/concepts/')({ component: ConceptsRoute, validateSearch: graphSearchOf });

/** The screen, for the graph its address names. */
function ConceptsRoute() {
  const { graph } = Route.useSearch();
  const navigate = useNavigate();
  return (
    <ConceptsView
      graphName={graph}
      onGraphChange={(name) => void navigate({ to: '/concepts', search: { graph: name }, replace: true })}
    />
  );
}
