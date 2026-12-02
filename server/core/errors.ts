// The errors only Symphony has. The rest come from @cubicecho/server-kit/graphql.
import { ErrorCode as KitErrorCode } from '@cubicecho/server-kit/graphql';
import { GraphQLError } from 'graphql';

/** The `extensions.code` values clients branch on: the kit's, and an upstream's failure. */
export const ErrorCode = {
  ...KitErrorCode,
  /** An upstream API could not be reached, refused the request, or answered with something that is not GraphQL. */
  UpstreamFailed: 'UPSTREAM_FAILED',
} as const;
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/**
 * Builds the error for an upstream that failed.
 *
 * @param message - Client-readable message.
 * @returns The error, for the caller to throw.
 */
export function upstreamFailed(message: string): GraphQLError {
  return new GraphQLError(message, { extensions: { code: ErrorCode.UpstreamFailed } });
}

/**
 * Builds a BAD_USER_INPUT error that lists what is wrong.
 *
 * @param message - Client-readable message.
 * @param details - What a client reads beside the code.
 * @returns The error, for the caller to throw.
 */
export function badInputWith(message: string, details: Readonly<Record<string, unknown>>): GraphQLError {
  return new GraphQLError(message, { extensions: { ...details, code: ErrorCode.BadUserInput } });
}
