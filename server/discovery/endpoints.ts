// What Symphony announces on the LAN: /mcp as `_mcp._tcp`. A client that finds it asks the door what it is with
// `server/discover`, which answers without a key; there is no card or catalog to serve.
import { hostname } from 'node:os';
import { type AdvertiseOptions, fitInstanceName } from '@cubicecho/mcp-discovery/mdns';
import { MCP_ENDPOINT } from '../mcp/endpoint.ts';

/** The header a call to /mcp needs; only its name is announced, never the key. `x-api-key` works too. */
const AUTH_HEADER = 'Authorization';

/** Where the announcement is made from. */
export interface McpAnnouncementOptions {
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
 * Says how /mcp is announced over mDNS.
 *
 * @param options - The port, and optionally the hostname.
 * @returns The announcement: one DNS label as the name, the path, and the header a call needs.
 */
export function mcpAnnouncement(options: McpAnnouncementOptions): AdvertiseOptions {
  const { port, host = hostname() } = options;
  return {
    name: fitInstanceName(`Symphony on ${host}`),
    port,
    path: MCP_ENDPOINT,
    requiredHeaders: [AUTH_HEADER],
  };
}
