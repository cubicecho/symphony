// What Symphony announces on the LAN, through server-kit's `createLanAdvertiser`: the admin API at /graphql as
// `_graphql._tcp`, and /mcp as `_mcp._tcp`, under one instance name and port. A client that finds /mcp asks the door
// what it is with `server/discover`, which answers without a key; there is no card or catalog to serve.
import { discoveryNames, type LanAdvertisement } from '@cubicecho/server-kit/discovery';
import { MCP_ENDPOINT } from '../mcp/endpoint.ts';

/** The repository's name, which goes into names other machines keep. */
const APP = 'symphony';
/** What people call it: the instance name is this "on" the host. */
const TITLE = 'Symphony';
/** The header a call to /mcp needs; only its name is announced, never the key. `x-api-key` works too. */
const AUTH_HEADER = 'Authorization';

/** Where the announcement is made from. */
export interface LanAnnouncementOptions {
  /** The port Symphony listens on. */
  port: number;
  /**
   * The machine's hostname, which keeps two servers on one network apart.
   *
   * @defaultValue `os.hostname()`
   */
  host?: string;
}

/**
 * Says what Symphony announces over mDNS. /graphql is the kit's default GraphQL path, so it is not named here.
 *
 * @param options - The port, and optionally the hostname.
 * @returns The announcement: one DNS label as the name (through `fitInstanceName`), the port, the MCP path, and the
 * header a call to /mcp needs.
 */
export function lanAnnouncement(options: LanAnnouncementOptions): LanAdvertisement {
  const { port, host } = options;
  const names = discoveryNames({ app: APP, title: TITLE, ...(host === undefined ? {} : { host }) });
  return {
    name: names.instance,
    port,
    mcpPath: MCP_ENDPOINT,
    mcpRequiredHeaders: [AUTH_HEADER],
  };
}
