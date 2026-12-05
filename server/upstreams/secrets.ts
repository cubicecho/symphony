// Secrets in an upstream's headers, filled in when a request is about to be sent. A header is either marked secret,
// its value sealed at rest with SYMPHONY_SECRET_KEY (secret-box.ts) and never served, or holds references such as
// `Bearer ${env:SYMPHONY_UPSTREAM_SHOP_TOKEN}`, which the database and the API hold as the reference. What each
// resolved to is kept, so every message that leaves a request can be scrubbed of it.
//
// A reference must name a variable starting with `secretEnvPrefix` (SYMPHONY_UPSTREAM_), so a header can't send any
// variable of the server's environment to an address of someone's choosing. Symphony's own settings are refused by
// name too, so a wider prefix can never hand out the keys that guard Symphony itself.
import { DATABASE_URL_ENV, MCP_KEY_ENV } from '../core/config.ts';
import { UPSTREAM_DEFAULTS } from '../core/defaults.ts';
import { upstreamFailed } from '../core/errors.ts';
import type { StoredHeader } from '../db/schema.ts';
import { SECRET_KEY_ENV, SealedValueError, secretBoxOf } from './secret-box.ts';

/** `${env:NAME}`. */
const SECRET_REFERENCE = /\$\{env:([^}]+)\}/g;
/** What stands in for a secret in a message. */
const REDACTED = '[secret]';
/** What a reference had to start with before Symphony 5; such a name is told what to be renamed to. */
const LEGACY_ENV_PREFIX = 'SYMPHONY_';
/** The variables Symphony reads for itself, which no header may send anywhere, whatever the prefix allows. */
const RESERVED_ENV: ReadonlySet<string> = new Set([MCP_KEY_ENV, SECRET_KEY_ENV, DATABASE_URL_ENV]);

/**
 * Says why a header may not reference a variable.
 *
 * @param name - The variable's name, as the reference gives it.
 * @param [envPrefix] - What a referenced variable's name must start with.
 * @returns The reason, naming what to rename it to, or null when it may be referenced.
 */
export function referenceProblem(name: string, envPrefix: string = UPSTREAM_DEFAULTS.secretEnvPrefix): string | null {
  if (RESERVED_ENV.has(name)) {
    return `The header secret ${name} is one of Symphony's own settings, which no header may read.`;
  }
  if (name.startsWith(envPrefix)) {
    return null;
  }
  const renamed = `${envPrefix}${name.startsWith(LEGACY_ENV_PREFIX) ? name.slice(LEGACY_ENV_PREFIX.length) : name}`;
  return `The header secret ${name} must be named ${envPrefix}…, so headers can't read other variables. Rename the variable to ${renamed} and write the reference as \${env:${renamed}}.`;
}

/**
 * Finds the first reference in a header value that may not be resolved.
 *
 * @param text - The value as typed.
 * @param [envPrefix] - What a referenced variable's name must start with.
 * @returns Why it is refused, or null when every reference may be resolved.
 */
export function firstReferenceProblem(
  text: string,
  envPrefix: string = UPSTREAM_DEFAULTS.secretEnvPrefix,
): string | null {
  for (const [, name = ''] of text.matchAll(SECRET_REFERENCE)) {
    const problem = referenceProblem(name.trim(), envPrefix);
    if (problem !== null) {
      return problem;
    }
  }
  return null;
}

/** Fills in secret references, remembering what they resolved to. */
export interface SecretResolver {
  /**
   * Replaces the references in a text.
   *
   * @param text - The text as stored.
   * @returns The text with each reference replaced by the variable's value.
   * @throws UPSTREAM_FAILED naming the reference (never a value) when the variable is unset or not allowed.
   */
  resolve(text: string): string;
  /**
   * Gives a stored header's value as it is sent: a secret one opened, any other with its references replaced.
   *
   * @param header - The header as stored.
   * @returns Its value.
   * @throws UPSTREAM_FAILED, naming the header (never a value), when a secret can't be opened or a reference can't
   * be resolved.
   */
  resolveHeader(header: StoredHeader): string;
  /**
   * Takes every secret this resolver filled in out of a message.
   *
   * @param message - A message about the request.
   * @returns The message with each secret replaced by `[secret]`.
   */
  redact(message: string): string;
}

/**
 * Builds a resolver for one request.
 *
 * @param env - The environment, as `process.env`.
 * @param [envPrefix] - What a referenced variable's name must start with.
 * @returns The resolver.
 */
export function createSecretResolver(
  env: Readonly<Record<string, string | undefined>>,
  envPrefix: string = UPSTREAM_DEFAULTS.secretEnvPrefix,
): SecretResolver {
  const resolved: string[] = [];

  /**
   * Reads one variable.
   *
   * @param name - The variable's name.
   * @returns Its value.
   */
  const read = (name: string): string => {
    const problem = referenceProblem(name, envPrefix);
    if (problem !== null) {
      throw upstreamFailed(problem);
    }
    const value = env[name] ?? '';
    if (value === '') {
      throw upstreamFailed(`The environment variable ${name} is not set on the Symphony server.`);
    }
    resolved.push(value);
    return value;
  };

  const resolve = (text: string): string =>
    text.replace(SECRET_REFERENCE, (_reference, name: string) => read(name.trim()));

  /**
   * Opens a secret header's sealed value.
   *
   * @param header - The header; it is secret.
   * @returns The value.
   */
  const open = (header: StoredHeader): string => {
    const box = secretBoxOf(env);
    if (box === null) {
      throw upstreamFailed(
        `The header ${header.name} is a secret, but ${SECRET_KEY_ENV} is not set on the Symphony server, so it can't be read.`,
      );
    }
    try {
      const value = box.open(header.value);
      resolved.push(value);
      return value;
    } catch (error) {
      const reason = error instanceof SealedValueError ? error.message : 'It could not be opened.';
      throw upstreamFailed(`The secret header ${header.name} can't be read: ${reason} Set it again.`);
    }
  };

  return {
    resolve,
    resolveHeader: (header) => (header.secret === true ? open(header) : resolve(header.value)),
    redact: (message) => resolved.reduce((scrubbed, secret) => scrubbed.replaceAll(secret, REDACTED), message),
  };
}
