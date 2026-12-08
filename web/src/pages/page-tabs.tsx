import { useNavigate, useSearch } from '@tanstack/react-router';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { openTabOf, withOpenTab } from '@/modules/module-url';
import { PageItem } from './page-item.tsx';
import type { Page } from './use-pages.ts';

interface PageTabsProps {
  /** A page with at least one item. */
  page: Page;
  /** Whether the open item shows its name and its menu above it. */
  isEditing: boolean;
  /** Told what went wrong when the server refuses an item's action. */
  onProblem: (problem: string) => void;
}

/**
 * A page's items one at a time: a tab each, named for its module, in the items' order, and the open one drawn at full
 * width. Which one is open is the URL's `tab`, so a link or a reload opens the same one.
 */
export function PageTabs({ page, isEditing, onProblem }: PageTabsProps) {
  const navigate = useNavigate();
  // The open tab, and each module's path, which "Open full page" opens it at.
  const search: Record<string, unknown> = useSearch({ strict: false });
  const openId = openTabOf(
    page.items.map((item) => item.id),
    search,
  );
  // Only the open tab is drawn, so only its module loads and runs.
  const openIndex = page.items.findIndex((item) => item.id === openId);
  const openItem = page.items[openIndex];

  /**
   * Opens a tab, keeping the rest of the URL's search as it is.
   *
   * @param itemId - The item to open.
   */
  const open = (itemId: string): void => {
    void navigate({ to: '.', search: (previous: Record<string, unknown>) => withOpenTab(previous, itemId) });
  };

  return (
    <Tabs value={openId} onValueChange={open} className="w-full">
      <TabsList aria-label={`${page.title} modules`}>
        {page.items.map((item) => (
          <TabsTrigger key={item.id} value={item.id}>
            {item.module.name}
          </TabsTrigger>
        ))}
      </TabsList>
      {openItem === undefined ? null : (
        <TabsContent value={openItem.id} className="group relative flex min-w-0 flex-col gap-2">
          <PageItem
            page={page}
            item={openItem}
            index={openIndex}
            isEditing={isEditing}
            search={search}
            onProblem={onProblem}
          />
        </TabsContent>
      )}
    </Tabs>
  );
}
