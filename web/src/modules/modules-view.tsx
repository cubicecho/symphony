import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { EmptyState } from '@/components/empty-state';
import { List } from '@/components/list';
import { ListItem } from '@/components/list-item';
import { LoadState } from '@/components/load-state';
import { PageLayout } from '@/components/page-layout';
import { Button } from '@/components/ui/button';
import { Plus, Search } from '@/components/ui/icons';
import { SearchInput } from '@/components/ui/search-input';
import { StatusBadge } from '@/components/ui/status-badge';
import { ToggleChip } from '@/components/ui/toggle-chip';
import { Blocks } from '@/core/app-icons';
import { McpNote } from './mcp-note.tsx';
import { graphNamesOf, matchesFilter, toggleGraph } from './module-filter.ts';
import { MODULE_STATUSES } from './module-statuses.ts';
import { type ModuleSummary, useModules } from './use-modules.ts';

/**
 * Names a module's upstreams for its row.
 *
 * @param module - The module.
 * @returns `orders, unified`, the default first.
 */
function upstreamNames(module: ModuleSummary): string {
  return module.upstreams.map((upstream) => upstream.name).join(', ');
}

interface ModuleFiltersProps {
  /** Every graph or upstream name the modules read. */
  graphs: string[];
  /** The ones chosen. */
  chosen: string[];
  onChosenChange: (chosen: string[]) => void;
  text: string;
  onTextChange: (text: string) => void;
}

/** The search box and a chip for each graph, over the list. */
function ModuleFilters({ graphs, chosen, onChosenChange, text, onTextChange }: ModuleFiltersProps) {
  return (
    <div className="flex flex-col gap-2 self-stretch">
      <SearchInput label="Search modules" placeholder="Search modules" value={text} onChangeText={onTextChange} />
      {graphs.length < 2 ? null : (
        // biome-ignore lint/a11y/useSemanticElements: a row of toggle buttons, named as one group.
        <div role="group" aria-label="Filter by graph" className="flex flex-wrap items-center gap-2">
          {graphs.map((name) => (
            <ToggleChip
              key={name}
              size="sm"
              selected={chosen.includes(name)}
              onClick={() => onChosenChange(toggleGraph(chosen, name))}
            >
              {name}
            </ToggleChip>
          ))}
          {chosen.length === 0 ? null : (
            <Button size="xs" variant="ghost" content="Clear" onClick={() => onChosenChange([])} />
          )}
        </div>
      )}
    </div>
  );
}

/** The modules screen: every module, its upstreams, whether it compiles, and its version. */
export function ModulesView() {
  const query = useModules();
  const modules = query.data ?? [];
  const [text, setText] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const graphs = graphNamesOf(modules);
  // A graph no module reads any more (its last one deleted) stops narrowing the list.
  const picked = chosen.filter((name) => graphs.includes(name));
  const shown = modules.filter((module) => matchesFilter(module, { text, graphs: picked }));
  const newButton = (
    <Button size="sm" variant="info" iconSlot={<Plus />} content="New module" linkSlot={<Link to="/modules/new" />} />
  );

  return (
    <PageLayout
      title="Modules"
      description="React components over one or more upstreams each. Place the ones that compile on a page."
      actionSlot={newButton}
      headerContentSlot={
        modules.length === 0 ? undefined : (
          <ModuleFilters
            graphs={graphs}
            chosen={picked}
            onChosenChange={setChosen}
            text={text}
            onTextChange={setText}
          />
        )
      }
      contentSlot={
        <>
          <McpNote />
          <LoadState
            query={query}
            what="your modules"
            count={modules.length}
            emptySlot={
              <EmptyState
                iconSlot={<Blocks />}
                title="No modules yet"
                description="Write one here, starting from an example, or have an agent submit one over MCP."
                actionSlot={newButton}
              />
            }
          />
          {modules.length > 0 && shown.length === 0 ? (
            <EmptyState
              icon={Search}
              title="No module matches"
              description="Try other words, or another graph."
              actionSlot={
                <Button
                  size="sm"
                  variant="outline"
                  content="Clear filters"
                  onClick={() => {
                    setText('');
                    setChosen([]);
                  }}
                />
              }
            />
          ) : null}
          {shown.length === 0 ? null : (
            <List
              label="Modules"
              contentSlot={shown.map((module) => (
                <ListItem
                  key={module.id}
                  title={module.name}
                  description={[upstreamNames(module), module.description].filter((part) => part !== '').join(' · ')}
                  meta={
                    <span className="flex items-center gap-2">
                      <StatusBadge status={module.status} statuses={MODULE_STATUSES} />
                      <span className="text-foreground/60 text-xs">v{module.version}</span>
                    </span>
                  }
                  linkSlot={<Link to="/modules/$id" params={{ id: module.id }} />}
                />
              ))}
            />
          )}
        </>
      }
    />
  );
}
