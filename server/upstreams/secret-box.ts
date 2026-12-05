import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';

// Seals secret header values at rest, as agent-router seals its providers' keys: AES-256-GCM, with a key derived from
// SYMPHONY_SECRET_KEY. Someone who reads the database without that variable reads no upstream's secret.

/** The variable the key is derived from. */
export const SECRET_KEY_ENV = 'SYMPHONY_SECRET_KEY';
/** Short enough to guess below this. */
export const MIN_SECRET_KEY_CHARS = 16;
/** What a sealed value starts with, so a later scheme can tell its own from this one. */
const VERSION = 'v1';
const ALGORITHM = 'aes-256-gcm';
/** GCM's recommended nonce length. */
const IV_BYTES = 12;
const KEY_BYTES = 32;
/** Fixed: the secret is the variable, and one salt per host keeps every sealed value readable after a restart. */
const SALT = 'symphony/upstream-headers';

/** A sealed value can't be opened: the key changed, or the value is not one this box sealed. */
export class SealedValueError extends Error {
  /**
   * @param message - What is wrong.
   */
  constructor(message: string) {
    super(message);
    this.name = 'SealedValueError';
  }
}

/** Seals and opens short secrets with one key. */
export interface SecretBox {
  seal: (plain: string) => string;
  /** @throws {@link SealedValueError} when the value can't be opened with this box's key. */
  open: (sealed: string) => string;
}

/**
 * Builds a box over a secret. Deriving the key is slow on purpose, so callers keep the box (see {@link secretBoxOf}).
 *
 * @param secret - `SYMPHONY_SECRET_KEY`.
 * @returns The box.
 */
export function createSecretBox(secret: string): SecretBox {
  const key = scryptSync(secret, SALT, KEY_BYTES);
  return {
    seal: (plain) => {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv(ALGORITHM, key, iv);
      const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      return [VERSION, iv, cipher.getAuthTag(), data]
        .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
        .join(':');
    },
    open: (sealed) => {
      const [version, iv, tag, data] = sealed.split(':');
      if (version !== VERSION || iv === undefined || tag === undefined || data === undefined) {
        throw new SealedValueError('The value is not sealed by this host.');
      }
      try {
        const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(iv, 'base64url'));
        decipher.setAuthTag(Buffer.from(tag, 'base64url'));
        return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
      } catch {
        throw new SealedValueError(`The value was sealed with another ${SECRET_KEY_ENV}.`);
      }
    },
  };
}

/** Boxes already built, by secret, so a request doesn't derive the key again. */
const boxes = new Map<string, SecretBox>();

/**
 * Finds the box for an environment.
 *
 * @param env - The environment, as `process.env`.
 * @returns The box, or null when `SYMPHONY_SECRET_KEY` is unset or too short to use.
 */
export function secretBoxOf(env: Readonly<Record<string, string | undefined>>): SecretBox | null {
  const secret = env[SECRET_KEY_ENV] ?? '';
  if (secret.length < MIN_SECRET_KEY_CHARS) {
    return null;
  }
  const known = boxes.get(secret);
  if (known !== undefined) {
    return known;
  }
  const box = createSecretBox(secret);
  boxes.set(secret, box);
  return box;
}
