import { useState } from 'react';
import { EmptyState } from '@/components/empty-state';
import { List } from '@/components/list';
import { ListItem } from '@/components/list-item';
import { LoadState } from '@/components/load-state';
import { PageLayout } from '@/components/page-layout';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Download, Ellipsis, Plus, RefreshCw, Trash2 } from '@/components/ui/icons';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/menu';
import { Package as PackageIcon } from '@/core/app-icons';
import { ProblemAlert } from '@/core/problem-alert';
import { formatDateTime } from '@/lib/format';
import { ExportDialog } from './export-dialog.tsx';
import { boundUpstreamText, refusalOf, shortCommit, slotsMissingUpstream } from './package-plan.ts';
import { PackagePlanDialog } from './package-plan-dialog.tsx';
import { type Package, usePackages, useUninstallPackage } from './use-packages.ts';

/** Which dialog the screen has open, fresh each time by its session. */
type OpenDialog =
  | { kind: 'install'; session: number }
  | { kind: 'update'; installed: Package; session: number }
  | { kind: 'export'; session: number }
  | null;

/** The packages screen: what is installed and where from, installing, updating and removing packages, and exporting one. */
export function PackagesView() {
  const query = usePackages();
  const packages = query.data ?? [];
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const [sessions, setSessions] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);

  /**
   * Opens a dialog with a fresh form.
   *
   * @param next - Which one, without its session.
   */
  const openDialog = (next: { kind: 'install' } | { kind: 'update'; installed: Package } | { kind: 'export' }) => {
    setSessions(sessions + 1);
    setDialog({ ...next, session: sessions + 1 });
  };

  /**
   * Closes whichever dialog is open, when it says it closed.
   *
   * @param isOpen - What the dialog asked for.
   */
  const onDialogOpenChange = (isOpen: boolean): void => {
    if (isOpen === false) {
      setDialog(null);
    }
  };

  const installButton = (
    <Button
      variant="info"
      iconSlot={<Plus />}
      content="Install package"
      onClick={() => openDialog({ kind: 'install' })}
    />
  );
  return (
    <>
      <PageLayout
        title="Packages"
        description="Modules, pages and concepts installed together from a git repository, bound to your own upstreams."
        actionSlot={
          <>
            <Button
              size="sm"
              variant="outline"
              iconSlot={<Download />}
              content="Export"
              onClick={() => openDialog({ kind: 'export' })}
            />
            <Button
              size="sm"
              variant="info"
              iconSlot={<Plus />}
              content="Install package"
              onClick={() => openDialog({ kind: 'install' })}
            />
          </>
        }
        contentSlot={
          <>
            <ProblemAlert problem={problem} onDismiss={() => setProblem(null)} />
            <LoadState
              query={query}
              what="your packages"
              count={packages.length}
              emptySlot={
                <EmptyState
                  iconSlot={<PackageIcon />}
                  title="No packages yet"
                  description="Install one to get modules and pages over upstreams you already have, or export what you built here as one."
                  actionSlot={installButton}
                />
              }
            />
            {packages.length === 0 ? null : (
              <List
                label="Packages"
                contentSlot={packages.map((installed) => (
                  <PackageRow
                    key={installed.id}
                    installed={installed}
                    onUpdate={() => openDialog({ kind: 'update', installed })}
                    onProblem={setProblem}
                  />
                ))}
              />
            )}
          </>
        }
      />
      {dialog?.kind === 'install' ? (
        <PackagePlanDialog key={dialog.session} open onOpenChange={onDialogOpenChange} />
      ) : null}
      {dialog?.kind === 'update' ? (
        <PackagePlanDialog
          key={dialog.session}
          open
          onOpenChange={onDialogOpenChange}
          updating={dialog.installed.name}
        />
      ) : null}
      {dialog?.kind === 'export' ? <ExportDialog key={dialog.session} open onOpenChange={onDialogOpenChange} /> : null}
    </>
  );
}

interface PackageRowProps {
  installed: Package;
  onUpdate: () => void;
  /** Told what went wrong when an uninstall fails. */
  onProblem: (problem: string) => void;
}

/** One installed package: its version and source, its slots' upstreams, when it changed, Update, and Uninstall. */
function PackageRow({ installed, onUpdate, onProblem }: PackageRowProps) {
  const uninstallPackage = useUninstallPackage();
  const [isConfirmingUninstall, setIsConfirmingUninstall] = useState(false);
  const commit = shortCommit(installed.commit);
  const missingSlots = slotsMissingUpstream(installed.bindings);

  /** Removes the package, and says so when the server refuses. */
  const uninstall = (): void => {
    uninstallPackage.mutate(installed.name, {
      onError: (error) => onProblem(`Couldn't uninstall ${installed.name}. ${refusalOf(error).join(' ')}`),
    });
  };

  return (
    <>
      <ListItem
        title={
          <>
            {installed.name} <span className="font-normal text-foreground/60">{installed.version}</span>
          </>
        }
        description={
          <>
            <span className="block break-all">
              {installed.source}
              {installed.ref === null ? null : ` @ ${installed.ref}`}
              {commit === null ? null : <span className="font-mono"> ({commit})</span>}
            </span>
            {installed.bindings.length === 0 ? null : (
              <span className="mt-1 flex flex-wrap gap-1">
                {installed.bindings.map((binding) => (
                  <Badge key={binding.slot} variant={binding.upstream === null ? 'destructive-soft' : 'secondary'}>
                    <span className="font-mono">{binding.slot}</span> → {boundUpstreamText(binding)}
                  </Badge>
                ))}
              </span>
            )}
            <span className="mt-1 block text-foreground/60 text-xs">
              Installed {formatDateTime(installed.installedAt)}
              {installed.updatedAt === installed.installedAt
                ? null
                : `, updated ${formatDateTime(installed.updatedAt)}`}
            </span>
          </>
        }
        meta={
          missingSlots.length === 0 ? undefined : (
            <Badge variant="warning-soft">Upstream missing for {missingSlots.join(', ')}</Badge>
          )
        }
        actionSlot={
          <>
            <Button size="sm" variant="outline" iconSlot={<RefreshCw />} content="Update" onClick={onUpdate} />
            <Menu>
              <MenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Actions for ${installed.name}`}
                  iconSlot={<Ellipsis />}
                />
              </MenuTrigger>
              <MenuContent align="end">
                <MenuItem
                  iconSlot={<Trash2 />}
                  label="Uninstall"
                  destructive
                  onSelect={() => setIsConfirmingUninstall(true)}
                />
              </MenuContent>
            </Menu>
          </>
        }
      />
      <ConfirmDialog
        open={isConfirmingUninstall}
        onOpenChange={setIsConfirmingUninstall}
        title={`Uninstall ${installed.name}?`}
        description="Every module, page, graph and concept it made is deleted, edits included. The upstreams its slots are bound to stay. This can't be undone."
        confirmLabel="Uninstall package"
        requireText={installed.name}
        onConfirm={uninstall}
      />
    </>
  );
}
