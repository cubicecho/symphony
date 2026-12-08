// Symphony's id for a concept entity: one UUID, the same value in every member upstream.
import { randomBytes } from 'node:crypto';
import { badInput } from '@cubicecho/server-kit/graphql';

/** A UUID in its canonical text form, in either case: 8-4-4-4-12 hex digits. */
const UUID_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Tells whether a value is a UUID in canonical text form, in either case.
 *
 * @param value - Anything.
 * @returns True for a string such as `3f2b8c1e-9d4a-4c6b-8e2f-1a7d5c9b0e44`.
 */
export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_TEXT.test(value);
}

/**
 * Checks a caller's id and puts it in the one form every member stores: lower case.
 *
 * @param value - The id the caller sent.
 * @returns The id, lower-cased.
 * @throws BAD_USER_INPUT when it is not a UUID.
 */
export function normalizeUuid(value: string): string {
  const isValid = isUuid(value);
  if (isValid === false) {
    throw badInput(
      `"${value}" is not a UUID. A concept entity's id is a UUID such as 3f2b8c1e-9d4a-4c6b-8e2f-1a7d5c9b0e44; leave it out on create to have one minted.`,
    );
  }
  return value.toLowerCase();
}

/** A UUID's length in bytes. */
const UUID_BYTES = 16;
/** The bytes of a version 7 UUID that hold its millisecond timestamp, big-endian. */
const TIMESTAMP_BYTES = 6;

/**
 * Mints the id of a new concept entity: a version 7 UUID, like the `uuidv7()` ids cubicecho servers store, so ids
 * sort by when they were made.
 *
 * @param [now] - The time to stamp it with, in milliseconds since the epoch. Default: now.
 * @returns A version 7 UUID, lower-cased.
 */
export function mintUuid(now = Date.now()): string {
  const bytes = randomBytes(UUID_BYTES);
  let time = now;
  for (let index = TIMESTAMP_BYTES - 1; index >= 0; index--) {
    bytes[index] = time % 256;
    time = Math.floor(time / 256);
  }
  // Version 7 in the high nibble of byte 6; the RFC 9562 variant (10xx) in byte 8.
  bytes[6] = 0x70 | (bytes[6] & 0x0f);
  bytes[8] = 0x80 | (bytes[8] & 0x3f);
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
