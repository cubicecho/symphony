import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Ellipsis, Trash2 } from '@/components/ui/icons';
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from '@/components/ui/menu';
import { LayoutGrid, PanelTop } from '@/core/app-icons';
import { messageOf } from '@/lib/error-message';
import { layoutSaveOf, PAGE_LAYOUT_GRID, PAGE_LAYOUT_TABS } from './page-layouts.ts';
import { HOME_SLUG, type Page, useDeletePage, useSavePage } from './use-pages.ts';

interface PageMenuProps {
  page: Page;
  /** Told what went wrong when the server refuses. */
  onProblem: (problem: string) => void;
}

/** The ⋯ menu in a page's header: its layout, and deleting it, which Home can't be. */
export function PageMenu({ page, onProblem }: PageMenuProps) {
  const navigate = useNavigate();
  const savePage = useSavePage();
  const deletePage = useDeletePage();
  const [isConfirming, setIsConfirming] = useState(false);
  const isHome = page.slug === HOME_SLUG;

  /**
   * Lays the page out as a grid or as tabs, or says why not.
   *
   * @param choice - The chosen row's value: `GRID` or `TABS`.
   */
  const changeLayout = (choice: string): void => {
    savePage.mutate(layoutSaveOf(page, choice), {
      onError: (error) => onProblem(`Couldn't change the layout of ${page.title}. ${messageOf(error) ?? ''}`.trim()),
    });
  };

  /** Deletes the page and goes home, or says why not. */
  const remove = (): void => {
    deletePage.mutate(page.slug, {
      onSuccess: () => void navigate({ to: '/' }),
      onError: (error) => onProblem(`Couldn't delete ${page.title}. ${messageOf(error) ?? ''}`.trim()),
    });
  };

  return (
    <>
      <Menu>
        <MenuTrigger asChild>
          <Button variant="outline" size="icon-sm" aria-label={`Actions for ${page.title}`} iconSlot={<Ellipsis />} />
        </MenuTrigger>
        <MenuContent align="end">
          <MenuRadioGroup aria-label="Layout" value={page.layout} onValueChange={changeLayout}>
            <MenuRadioItem iconSlot={<LayoutGrid />} label="Grid layout" value={PAGE_LAYOUT_GRID} />
            <MenuRadioItem iconSlot={<PanelTop />} label="Tabs layout" value={PAGE_LAYOUT_TABS} />
          </MenuRadioGroup>
          {isHome ? null : (
            <>
              <MenuSeparator />
              <MenuItem iconSlot={<Trash2 />} label="Delete page" destructive onSelect={() => setIsConfirming(true)} />
            </>
          )}
        </MenuContent>
      </Menu>
      <ConfirmDialog
        open={isConfirming}
        onOpenChange={setIsConfirming}
        title={`Delete ${page.title}?`}
        description="The page and its places go. The modules on it are kept, and can be placed elsewhere."
        confirmLabel="Delete page"
        onConfirm={remove}
      />
    </>
  );
}
