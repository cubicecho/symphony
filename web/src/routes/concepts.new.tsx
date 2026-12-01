import { createFileRoute } from '@tanstack/react-router';
import { PageLayout } from '@/components/page-layout';
import { ConceptEditor } from '@/concepts/concept-editor';
import { graphSearchOf } from '@/graphs/graph-search';
import { NoGraphs } from '@/graphs/no-graphs';
import { useGraphs } from '@/graphs/use-graphs';

export const Route = createFileRoute('/concepts/new')({ component: NewConceptRoute, validateSearch: graphSearchOf });

/** A new concept in the graph the address names, prefilled with a definition that shows every part. */
function NewConceptRoute() {
  const { graph: name } = Route.useSearch();
  const query = useGraphs();
  const graphs = query.data ?? [];
  const graph = graphs.find((one) => one.name === name) ?? graphs[0];
  if (graph === undefined) {
    return (
      <PageLayout title="New concept" loading={query.isPending} contentSlot={query.isPending ? null : <NoGraphs />} />
    );
  }
  return <ConceptEditor graph={graph} />;
}
