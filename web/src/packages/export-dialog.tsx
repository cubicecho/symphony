import { useState } from 'react';
import { ComboboxField, InputField, TextareaField, useAppForm } from '@/components/app-form';
import { DialogLayout } from '@/components/dialog-layout';
import { List } from '@/components/list';
import { ListItem } from '@/components/list-item';
import { Section } from '@/components/section';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DownloadButton } from '@/components/ui/download-button';
import { onFormSubmit } from '@/core/forms';
import { messageOf } from '@/lib/error-message';
import { archiveBlobOf, archiveFileName } from './package-plan.ts';
import { useExportChoices, useExportPackage } from './use-packages.ts';

/** A package's name, as the server takes it. */
const PACKAGE_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** What an export made: its name and version for the download, its files, and the archive. */
interface Exported {
  name: string;
  version: string;
  paths: string[];
  archiveBase64: string;
}

/** The export form's fields. */
interface ExportFields {
  name: string;
  version: string;
  description: string;
  /** Module ids. */
  modules: string[];
  /** Page slugs. */
  pages: string[];
  /** Concept ids. */
  concepts: string[];
}

/** The export form as it opens. */
const EMPTY_EXPORT: ExportFields = { name: '', version: '', description: '', modules: [], pages: [], concepts: [] };

interface ExportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Checks a package's name.
 *
 * @param value - What was typed.
 * @returns Why it is refused, or undefined.
 */
function checkName(value: string): string | undefined {
  return PACKAGE_NAME.test(value.trim()) ? undefined : 'Use lowercase letters and digits, joined by dashes.';
}

/**
 * Turns a blank field into one left out.
 *
 * @param value - What was typed.
 * @returns It trimmed, or null when blank.
 */
function optional(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/** Exports modules, pages and concepts built here as a package, and offers its archive as a download. */
export function ExportDialog({ open, onOpenChange }: ExportDialogProps) {
  const choices = useExportChoices(open);
  const exportPackage = useExportPackage();
  const [serverError, setServerError] = useState<string | undefined>(undefined);
  const [exported, setExported] = useState<Exported | null>(null);

  const form = useAppForm({
    defaultValues: EMPTY_EXPORT,
    onSubmit: async ({ value }) => {
      setServerError(undefined);
      try {
        const result = await exportPackage.mutateAsync({
          name: value.name.trim(),
          version: optional(value.version),
          description: optional(value.description),
          modules: value.modules,
          pages: value.pages,
          concepts: value.concepts,
        });
        setExported({
          name: result.name,
          version: result.version,
          paths: result.files.map((file) => file.path),
          archiveBase64: result.archiveBase64,
        });
      } catch (error) {
        setServerError(messageOf(error) ?? 'Nothing was exported. Try again.');
      }
    },
  });

  const data = choices.data;
  return (
    <DialogLayout
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title="Export package"
      description="Turns modules, pages and concepts into a package others can install. Each upstream they read becomes a slot."
      wrapperSlot={(parts, { className }) => (
        <form.AppForm>
          <form className={className} onSubmit={onFormSubmit(() => form.handleSubmit())}>
            {parts}
          </form>
        </form.AppForm>
      )}
      contentSlot={
        <div className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-[1fr_10rem]">
            <InputField
              form={form}
              name="name"
              label="Name"
              required
              autoFocus
              autoCapitalize="none"
              spellCheck={false}
              placeholder="orders-kit"
              validators={{ onChange: ({ value }) => checkName(value) }}
            />
            <InputField form={form} name="version" label="Version" spellCheck={false} placeholder="0.1.0" />
          </div>
          <TextareaField form={form} name="description" label="Description" />
          <ComboboxField
            form={form}
            name="modules"
            label="Modules"
            multiple
            placeholder="None"
            options={(data?.modules ?? []).map((module) => ({ value: module.id, label: module.name }))}
          />
          <ComboboxField
            form={form}
            name="pages"
            label="Pages"
            description="The modules on a page are exported with it."
            multiple
            placeholder="None"
            options={(data?.pages ?? []).map((page) => ({ value: page.slug, label: page.title }))}
          />
          <ComboboxField
            form={form}
            name="concepts"
            label="Concepts"
            multiple
            placeholder="None"
            options={(data?.concepts ?? []).map((concept) => ({
              value: concept.id,
              label: concept.name,
              group: concept.graph.name,
            }))}
          />
          {choices.isError ? (
            <Alert
              variant="destructive"
              title="Couldn't list what can be exported"
              description={messageOf(choices.error)}
            />
          ) : null}
          {serverError === undefined ? null : (
            <Alert variant="destructive" title="Not exported" description={serverError} />
          )}
          {exported === null ? null : <ExportedFiles exported={exported} />}
        </div>
      }
      footerActionsSlot={(close) => (
        <>
          <Button variant="outline" onClick={close} content={exported === null ? 'Cancel' : 'Close'} />
          <Button
            type="submit"
            variant="info"
            content="Export"
            loading={exportPackage.isPending}
            loadingLabel="Exporting…"
          />
        </>
      )}
    />
  );
}

/** The files an export wrote, and the archive to download. */
function ExportedFiles({ exported }: { exported: Exported }) {
  const filename = archiveFileName(exported);
  return (
    <Section
      level={3}
      title="Exported"
      description={`${exported.paths.length} files, under ${exported.name}/ in the archive.`}
      actionSlot={
        <DownloadButton
          size="sm"
          variant="info"
          label={`Download ${filename}`}
          filename={filename}
          source={() => archiveBlobOf(exported.archiveBase64)}
        />
      }
      contentSlot={
        <List
          label="Exported files"
          contentSlot={exported.paths.map((path) => (
            <ListItem key={path} title={<span className="font-mono text-sm">{path}</span>} />
          ))}
        />
      }
    />
  );
}
