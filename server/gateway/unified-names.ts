// The unified API's names and paths, and the graphs' paths beside it.

/**
 * The built-in upstream's name. It matches the endpoint it serves (/unified/graphql), is a plain word agents can
 * type, and is refused as the name of any other upstream or graph.
 */
export const UNIFIED_UPSTREAM_NAME = 'unified';

/** The built-in upstream's fixed id, so modules written against it keep pointing at it across restarts. */
export const UNIFIED_UPSTREAM_ID = '00000000-0000-4000-8000-000000000001';

/** Where the app serves the unified API, beside the admin API's /graphql. */
export const UNIFIED_ENDPOINT = '/unified/graphql';

/** Where the app serves the graphs: a path pattern, in both Express and Yoga. A rename moves a graph at once. */
export const GRAPH_ENDPOINT_PATTERN = '/unified/:graph/graphql';

/**
 * Where one graph is served.
 *
 * @param name - The graph's name.
 * @returns The path.
 */
export function graphEndpoint(name: string): string {
  return `/unified/${name}/graphql`;
}
