// The /mcp endpoint: mcp-host's door, which serves 2026-07-28 clients per request and 2025-era clients statelessly,
// behind a key. server/discover alone gets past without one, so a client that found the door on the LAN can ask what
// it is.
import { createHash, timingSafeEqual } from 'node:crypto';
import { createMcpHttpHandler } from '@cubicecho/mcp-host';
import { errorMessage } from '@cubicecho/server-kit/graphql';
import { isDiscoverRequest } from '@cubicecho/server-kit/mcp';
import type { Request, RequestHandler } from 'express';
import type { Services } from '../core/services.ts';
import { HttpStatus } from '../core/wire.ts';
import { createSymphonyMcpServer } from './server.ts';
import { LOG_TAG } from './tool-kit.ts';

/** Where the endpoint is mounted. */
export const MCP_ENDPOINT = '/mcp';

/** What an Authorization header's value starts with. */
const BEARER_PREFIX = 'Bearer ';

/** What the MCP handler is built with. */
export interface McpHandlerOptions {
  /** The key every caller sends. Empty refuses every call. */
  key: string;
  /** Symphony's version, for the handshake. */
  version: string;
}

/**
 * Compares two keys in constant time.
 *
 * @param given - The key a caller sent.
 * @param expected - The server's key.
 * @returns True when they match.
 */
function keysMatch(given: string, expected: string): boolean {
  const digest = (key: string) => createHash('sha256').update(key).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

/**
 * Reads the key a request carries, from `x-api-key` or as a Bearer token.
 *
 * @param request - The request.
 * @returns The key, or an empty string when it carries none.
 */
function keyOf(request: Request): string {
  const apiKey = request.get('x-api-key')?.trim() ?? '';
  if (apiKey !== '') {
    return apiKey;
  }
  const authorization = request.get('authorization') ?? '';
  return authorization.startsWith(BEARER_PREFIX) ? authorization.slice(BEARER_PREFIX.length).trim() : '';
}

/**
 * Says why a request is refused, if it is.
 *
 * @param request - The request.
 * @param key - The server's key.
 * @returns The refusal message, or null when the key matches.
 */
function refusal(request: Request, key: string): string | null {
  if (key === '') {
    return 'SYMPHONY_MCP_KEY is not set on the Symphony server, so /mcp refuses every call. Set it and restart.';
  }
  const given = keyOf(request);
  if (given === '') {
    return 'Send the Symphony MCP key in the x-api-key header (or as Authorization: Bearer <key>).';
  }
  return keysMatch(given, key) ? null : 'The MCP key is wrong.';
}

/** The /mcp handler, and how shutdown ends the exchanges still open on it. */
export type McpDoor = RequestHandler & {
  /**
   * Ends in-flight exchanges. Call it once on shutdown, before closing what the tools use.
   *
   * @returns When they have ended.
   */
  close(): Promise<void>;
};

/**
 * Builds the /mcp handler. Mount it with `app.all`, behind `express.json`, and close it on shutdown.
 *
 * @param services - The services /graphql uses too.
 * @param options - The key and the version.
 * @returns The Express handler, with `close()`.
 */
export function createMcpHandler(services: Services, options: McpHandlerOptions): McpDoor {
  const { key, version } = options;
  const door = createMcpHttpHandler(createSymphonyMcpServer(services, version), {}, (error) =>
    console.error(LOG_TAG, `request failed: ${errorMessage(error)}`),
  );
  const handler: RequestHandler = async (request, response) => {
    const refused = isDiscoverRequest(request.body) ? null : refusal(request, key);
    if (refused !== null) {
      console.warn(LOG_TAG, `refused a ${request.method} from ${request.ip ?? 'unknown'}: ${refused}`);
      response.status(HttpStatus.Unauthorized).json({ error: refused });
      return;
    }
    await door(request, response);
  };
  return Object.assign(handler, { close: () => door.close() });
}
