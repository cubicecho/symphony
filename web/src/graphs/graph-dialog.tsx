import { useState } from 'react';
import { ComboboxField, InputField, useAppForm } from '@/components/app-form';
import { DialogLayout } from '@/components/dialog-layout';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { onFormSubmit } from '@/core/forms';
import { messageOf } from '@/lib/error-message';
import { useUpstreams } from '@/upstreams/use-upstreams';
import { type Graph, useAddGraph, useUpdateGraph } from './use-graphs.ts';

/** A graph's name, as the server takes it. */
const GRAPH_NAME = /^[a-z][a-z0-9-]*$/;

interface GraphDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The graph to edit. Left out, the dialog adds one. */
  graph?: Graph | undefined;
}

/**
 * Checks a graph's name.
 *
 * @param value - What was typed.
 * @returns Why it is refused, or undefined.
 */
function checkName(value: string): string | undefined {
  return GRAPH_NAME.test(value.trim())
    ? undefined
    : 'Use lowercase letters, digits and dashes, starting with a letter.';
}

/** Adds a graph, or changes one's name and upstreams. */
export function GraphDialog({ open, onOpenChange, graph }: GraphDialogProps) {
  const addGraph = useAddGraph();
  const updateGraph = useUpdateGraph();
  const upstreams = useUpstreams();
  const [serverError, setServerError] = useState<string | undefined>(undefined);
  const isEdit = graph !== undefined;

  const form = useAppForm({
    defaultValues: {
      name: graph?.name ?? '',
      upstreamIds: graph?.upstreams.map((upstream) => upstream.id) ?? [],
    },
    onSubmit: async ({ value }) => {
      setServerError(undefined);
      const input = { name: value.name.trim(), upstreamIds: value.upstreamIds };
      try {
        if (isEdit) {
          await updateGraph.mutateAsync({ id: graph.id, input });
        } else {
          await addGraph.mutateAsync(input);
        }
        onOpenChange(false);
      } catch (error) {
        setServerError(messageOf(error) ?? 'The graph was not saved. Try again.');
      }
    },
  });

  return (
    <DialogLayout
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={isEdit ? `Edit ${graph.name}` : 'Add graph'}
      description={isEdit ? undefined : 'A group of upstreams that share concepts, composed into one API.'}
      hasUnsavedChanges={() => form.state.isDefaultValue === false}
      wrapperSlot={(parts, { className }) => (
        <form.AppForm>
          <form className={className} onSubmit={onFormSubmit(() => form.handleSubmit())}>
            {parts}
          </form>
        </form.AppForm>
      )}
      contentSlot={
        <div className="grid gap-4">
          <InputField
            form={form}
            name="name"
            label="Name"
            description={
              isEdit
                ? 'Renaming moves its endpoint. Modules that name it in gql.from need the new name.'
                : 'Modules use it by this name, and its endpoint has it.'
            }
            required
            autoFocus
            autoCapitalize="none"
            spellCheck={false}
            placeholder="work"
            validators={{ onChange: ({ value }) => checkName(value) }}
          />
          <ComboboxField
            form={form}
            name="upstreamIds"
            label="Upstreams"
            description="An upstream may be in several graphs. Once it is in one, the unified API reads it through its graphs instead of directly."
            multiple
            placeholder="None"
            options={(upstreams.data ?? [])
              .filter((upstream) => upstream.builtIn === false)
              .map((upstream) => ({ value: upstream.id, label: upstream.name }))}
          />
          {serverError === undefined ? null : (
            <Alert variant="destructive" title="Not saved" description={serverError} />
          )}
        </div>
      }
      footerActionsSlot={(close) => (
        <>
          <Button variant="outline" onClick={close} content="Cancel" />
          <form.SubmitButton
            variant={isEdit ? undefined : 'info'}
            isEdit={isEdit}
            requireChanges={isEdit}
            createLabel="Add graph"
            loadingLabel={isEdit ? undefined : 'Adding…'}
          />
        </>
      )}
    />
  );
}
