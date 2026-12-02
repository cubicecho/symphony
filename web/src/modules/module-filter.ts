/** What the modules list narrows by. */
export interface ModuleFilter {
  /** Words typed in the search box; a module must match each of them. */
  text: string;
  /** Graph and upstream names chosen; a module must read at least one. None chosen narrows nothing. */
  graphs: readonly string[];
}

/** The part of a module the filter reads. */
interface FilterableModule {
  name: string;
  description: string;
  upstreams: readonly { name: string }[];
}

/**
 * Every graph or upstream name the modules read, each once, sorted.
 *
 * @param modules - The modules.
 * @returns Their names, for the filter's chips.
 */
export function graphNamesOf(modules: readonly FilterableModule[]): string[] {
  const names = new Set(modules.flatMap((module) => module.upstreams.map((upstream) => upstream.name)));
  return [...names].sort((a, b) => a.localeCompare(b));
}

/**
 * Whether a module passes the filter: it reads one of the chosen graphs (or none are chosen), and
 * each typed word is in its name, description or one of its graphs' names, ignoring case.
 *
 * @param module - The module.
 * @param filter - The filter.
 * @returns True to list it.
 */
export function matchesFilter(module: FilterableModule, filter: ModuleFilter): boolean {
  const names = module.upstreams.map((upstream) => upstream.name);
  const readsChosen = filter.graphs.length === 0 || filter.graphs.some((graph) => names.includes(graph));
  if (readsChosen === false) {
    return false;
  }
  const haystack = [module.name, module.description, ...names].join('\n').toLowerCase();
  const words = filter.text
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== '');
  return words.every((word) => haystack.includes(word));
}

/**
 * Adds a name to the chosen ones, or takes it out if it is there.
 *
 * @param chosen - The names chosen now.
 * @param name - The chip pressed.
 * @returns The names chosen after.
 */
export function toggleGraph(chosen: readonly string[], name: string): string[] {
  return chosen.includes(name) ? chosen.filter((graph) => graph !== name) : [...chosen, name];
}
