import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { ProposeView } from '@/concepts/propose-view';
import { graphSearchOf } from '@/graphs/graph-search';

export const Route = createFileRoute('/concepts/propose')({ component: ProposeRoute, validateSearch: graphSearchOf });

/** The screen, for the graph its address names. */
function ProposeRoute() {
  const { graph } = Route.useSearch();
  const navigate = useNavigate();
  return (
    <ProposeView
      graphName={graph}
      onGraphChange={(name) => void navigate({ to: '/concepts/propose', search: { graph: name }, replace: true })}
    />
  );
}
