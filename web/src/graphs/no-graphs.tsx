import { Link } from '@tanstack/react-router';
import { EmptyState } from '@/components/empty-state';
import { Button } from '@/components/ui/button';
import { Layers } from '@/components/ui/icons';

/** What a screen about concepts shows while there is no graph for them to be in. */
export function NoGraphs() {
  return (
    <EmptyState
      iconSlot={<Layers />}
      title="No graphs yet"
      description="Concepts belong to a graph: a group of upstreams that share them."
      actionSlot={<Button variant="info" content="Go to Graphs" linkSlot={<Link to="/graphs" />} />}
    />
  );
}
