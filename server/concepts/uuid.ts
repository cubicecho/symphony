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
/** Values one byte holds. */
const BYTE_VALUES = 256;
/** The byte whose high nibble is the version, and the version 7 nibble with the low-nibble mask. */
const VERSION_BYTE = 6;
const VERSION_7 = 0x70;
const LOW_NIBBLE = 0x0f;
/** The byte whose top bits are the variant, and the RFC 9562 variant (10xx) with the mask for the rest. */
const VARIANT_BYTE = 8;
const VARIANT_RFC_9562 = 0x80;
const BELOW_VARIANT = 0x3f;
/** 32 hex digits, grouped 8-4-4-4-12. */
const HEX_GROUPS = /^(.{8})(.{4})(.{4})(.{4})(.{12})$/;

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
    bytes[index] = time % BYTE_VALUES;
    time = Math.floor(time / BYTE_VALUES);
  }
  bytes[VERSION_BYTE] = VERSION_7 | ((bytes[VERSION_BYTE] ?? 0) & LOW_NIBBLE);
  bytes[VARIANT_BYTE] = VARIANT_RFC_9562 | ((bytes[VARIANT_BYTE] ?? 0) & BELOW_VARIANT);
  return bytes.toString('hex').replace(HEX_GROUPS, '$1-$2-$3-$4-$5');
}
