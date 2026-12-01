import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { WiringView } from '@/concepts/wiring-view';
import { graphSearchOf } from '@/graphs/graph-search';

export const Route = createFileRoute('/wiring')({ component: WiringRoute, validateSearch: graphSearchOf });

/** The screen, for the graph its address names. */
function WiringRoute() {
  const { graph } = Route.useSearch();
  const navigate = useNavigate();
  return (
    <WiringView
      graphName={graph}
      onGraphChange={(name) => void navigate({ to: '/wiring', search: { graph: name }, replace: true })}
    />
  );
}
