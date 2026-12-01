import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ClearWiringOverrideDocument,
  ConceptDocument,
  type ConceptFieldsFragment,
  ConceptsDocument,
  RemoveConceptDocument,
  SaveConceptDocument,
  SetWiringOverrideDocument,
  SourceWiringDocument,
  type SourceWiringFieldsFragment,
} from '@/__generated__/graphql';
import { request } from '@/core/gql';
import type { WiringOverrideInput } from './wiring-rows.ts';

/** A concept as the app holds it. */
export type Concept = ConceptFieldsFragment;

/** One source's effective wiring. */
export type SourceWiring = SourceWiringFieldsFragment;

/** Every query about graphs, concepts, wiring and the unified API starts with this key, so one change refreshes them all. */
export const UNIFIED_KEY = ['unified'] as const;
const CONCEPTS_KEY = [...UNIFIED_KEY, 'concepts'] as const;
const WIRING_KEY = [...UNIFIED_KEY, 'wiring'] as const;

/**
 * A graph's concepts, the ones that can't be served included.
 *
 * @param graph - The graph's id, or undefined while there is none to read.
 * @returns The query; it waits while graph is undefined.
 */
export function useConcepts(graph: string | undefined) {
  return useQuery({
    queryKey: [...CONCEPTS_KEY, 'of', graph],
    queryFn: async () => (await request(ConceptsDocument, { graph })).concepts,
    enabled: graph !== undefined,
  });
}

/**
 * One concept, by its id or its name.
 *
 * @param idOrName - Its id or its name.
 * @returns The query; its data is null when there is no such concept.
 */
export function useConcept(idOrName: string) {
  return useQuery({
    queryKey: [...CONCEPTS_KEY, 'one', idOrName],
    queryFn: async () => (await request(ConceptDocument, { idOrName })).concept,
  });
}

/**
 * The effective wiring of every source that has any.
 *
 * @param graph - The graph's id; undefined for the unified API.
 * @returns The query.
 */
export function useSourceWiring(graph: string | undefined) {
  return useQuery({
    queryKey: [...WIRING_KEY, graph],
    queryFn: async () => (await request(SourceWiringDocument, { graph })).sourceWiring,
  });
}

/**
 * Refreshes everything about the graphs and the unified API after a change to what they are composed from.
 *
 * @param client - The query client.
 */
export function invalidateUnified(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: UNIFIED_KEY });
}

/**
 * Stores a concept, replacing the one with the same name. A refusal is a `RequestError` whose `extensions.problems`
 * locates what is wrong (`conceptProblemsOf`).
 *
 * @returns The mutation, taking the definition as JSON and its graph's id.
 */
export function useSaveConcept() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ definition, graph }: { definition: unknown; graph: string }) =>
      (await request(SaveConceptDocument, { definition, graph })).saveConcept,
    onSuccess: () => invalidateUnified(client),
  });
}

/**
 * Removes a concept.
 *
 * @returns The mutation, taking the concept's id.
 */
export function useRemoveConcept() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => (await request(RemoveConceptDocument, { id })).removeConcept,
    onSuccess: (_removed, id) => {
      client.setQueriesData<Concept[]>({ queryKey: [...CONCEPTS_KEY, 'of'] }, (concepts) =>
        concepts?.filter((concept) => concept.id !== id),
      );
      invalidateUnified(client);
    },
  });
}

/**
 * Stores a source's wiring override, replacing any earlier one.
 *
 * @returns The mutation, taking the source, the override and the graph's id (undefined for the unified API).
 */
export function useSetWiringOverride() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: { source: string; override: WiringOverrideInput; graph: string | undefined }) =>
      (await request(SetWiringOverrideDocument, input)).setWiringOverride,
    onSuccess: () => invalidateUnified(client),
  });
}

/**
 * Drops a source's wiring override, so it is served with the generated wiring alone.
 *
 * @returns The mutation, taking the source and the graph's id (undefined for the unified API).
 */
export function useClearWiringOverride() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: { source: string; graph: string | undefined }) =>
      (await request(ClearWiringOverrideDocument, input)).clearWiringOverride,
    onSuccess: () => invalidateUnified(client),
  });
}
