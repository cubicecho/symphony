// The graph service and scopes over a test's own database, with nothing served.
import type { GraphService, UpstreamService } from '../../server/core/services.ts';
import type { Database } from '../../server/db/client.ts';
import { createGraphService } from '../../server/gateway/graph-service.ts';
import { createScopes, type Scopes } from '../../server/gateway/scopes.ts';

/**
 * Builds the graph service and the scopes a test's concept, wiring and proposal services read.
 *
 * @param db - The test's database.
 * @param upstreams - Its stored upstreams.
 * @returns Both.
 */
export function createTestScopes(db: Database, upstreams: UpstreamService): { graphs: GraphService; scopes: Scopes } {
  const graphs = createGraphService({ db, upstreams });
  return { graphs, scopes: createScopes({ upstreams, graphs, servedSchema: () => null }) };
}
