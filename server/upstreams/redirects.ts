// Redirects on the way to an upstream. fetch follows a redirect anywhere and resends the request's headers, the
// upstream's secrets among them, to wherever it points (only `authorization` is dropped across origins). So requests to
// upstreams follow redirects themselves, and only within the origin the request was sent to: a redirect elsewhere is
// refused, telling the operator where the API went.
import { UPSTREAM_DEFAULTS } from '../core/defaults.ts';
import { HttpStatus } from '../core/wire.ts';

/** The statuses after which the request is resent as it was; after the others a POST becomes a GET without a body. */
const METHOD_KEEPING_STATUSES: ReadonlySet<number> = new Set([
  HttpStatus.TemporaryRedirect,
  HttpStatus.PermanentRedirect,
]);
/** The HTTP statuses that redirect. */
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([
  HttpStatus.MovedPermanently,
  HttpStatus.Found,
  HttpStatus.SeeOther,
  ...METHOD_KEEPING_STATUSES,
]);
const SAFE_METHODS = ['GET', 'HEAD'];

/** A redirect led away from the origin a request was sent to. */
export class CrossOriginRedirectError extends Error {
  /**
   * @param from - The origin the request was sent to.
   * @param to - Where the redirect pointed.
   */
  constructor(from: string, to: URL) {
    super(
      `${from} redirected to ${to.origin}, another server. Symphony sends an upstream's headers only to the server its URL names, so it did not follow; if the API has moved, set the upstream's URL to ${to.origin}${to.pathname}.`,
    );
    this.name = 'CrossOriginRedirectError';
  }
}

/**
 * Turns a request given as fetch takes it into a URL and an init that can be sent again.
 *
 * @param input - What fetch was called with.
 * @param [init] - Its init.
 * @returns The URL, and an init holding everything the request carries.
 */
async function replayable(input: RequestInfo | URL, init?: RequestInit): Promise<[URL, RequestInit]> {
  if (input instanceof Request) {
    const body = input.body === null ? undefined : await input.arrayBuffer();
    return [new URL(input.url), { method: input.method, headers: input.headers, body, signal: input.signal, ...init }];
  }
  return [new URL(input instanceof URL ? input.href : input), { ...init }];
}

/**
 * The init of the request a redirect leads to.
 *
 * @param status - The redirect's status.
 * @param init - The request that was redirected.
 * @returns The next request's init: the same, or a GET without a body as fetch makes it.
 */
function redirectedInit(status: number, init: RequestInit): RequestInit {
  const method = (init.method ?? 'GET').toUpperCase();
  const keepsMethod = METHOD_KEEPING_STATUSES.has(status) || SAFE_METHODS.includes(method);
  if (keepsMethod) {
    return init;
  }
  const headers = new Headers(init.headers);
  headers.delete('content-type');
  headers.delete('content-length');
  const { body: _body, ...rest } = init;
  return { ...rest, method: 'GET', headers };
}

/**
 * Wraps a fetch so it follows redirects only within the origin each request is sent to.
 *
 * @param send - The fetch that sends.
 * @param [maxRedirects] - Most redirects followed for one request.
 * @returns A fetch that rejects with {@link CrossOriginRedirectError} on a redirect to another origin.
 */
export function withSameOriginRedirects(
  send: typeof fetch,
  maxRedirects: number = UPSTREAM_DEFAULTS.maxRedirects,
): typeof fetch {
  return async (input, init) => {
    const [first, firstInit] = await replayable(input, init);
    const origin = first.origin;
    let url = first;
    let current = firstInit;
    for (let followed = 0; ; followed += 1) {
      const response = await send(url.href, { ...current, redirect: 'manual' });
      const location = response.headers.get('location');
      const isRedirect = REDIRECT_STATUSES.has(response.status) && location !== null;
      if (isRedirect === false) {
        return response;
      }
      await response.body?.cancel();
      const next = new URL(location, url);
      if (next.origin !== origin) {
        throw new CrossOriginRedirectError(origin, next);
      }
      if (followed >= maxRedirects) {
        throw new Error(`${origin} redirected more than ${maxRedirects} times.`);
      }
      current = redirectedInit(response.status, current);
      url = next;
    }
  };
}
