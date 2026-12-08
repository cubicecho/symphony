import { useStore } from '@tanstack/react-form';
import { useState } from 'react';
import { InputField, useAppForm } from '@/components/app-form';
import { DialogLayout } from '@/components/dialog-layout';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Eye } from '@/components/ui/icons';
import { onFormSubmit } from '@/core/forms';
import { messageOf } from '@/lib/error-message';
import { useUpstreams } from '@/upstreams/use-upstreams';
import { bindingInputsOf, canInstall, type PlanRequest, planRequestOf, refusalOf } from './package-plan.ts';
import { Lines, PlanView } from './plan-view.tsx';
import { type Package, useInstallPackage, usePackagePlan, useUpdatePackage } from './use-packages.ts';

interface PackagePlanDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The package to update. Left out, the dialog installs one. */
  installed?: Package | undefined;
}

/**
 * Installs a package, or updates an installed one: previews the plan, lets each slot be bound, and applies it.
 *
 * @remarks
 * An update plans at once, with the package's name as its source; an install waits for a source and Preview.
 */
export function PackagePlanDialog({ open, onOpenChange, installed }: PackagePlanDialogProps) {
  const isUpdate = installed !== undefined;
  const upstreams = useUpstreams();
  const installPackage = useInstallPackage();
  const updatePackage = useUpdatePackage();
  const apply = isUpdate ? updatePackage : installPackage;
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [planned, setPlanned] = useState<PlanRequest | undefined>(
    isUpdate ? planRequestOf({ source: installed.name, ref: '' }, {}) : undefined,
  );
  const [refusal, setRefusal] = useState<string[] | null>(null);
  const plan = usePackagePlan(planned);
  const isPlanning = plan.isFetching || plan.isPlaceholderData;

  const form = useAppForm({
    defaultValues: { source: installed?.name ?? '', ref: '' },
    onSubmit: ({ value }) => {
      setRefusal(null);
      // Another package's slots have other keys, so its choices start empty.
      const isOtherSource = planned?.source !== value.source.trim();
      const kept = isOtherSource ? {} : chosen;
      setChosen(kept);
      setPlanned(planRequestOf(value, kept));
    },
  });
  const typed = useStore(form.store, (state) => state.values);
  const isAllowed = canInstall({ plan: plan.data, planned, wanted: planRequestOf(typed, chosen), isPlanning });

  /**
   * Binds a slot and plans again with the same source and ref.
   *
   * @param slot - The slot's key.
   * @param upstreamId - The upstream chosen for it.
   */
  const bind = (slot: string, upstreamId: string): void => {
    const next = { ...chosen, [slot]: upstreamId };
    setChosen(next);
    setRefusal(null);
    if (planned !== undefined) {
      setPlanned({ ...planned, bindings: bindingInputsOf(next) });
    }
  };

  /** Applies the plan on screen, and says why when the server refuses it. */
  const applyPlan = (): void => {
    if (planned === undefined) {
      return;
    }
    setRefusal(null);
    apply.mutate(planned, {
      onSuccess: () => onOpenChange(false),
      onError: (error) => setRefusal(refusalOf(error)),
    });
  };

  const applyLabel = isUpdate ? 'Update' : 'Install';
  return (
    <DialogLayout
      open={open}
      onOpenChange={onOpenChange}
      size="xl"
      title={isUpdate ? `Update ${installed.name}` : 'Install package'}
      description={
        isUpdate
          ? `Fetches ${installed.source} again and shows what changes before anything is written.`
          : 'Fetches a package and shows what it would add before anything is written.'
      }
      wrapperSlot={(parts, { className }) => (
        <form.AppForm>
          <form className={className} onSubmit={onFormSubmit(() => form.handleSubmit())}>
            {parts}
          </form>
        </form.AppForm>
      )}
      contentSlot={
        <div className="grid gap-4">
          <Alert
            variant="warning"
            title="Install only from sources you trust"
            description="A package's modules run in this page with full access, for everyone who opens Symphony: they can read and change anything your upstreams allow."
          />
          <div className="grid items-end gap-3 sm:grid-cols-[1fr_12rem_auto]">
            {isUpdate ? (
              <p className="break-all text-foreground/60 text-sm">
                From {installed.source}
                {installed.ref === null ? null : ` @ ${installed.ref}`}
              </p>
            ) : (
              <InputField
                form={form}
                name="source"
                label="Source"
                description="A github.com URL, github:owner/repo/path@ref, or file:/dir on the server."
                required
                autoFocus
                autoCapitalize="none"
                spellCheck={false}
                placeholder="github:owner/repo/path@v1.0.0"
              />
            )}
            <InputField
              form={form}
              name="ref"
              label="Ref"
              description={isUpdate ? 'Blank keeps the installed ref.' : 'Blank takes the one in the source.'}
              autoCapitalize="none"
              spellCheck={false}
              placeholder={isUpdate ? (installed.ref ?? 'main') : 'main'}
            />
            <Button
              type="submit"
              variant="outline"
              iconSlot={<Eye />}
              content="Preview"
              disabled={typed.source.trim() === ''}
              loading={plan.isFetching}
              loadingLabel="Planning…"
            />
          </div>
          {plan.isError ? (
            <Alert variant="destructive" title="Couldn't plan it" description={messageOf(plan.error)} />
          ) : null}
          {plan.data === undefined ? null : (
            <PlanView
              plan={plan.data}
              upstreams={(upstreams.data ?? []).filter((upstream) => upstream.builtIn === false)}
              onBind={bind}
              isPlanning={isPlanning}
            />
          )}
          {refusal === null ? null : (
            <Alert
              variant="destructive"
              title={isUpdate ? 'Not updated' : 'Not installed'}
              description={<Lines lines={refusal} />}
            />
          )}
        </div>
      }
      footerActionsSlot={(close) => (
        <>
          <Button variant="outline" onClick={close} content="Cancel" />
          <Button
            variant="info"
            content={applyLabel}
            disabled={isAllowed === false}
            hint={isAllowed ? undefined : 'Preview a plan with no problems first.'}
            loading={apply.isPending}
            loadingLabel={isUpdate ? 'Updating…' : 'Installing…'}
            onClick={applyPlan}
          />
        </>
      )}
    />
  );
}
