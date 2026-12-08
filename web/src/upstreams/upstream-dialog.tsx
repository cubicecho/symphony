import { useStore } from '@tanstack/react-form';
import { useState } from 'react';
import type { HeaderInput, UpstreamKind } from '@/__generated__/graphql';
import { CheckboxField, InputField, SelectField, useAppForm } from '@/components/app-form';
import { DialogLayout } from '@/components/dialog-layout';
import { FieldRow } from '@/components/field-row';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Plus, Trash2 } from '@/components/ui/icons';
import { onFormSubmit } from '@/core/forms';
import { messageOf } from '@/lib/error-message';
import { SecretKeyAlert } from './secret-key-alert.tsx';
import type { UpstreamPrefill } from './upstream-prefill.ts';
import {
  type DiscoveredUpstream,
  type Upstream,
  useAddDiscoveredUpstream,
  useAddUpstream,
  useUpdateUpstream,
} from './use-upstreams.ts';

/** The schemes an upstream's URL may use. */
const WEB_PROTOCOLS = ['http:', 'https:'];
/** A header value that names a server environment variable instead of holding the secret. */
// biome-ignore lint/suspicious/noTemplateCurlyInString: the server's reference syntax, shown as typed.
const ENV_REFERENCE_EXAMPLE = '${env:SYMPHONY_UPSTREAM_SHOP_TOKEN}';
/** The longest upstream name the server takes. */
const MAX_NAME_CHARS = 60;
/** The kind an upstream is unless it says otherwise. */
const GRAPHQL_KIND: UpstreamKind = 'GRAPHQL';
/** The kind of a REST API described by an OpenAPI document. */
const OPENAPI_KIND: UpstreamKind = 'OPENAPI';

/** How the form describes each kind, and its URL. */
const KIND_TEXT: Readonly<Record<UpstreamKind, { label: string; url: string; example: string }>> = {
  GRAPHQL: { label: 'GraphQL API', url: 'GraphQL endpoint', example: 'https://api.example.com/graphql' },
  OPENAPI: { label: 'REST API with an OpenAPI document', url: 'Base URL', example: 'https://api.example.com' },
};

/** The kinds, as the select lists them. */
const KIND_OPTIONS = [GRAPHQL_KIND, OPENAPI_KIND].map((kind) => ({ value: kind, label: KIND_TEXT[kind].label }));

interface UpstreamDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The upstream to edit. Left out, the dialog adds one. */
  upstream?: Upstream | undefined;
  /** An API found on the LAN to add. Its address is the one it advertises, and can't be changed here. */
  discovered?: DiscoveredUpstream | undefined;
  /** What a new upstream's form opens with, such as a package slot's suggestion. Ignored when editing. */
  prefill?: UpstreamPrefill | undefined;
  /** Told the upstream once it is saved, before the dialog closes. */
  onSaved?: ((saved: Upstream) => void) | undefined;
}

/** One header row as the form holds it. */
interface HeaderDraft {
  name: string;
  /** For a secret already stored, blank keeps it. */
  value: string;
  secret: boolean;
  /** Whether a secret is stored under this row already, which the server never sends back. */
  stored: boolean;
}

/** What the form holds. */
interface UpstreamDraft {
  name: string;
  kind: UpstreamKind;
  url: string;
  /** Where an OpenAPI upstream's document is served; ignored for a GraphQL one. */
  specUrl: string;
  headers: HeaderDraft[];
}

/**
 * Checks an upstream's URL.
 *
 * @param value - What was typed.
 * @param example - A full address of the kind wanted, for the message.
 * @returns Why it is refused, or undefined when it is an http(s) URL.
 */
function checkUrl(value: string, example: string): string | undefined {
  try {
    const url = new URL(value.trim());
    const isWeb = WEB_PROTOCOLS.includes(url.protocol);
    return isWeb ? undefined : 'Use an http:// or https:// address.';
  } catch {
    return `Type the full address, such as ${example}.`;
  }
}

/**
 * The origin (scheme, host and port) of a URL as typed.
 *
 * @param value - What was typed.
 * @returns The origin, or null when it is not a URL yet.
 */
function originOf(value: string): string | null {
  try {
    return new URL(value.trim()).origin;
  } catch {
    return null;
  }
}

/**
 * Whether an edit sends the upstream's headers to a server it did not send them to, where the server won't send a
 * saved secret: each must be typed again.
 *
 * @param upstream - The upstream as saved.
 * @param url - Its URL as typed.
 * @param specUrl - Its OpenAPI document's URL as typed, or null for a GraphQL upstream.
 * @returns True when the URL or the document's URL names another origin.
 */
function hasMovedServer(upstream: Upstream, url: string, specUrl: string | null): boolean {
  const before = [upstream.url, upstream.specUrl ?? upstream.url].map(originOf);
  const after = [url, specUrl ?? url].map(originOf);
  return after.some((origin) => origin !== null && before.includes(origin) === false);
}

/**
 * What a header's value box says while it is empty.
 *
 * @param header - The row.
 * @param hasMoved - Whether the upstream now points at another server, so a saved secret must be typed again.
 * @returns A hint for a secret, stored or not, and an example otherwise.
 */
function secretPlaceholder(header: HeaderDraft, hasMoved: boolean): string {
  if (header.stored && hasMoved) {
    return 'Type it again: the address is on another server.';
  }
  if (header.stored) {
    return 'Saved. Type a new value to replace it.';
  }
  return header.secret ? 'Bearer dh_…' : `Bearer ${ENV_REFERENCE_EXAMPLE}`;
}

/**
 * A name the server takes, made from what a found API calls itself.
 *
 * @param found - The found API.
 * @returns Its title, or the last part of its service name, with what a name can't hold turned into dashes.
 */
function suggestedName(found: DiscoveredUpstream): string {
  const base = found.title ?? found.serviceName.split('/').at(-1) ?? found.serviceName;
  return base
    .replace(/[^A-Za-z0-9 _.-]+/g, '-')
    .replace(/^[^A-Za-z0-9]+/, '')
    .slice(0, MAX_NAME_CHARS)
    .trim();
}

/**
 * Checks that every header a found API requires has a value.
 *
 * @param headers - The rows as typed.
 * @param required - The header names the API asks for.
 * @returns Why it is refused, or undefined.
 */
function checkRequiredHeaders(headers: HeaderInput[], required: readonly string[]): string | undefined {
  const given = new Set(
    headers.filter((header) => (header.value ?? '').trim() !== '').map((header) => header.name.trim()),
  );
  const missing = required.filter((name) => given.has(name) === false);
  return missing.length === 0 ? undefined : `This API needs a value for ${missing.join(', ')}.`;
}

/**
 * Drops the header rows left wholly blank and trims the rest. A stored secret left blank is kept: the server keeps
 * its value.
 *
 * @param headers - The rows as typed.
 * @returns What the API takes.
 */
function cleanHeaders(headers: HeaderDraft[]): HeaderInput[] {
  return headers
    .filter((header) => header.name.trim() !== '' || header.value.trim() !== '' || header.stored)
    .map((header) => ({ name: header.name.trim(), value: header.value.trim(), secret: header.secret }));
}

/**
 * A blank header row.
 *
 * @param name - Its name, if known.
 * @returns The row.
 */
function blankHeader(name = ''): HeaderDraft {
  return { name, value: '', secret: false, stored: false };
}

/**
 * What the form starts with.
 *
 * @param upstream - The upstream being edited, if any.
 * @param discovered - The found API being added, if any.
 * @param prefill - The values a new upstream opens with, if any.
 * @returns The draft.
 */
function draftOf(
  upstream: Upstream | undefined,
  discovered: DiscoveredUpstream | undefined,
  prefill: UpstreamPrefill | undefined,
): UpstreamDraft {
  if (prefill !== undefined && upstream === undefined && discovered === undefined) {
    return {
      name: prefill.name,
      kind: prefill.kind,
      url: prefill.url,
      specUrl: '',
      headers: prefill.headers.map((name) => ({ ...blankHeader(name), secret: true })),
    };
  }
  if (discovered) {
    return {
      name: suggestedName(discovered),
      kind: GRAPHQL_KIND,
      url: discovered.url,
      specUrl: '',
      headers: discovered.requiredHeaders.map((name) => blankHeader(name)),
    };
  }
  return {
    name: upstream?.name ?? '',
    kind: upstream?.kind ?? GRAPHQL_KIND,
    url: upstream?.url ?? '',
    specUrl: upstream?.specUrl ?? '',
    headers:
      upstream?.headers.map(({ name, value, secret, valueSet }) => ({
        name,
        value,
        secret,
        stored: secret && valueSet,
      })) ?? [],
  };
}

/**
 * The dialog's title and the line under it.
 *
 * @param upstream - The upstream being edited, if any.
 * @param discovered - The found API being added, if any.
 * @returns Both; the description is undefined when editing.
 */
function headingOf(
  upstream: Upstream | undefined,
  discovered: DiscoveredUpstream | undefined,
): { title: string; description: string | undefined } {
  if (discovered) {
    return {
      title: `Add ${discovered.title ?? discovered.serviceName}`,
      description: `Found on the network, advertised by ${discovered.host}. If its address changes, the upstream follows it.`,
    };
  }
  if (upstream) {
    return { title: `Edit ${upstream.name}`, description: undefined };
  }
  return {
    title: 'Add upstream',
    description:
      'An API for modules to read: GraphQL, which Symphony introspects, or REST, which it serves as GraphQL from its OpenAPI document.',
  };
}

/** Adds an upstream (typed in, or found on the LAN), or changes one's name, address and headers. */
export function UpstreamDialog({ open, onOpenChange, upstream, discovered, prefill, onSaved }: UpstreamDialogProps) {
  const addUpstream = useAddUpstream();
  const addDiscovered = useAddDiscoveredUpstream();
  const updateUpstream = useUpdateUpstream();
  const [serverError, setServerError] = useState<string | undefined>(undefined);
  const isEdit = upstream !== undefined;
  const isDiscovered = discovered !== undefined;

  const defaultValues = draftOf(upstream, discovered, prefill);
  const heading = headingOf(upstream, discovered);
  const form = useAppForm({
    defaultValues,
    onSubmit: async ({ value }) => {
      setServerError(undefined);
      const isOpenAPI = value.kind === OPENAPI_KIND;
      const fields = {
        name: value.name.trim(),
        kind: value.kind,
        url: value.url.trim(),
        specUrl: isOpenAPI ? value.specUrl.trim() : null,
        headers: cleanHeaders(value.headers),
      };
      const headerProblem = isDiscovered ? checkRequiredHeaders(fields.headers, discovered.requiredHeaders) : undefined;
      if (headerProblem !== undefined) {
        setServerError(headerProblem);
        return;
      }
      try {
        let saved: Upstream;
        if (isDiscovered) {
          saved = await addDiscovered.mutateAsync({ key: discovered.key, name: fields.name, headers: fields.headers });
        } else if (isEdit) {
          saved = await updateUpstream.mutateAsync({ id: upstream.id, ...fields });
        } else {
          saved = await addUpstream.mutateAsync(fields);
        }
        onSaved?.(saved);
        onOpenChange(false);
      } catch (error) {
        setServerError(messageOf(error) ?? 'The upstream was not saved. Try again.');
      }
    },
  });

  const kind = useStore(form.store, (state) => state.values.kind);
  const kindText = KIND_TEXT[kind];
  const hasSecretHeader = useStore(form.store, (state) => state.values.headers.some((header) => header.secret));
  const url = useStore(form.store, (state) => state.values.url);
  const specUrl = useStore(form.store, (state) => state.values.specUrl);
  const hasStoredSecret = useStore(form.store, (state) => state.values.headers.some((header) => header.stored));
  const hasMoved = isEdit && hasMovedServer(upstream, url, kind === OPENAPI_KIND ? specUrl : null);
  const isSecretToRetype = hasMoved && hasStoredSecret;

  return (
    <DialogLayout
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={heading.title}
      description={heading.description}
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
            required
            autoFocus
            placeholder="Shop"
            validators={{ onChange: ({ value }) => (value.trim() === '' ? 'Give the upstream a name.' : undefined) }}
          />
          <SelectField form={form} name="kind" label="Kind" required disabled={isDiscovered} options={KIND_OPTIONS} />
          <InputField
            form={form}
            name="url"
            label={kindText.url}
            required
            disabled={isDiscovered}
            description={isDiscovered ? 'The address this API advertises.' : undefined}
            type="url"
            autoCapitalize="none"
            spellCheck={false}
            placeholder={kindText.example}
            validators={{ onChange: ({ value }) => checkUrl(value, kindText.example) }}
          />
          {kind === OPENAPI_KIND ? (
            <InputField
              form={form}
              name="specUrl"
              label="OpenAPI document"
              required
              description="Where the API serves its OpenAPI 3 document. Its headers below are sent when fetching it too."
              type="url"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="https://api.example.com/openapi.json"
              validators={{
                onChange: ({ value, fieldApi }) =>
                  fieldApi.form.getFieldValue('kind') === OPENAPI_KIND
                    ? checkUrl(value, 'https://api.example.com/openapi.json')
                    : undefined,
              }}
            />
          ) : null}
          <form.Field name="headers" mode="array">
            {(headersField) => (
              <fieldset className="grid gap-3">
                <legend className="font-medium text-foreground text-sm">Headers</legend>
                <p className="text-foreground/60 text-sm">
                  Sent with every request to this upstream, from the server only. Mark a token or key{' '}
                  <span className="font-medium">Secret</span>: it is encrypted before it is stored and never shown
                  again. A value may also be a reference such as{' '}
                  <code className="font-mono">{ENV_REFERENCE_EXAMPLE}</code>, read from the server’s environment.
                </p>
                {isSecretToRetype ? (
                  <Alert
                    variant="warning"
                    title="Type the saved secrets again"
                    description="The new address is on another server. Saved secrets are only sent to the server they were saved for, so this upstream can't be saved until each one is typed again."
                  />
                ) : null}
                {headersField.state.value.map((header, index) => (
                  <div
                    // Rows have no id of their own; the index is what the form addresses them by.
                    // biome-ignore lint/suspicious/noArrayIndexKey: the form names each row by its place.
                    key={index}
                    className="flex items-end gap-2"
                  >
                    <FieldRow
                      className="min-w-0 flex-1"
                      contentSlot={
                        <>
                          <InputField
                            form={form}
                            name={`headers[${index}].name`}
                            label="Header"
                            placeholder="Authorization"
                            autoCapitalize="none"
                            spellCheck={false}
                          />
                          <InputField
                            form={form}
                            name={`headers[${index}].value`}
                            label="Value"
                            type={header.secret ? 'password' : 'text'}
                            autoComplete="off"
                            placeholder={secretPlaceholder(header, hasMoved)}
                            autoCapitalize="none"
                            spellCheck={false}
                          />
                        </>
                      }
                    />
                    <CheckboxField form={form} name={`headers[${index}].secret`} label="Secret" className="pb-2" />
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Remove header ${index + 1}`}
                      iconSlot={<Trash2 />}
                      onClick={() => headersField.removeValue(index)}
                    />
                  </div>
                ))}
                {hasSecretHeader ? <SecretKeyAlert /> : null}
                <div>
                  <Button
                    variant="outline"
                    size="sm"
                    iconSlot={<Plus />}
                    content="Add header"
                    onClick={() => headersField.pushValue(blankHeader())}
                  />
                </div>
              </fieldset>
            )}
          </form.Field>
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
            createLabel="Add upstream"
            loadingLabel={isEdit ? undefined : 'Adding…'}
          />
        </>
      )}
    />
  );
}
