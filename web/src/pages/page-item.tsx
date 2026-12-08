import { Button } from '@/components/ui/button';
import { Maximize2 } from '@/core/app-icons';
import { ModuleCard } from '@/modules/module-card';
import type { ModuleSearch } from '@/modules/module-url';
import { fullPageLinkOf } from './full-page-link.tsx';
import { ItemMenu } from './item-menu.tsx';
import type { Item, Page } from './use-pages.ts';

interface PageItemProps {
  page: Page;
  item: Item;
  /** Where the item is on its page, from 0. */
  index: number;
  /** Whether the item shows its name and its menu above it. */
  isEditing: boolean;
  /** The page's search params now, which "Open full page" carries along. */
  search: ModuleSearch;
  /** Told what went wrong when the server refuses an item's action. */
  onProblem: (problem: string) => void;
}

/**
 * The full-page button over an item outside edit mode: in its top corner, shown on hover or focus where there is
 * hover, and always on a touch screen.
 */
const FULL_PAGE_BUTTON_CLASS =
  'absolute top-2 right-2 z-10 motion-safe:transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100';

/**
 * One placed module as a page draws it, in a grid cell or a tab: its name and menu in edit mode, otherwise a
 * full-page button over it. The caller's container is `group relative`, which the button places and shows itself by.
 */
export function PageItem({ page, item, index, isEditing, search, onProblem }: PageItemProps) {
  return (
    <>
      {isEditing ? (
        <div className="flex min-w-0 items-center justify-between gap-2 rounded-md border border-foreground/10 border-dashed px-2 py-1">
          <span className="truncate text-foreground/60 text-sm">{item.module.name}</span>
          <ItemMenu page={page} item={item} index={index} onProblem={onProblem} />
        </div>
      ) : (
        <Button
          variant="outline"
          size="icon-xs"
          aria-label={`Open ${item.module.name} full page`}
          hint="Open full page"
          className={FULL_PAGE_BUTTON_CLASS}
          iconSlot={<Maximize2 />}
          linkSlot={fullPageLinkOf(page.slug, item.id, search)}
        />
      )}
      <ModuleCard module={item.module} itemId={item.id} />
    </>
  );
}
