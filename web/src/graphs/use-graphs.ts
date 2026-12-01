import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AddGraphDocument,
  type ComposedStatusFieldsFragment,
  DeleteGraphDocument,
  type GraphFieldsFragment,
  type GraphInput,
  GraphsDocument,
  UnifiedStatusDocument,
  UpdateGraphDocument,
} from '@/__generated__/graphql';
import { invalidateUnified, UNIFIED_KEY } from '@/concepts/use-concepts';
import { request } from '@/core/gql';
import { MODULES_KEY } from '@/modules/use-modules';
import { UPSTREAMS_KEY } from '@/upstreams/use-upstreams';

/** A graph as the app holds it. */
export type Graph = GraphFieldsFragment;

/** How one composed API is doing: a graph, or the unified API. */
export type ComposedStatus = ComposedStatusFieldsFragment;

const GRAPHS_KEY = [...UNIFIED_KEY, 'graphs'] as const;
const STATUS_KEY = [...UNIFIED_KEY, 'status'] as const;

/** How often a status is asked again while its gateway is starting, in milliseconds. */
const STARTING_POLL_MS = 2000;
/** How often a status is asked again otherwise: a save recomposes in the background. */
const STATUS_POLL_MS = 10_000;

/**
 * How long until statuses are asked for again.
 *
 * @param statuses - The statuses as last read.
 * @returns Milliseconds: sooner while one is starting.
 */
function pollOf(statuses: readonly Pick<ComposedStatus, 'state'>[]): number {
  return statuses.some((status) => status.state === 'STARTING') ? STARTING_POLL_MS : STATUS_POLL_MS;
}

/**
 * Every graph, oldest first, asked again now and then since compositions run in the background.
 *
 * @returns The query.
 */
export function useGraphs() {
  return useQuery({
    queryKey: GRAPHS_KEY,
    queryFn: async () => (await request(GraphsDocument)).graphs,
    refetchInterval: (query) => pollOf((query.state.data ?? []).map((graph) => graph.status)),
  });
}

/**
 * The unified API's status, asked again as the graphs' are.
 *
 * @returns The query.
 */
export function useUnifiedStatus() {
  return useQuery({
    queryKey: STATUS_KEY,
    queryFn: async () => (await request(UnifiedStatusDocument)).unifiedStatus,
    refetchInterval: (query) => pollOf(query.state.data === undefined ? [] : [query.state.data]),
  });
}

/**
 * Refreshes what a change to a graph reaches: it is an upstream too, and its modules are checked again.
 *
 * @param client - The query client.
 */
function invalidateGraphs(client: QueryClient): void {
  invalidateUnified(client);
  void client.invalidateQueries({ queryKey: UPSTREAMS_KEY });
  void client.invalidateQueries({ queryKey: MODULES_KEY });
}

/**
 * Adds a graph.
 *
 * @returns The mutation.
 */
export function useAddGraph() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: GraphInput) => (await request(AddGraphDocument, { input })).addGraph,
    onSuccess: () => invalidateGraphs(client),
  });
}

/**
 * Replaces a graph's name and upstreams.
 *
 * @returns The mutation, taking the graph's id and its new values.
 */
export function useUpdateGraph() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (variables: { id: string; input: GraphInput }) =>
      (await request(UpdateGraphDocument, variables)).updateGraph,
    onSuccess: () => invalidateGraphs(client),
  });
}

/**
 * Deletes a graph with its concepts, proposals and wiring.
 *
 * @returns The mutation, taking the graph's id.
 */
export function useDeleteGraph() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => (await request(DeleteGraphDocument, { id })).deleteGraph,
    onSuccess: () => invalidateGraphs(client),
  });
}
