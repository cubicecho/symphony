// What the upstream dialog can open filled with, apart from React so the screens that fill it can build it alone.
import type { UpstreamKind } from '../__generated__/graphql.ts';

/** The values a new upstream's form opens with, such as a package slot's suggestion. */
export interface UpstreamPrefill {
  name: string;
  kind: UpstreamKind;
  url: string;
  /** Header names, each given a blank secret row for the user to type its value. */
  headers: readonly string[];
}
