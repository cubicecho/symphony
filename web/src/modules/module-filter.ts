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

/** One graph or upstream a module reads, as the filter offers it. */
export interface GraphChoice {
  name: string;
  /** True for a graph or the unified API; false for a plain upstream. */
  builtIn: boolean;
}

/**
 * Every graph and upstream the modules read, each once: the graphs first, then the plain
 * upstreams, each run sorted by name.
 *
 * @param modules - The modules.
 * @returns The choices, for the filter's dropdown.
 */
export function graphChoicesOf(
  modules: readonly { upstreams: readonly { name: string; builtIn: boolean }[] }[],
): GraphChoice[] {
  const byName = new Map<string, GraphChoice>();
  for (const upstream of modules.flatMap((module) => module.upstreams)) {
    byName.set(upstream.name, { name: upstream.name, builtIn: upstream.builtIn });
  }
  return [...byName.values()].sort((a, b) => Number(b.builtIn) - Number(a.builtIn) || a.name.localeCompare(b.name));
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
