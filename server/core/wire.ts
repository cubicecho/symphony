import { HttpStatus as KitHttpStatus } from '@cubicecho/server-kit/http';

/** HTTP status codes this server sends or checks: the kit's, and what it does not list. */
export const HttpStatus = {
  ...KitHttpStatus,
  MovedPermanently: 301,
  SeeOther: 303,
  TemporaryRedirect: 307,
  PermanentRedirect: 308,
  Unauthorized: 401,
  TooManyRequests: 429,
  BadGateway: 502,
} as const;
export type HttpStatus = (typeof HttpStatus)[keyof typeof HttpStatus];

/** Milliseconds in a second. */
export const MS_PER_SECOND = 1000;
/** Seconds in a minute. */
export const SECONDS_PER_MINUTE = 60;
/** Minutes in an hour. */
export const MINUTES_PER_HOUR = 60;
/** Seconds in a day. */
export const SECONDS_PER_DAY = 86_400;
