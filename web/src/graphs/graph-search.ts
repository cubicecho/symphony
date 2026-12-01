/** The search params of a screen that shows one graph at a time. */
export interface GraphSearch {
  /** The graph's name; left out for the screen's default. */
  graph?: string;
}

/**
 * Reads the search params of a screen that shows one graph, for its route's `validateSearch`.
 *
 * @param search - The parsed query string.
 * @returns The graph named, if any.
 */
export function graphSearchOf(search: Record<string, unknown>): GraphSearch {
  const { graph } = search;
  const isNamed = typeof graph === 'string' && graph !== '';
  return isNamed ? { graph } : {};
}
