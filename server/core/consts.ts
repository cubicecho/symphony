/** A UUID, which is how an id is told from a name. */
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** What an upstream's name may be, and so a module's alias for one: a short label an agent types. */
export const UPSTREAM_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 _.-]*$/;
/** The longest an upstream's name, and so a module's alias for one, may be. */
export const MAX_UPSTREAM_NAME_CHARS = 60;
/** A slug a caller chooses: lower-case words of letters and digits, joined by single dashes. */
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** What a graph's name may be: it is in the graph's URL and prefixes GraphQL names that clash, so it is a slug. */
export const GRAPH_NAME_PATTERN = /^[a-z][a-z0-9-]*$/;
