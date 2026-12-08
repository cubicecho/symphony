import { graphql } from 'graphql';
import { buildSchema } from '../../server/graphql/schema.ts';
import { MIN_SECRET_KEY_CHARS, SECRET_KEY_ENV } from '../../server/upstreams/secret-box.ts';

const QUERY = '{ serverStatus { secretsAvailable secretKeyMinChars } }';
const schema = buildSchema();

/**
 * Asks the admin schema for the server's status. The resolver reads no services, so the context is empty.
 *
 * @returns The `serverStatus` the schema answers.
 */
async function serverStatus() {
  const result = await graphql({ schema, source: QUERY, contextValue: {} });
  expect(result.errors).toBeUndefined();
  return result.data?.serverStatus;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('serverStatus', () => {
  it('says secrets are unavailable without SYMPHONY_SECRET_KEY', async () => {
    vi.stubEnv(SECRET_KEY_ENV, '');
    expect(await serverStatus()).toEqual({ secretsAvailable: false, secretKeyMinChars: MIN_SECRET_KEY_CHARS });
  });

  it('says secrets are unavailable while the key is too short', async () => {
    vi.stubEnv(SECRET_KEY_ENV, 'k'.repeat(MIN_SECRET_KEY_CHARS - 1));
    expect(await serverStatus()).toMatchObject({ secretsAvailable: false });
  });

  it('says secrets are available once the key is long enough', async () => {
    vi.stubEnv(SECRET_KEY_ENV, 'k'.repeat(MIN_SECRET_KEY_CHARS));
    expect(await serverStatus()).toMatchObject({ secretsAvailable: true });
  });
});
