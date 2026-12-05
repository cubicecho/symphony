import { CrossOriginRedirectError, withSameOriginRedirects } from '../../server/upstreams/redirects.ts';

/** One request the fake server saw. */
interface Seen {
  url: string;
  method: string;
  body: string;
  key: string | null;
}

/**
 * A fetch that answers from a table of redirects, and 200 for anything else.
 *
 * @param redirects - Status and location by URL.
 * @returns The fetch, and what it saw.
 */
function fakeServer(redirects: Record<string, [number, string]>): { send: typeof fetch; seen: Seen[] } {
  const seen: Seen[] = [];
  const send: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    seen.push({
      url: request.url,
      method: request.method,
      body: await request.text(),
      key: request.headers.get('x-key'),
    });
    const redirect = redirects[request.url];
    return redirect === undefined
      ? new Response('ok')
      : new Response(null, { status: redirect[0], headers: { location: redirect[1] } });
  };
  return { send, seen };
}

const init = { method: 'POST', headers: { 'x-key': 'secret', 'content-type': 'application/json' }, body: '{}' };

describe('withSameOriginRedirects', () => {
  it('resends a request as it was after a 307 within the origin', async () => {
    const server = fakeServer({ 'http://api.test/a': [307, '/b'] });
    const response = await withSameOriginRedirects(server.send)('http://api.test/a', init);
    expect(await response.text()).toBe('ok');
    expect(server.seen[1]).toEqual({ url: 'http://api.test/b', method: 'POST', body: '{}', key: 'secret' });
  });

  it('turns a POST into a GET without a body after a 303, as fetch does', async () => {
    const server = fakeServer({ 'http://api.test/a': [303, 'http://api.test/b'] });
    await withSameOriginRedirects(server.send)(new Request('http://api.test/a', init));
    expect(server.seen[1]).toEqual({ url: 'http://api.test/b', method: 'GET', body: '', key: 'secret' });
  });

  it('refuses a redirect to another origin without sending anything there', async () => {
    const server = fakeServer({ 'http://api.test/a': [302, 'http://elsewhere.test/a'] });
    await expect(withSameOriginRedirects(server.send)('http://api.test/a', init)).rejects.toBeInstanceOf(
      CrossOriginRedirectError,
    );
    expect(server.seen.map((one) => one.url)).toEqual(['http://api.test/a']);
  });

  it('stops after the most redirects allowed', async () => {
    const server = fakeServer({ 'http://api.test/a': [308, '/a'] });
    await expect(withSameOriginRedirects(server.send, 2)('http://api.test/a', init)).rejects.toThrow(
      /more than 2 times/,
    );
    expect(server.seen).toHaveLength(3);
  });
});
