import { useQuery } from '@tanstack/react-query';
import { ServerStatusDocument } from '@/__generated__/graphql';
import { request } from './gql.ts';

/** What the server was started with. */
const SERVER_STATUS_KEY = ['server-status'] as const;

/**
 * What the server was started with that the app adapts to, such as whether a header can be marked secret.
 *
 * @returns The query. The status does not change while the server runs.
 */
export function useServerStatus() {
  return useQuery({
    queryKey: SERVER_STATUS_KEY,
    queryFn: async () => (await request(ServerStatusDocument)).serverStatus,
    staleTime: Number.POSITIVE_INFINITY,
  });
}
