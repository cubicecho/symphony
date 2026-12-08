import { useState } from 'react';
import { gql, useMutation, useQuery } from 'symphony';
import { CardLayout } from '@/components/card-layout';
import { Collapsible } from '@/components/collapsible';
import { ConfirmButton } from '@/components/confirm-button';
import { DialogLayout } from '@/components/dialog-layout';
import { EmptyState } from '@/components/empty-state';
import { FieldRow } from '@/components/field-row';
import { FormField } from '@/components/form-field';
import { List } from '@/components/list';
import { ListItem } from '@/components/list-item';
import { LoadState } from '@/components/load-state';
import { PasswordInput } from '@/components/password-input';
import { Section } from '@/components/section';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Ellipsis, KeyRound, LogOut, Pencil, Plus, RefreshCw, Trash2 } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/menu';
import { SegmentedButton, SegmentedGroup } from '@/components/ui/segmented';
import { StatusBadge } from '@/components/ui/status-badge';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';

// mcp-router's servers with their live state.
const SERVERS = gql`
  query McpServers {
    servers(limit: 200, orderBy: { name: { direction: asc, priority: 1 } }) {
      id
      name
      displayName
      description
      enabled
      source
      transport
      env
      idleTimeoutMs
    }
    serverRuntimes(limit: 200) {
      serverId
      state
      lastError
      toolCount
      oauth {
        signedIn
        clientId
        hasClientSecret
      }
    }
  }
`;

const INSTALL = gql`
  mutation McpInstallServer($input: InstallServerInput!) {
    installServer(input: $input) {
      id
      name
    }
  }
`;

const UPDATE = gql`
  mutation McpUpdateServer($id: UUID!, $input: EditServerInput!) {
    updateServer(id: $id, input: $input) {
      id
    }
  }
`;

const DELETE = gql`
  mutation McpDeleteServer($id: UUID!) {
    deleteServer(id: $id) {
      id
    }
  }
`;

const RESTART = gql`
  mutation McpRestartServer($id: UUID!) {
    restartServer(id: $id) {
      serverId
      state
    }
  }
`;

// Asks a remote server, without a token, whether it wants a sign-in; its state turns NEEDS_AUTH when it does.
const CHECK_SIGN_IN = gql`
  mutation McpCheckServerOAuth($id: UUID!) {
    checkServerOAuth(id: $id) {
      serverId
      state
    }
  }
`;

const SIGN_OUT = gql`
  mutation McpSignOutServerOAuth($id: UUID!) {
    signOutServerOAuth(id: $id) {
      serverId
      state
    }
  }
`;

/** How often the list is read again, so a server's live state and last error stay current. */
const REFRESH_SECONDS = 15;
/** Milliseconds in a second. */
const MS_PER_SECOND = 1000;
/** The longest name mcp-router takes. */
const NAME_MAX_CHARS = 64;
/** mcp-router's rule for a server's name. */
const NAME_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;

/** A program mcp-router starts. */
const STDIO = 'stdio';
/** A server reached at an address over streamable HTTP. */
const STREAMABLE_HTTP = 'streamable-http';

/**
 * Where a server comes from: a package, or added by hand as a program or an HTTP address. A server installed from a
 * registry earlier still says so.
 */
const From = { Registry: 'registry', Npm: 'npm', Pypi: 'pypi', Program: 'program', Http: 'http' } as const;
type From = (typeof From)[keyof typeof From];

const FROM_CHOICES: { value: From; label: string }[] = [
  { value: From.Npm, label: 'npm' },
  { value: From.Pypi, label: 'PyPI' },
  { value: From.Program, label: 'Program' },
  { value: From.Http, label: 'HTTP address' },
];

/** What each live state is called, and its badge. */
const STATES = {
  RUNNING: { label: 'Running', variant: 'positive-soft' },
  STARTING: { label: 'Starting', variant: 'warning-soft' },
  STOPPED: { label: 'Stopped', variant: 'outline' },
  NEEDS_AUTH: { label: 'Needs sign-in', variant: 'warning-soft' },
  ERROR: { label: 'Failed', variant: 'destructive-soft' },
} as const;

type RuntimeState = keyof typeof STATES;

interface Server {
  id: string;
  name: string;
  displayName: string | null;
  description: string | null;
  enabled: boolean;
  source: unknown;
  transport: unknown;
  env: unknown;
  idleTimeoutMs: number | null;
}

interface Runtime {
  serverId: string;
  state: RuntimeState;
  lastError: string | null;
  toolCount: number | null;
  oauth: { signedIn: boolean; clientId: string | null; hasClientSecret: boolean } | null;
}

interface ServersData {
  servers: Server[];
  serverRuntimes: Runtime[];
}

/** How mcp-router reaches a server, read from its `transport`. */
type Transport =
  | { type: typeof STDIO; command: string; args: string[]; cwd: string }
  | { type: typeof STREAMABLE_HTTP; url: string; headers: Record<string, string> };

/**
 * One name and value row of an env or header list. A stored row's value is never shown: it is blank, and left blank it
 * keeps what mcp-router holds.
 */
interface Pair {
  id: number;
  key: string;
  value: string;
  isStored: boolean;
}

let lastPairId = 0;

/**
 * Makes a row for an env or header list.
 *
 * @param key - Its name.
 * @param value - Its value; blank for a stored one.
 * @param isStored - Whether mcp-router already holds a value for it.
 * @returns The row, with an id of its own for React.
 */
function pairOf(key: string, value: string, isStored: boolean): Pair {
  lastPairId += 1;
  return { id: lastPairId, key, value, isStored };
}

/**
 * Reads a JSON value as an object.
 *
 * @param value - Anything.
 * @returns It when it is a plain object; otherwise an empty one.
 */
function recordOf(value: unknown): Record<string, unknown> {
  const isRecord = typeof value === 'object' && value !== null && Array.isArray(value) === false;
  return isRecord ? (value as Record<string, unknown>) : {};
}

/**
 * Reads a JSON value as a string.
 *
 * @param value - Anything.
 * @returns It when it is a string; otherwise undefined.
 */
function textOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/**
 * Reads a JSON object of strings, dropping anything else.
 *
 * @param value - Anything.
 * @returns Its string members.
 */
function stringsOf(value: unknown): Record<string, string> {
  return Object.fromEntries(Object.entries(recordOf(value)).filter(([, one]) => typeof one === 'string')) as Record<
    string,
    string
  >;
}

/**
 * Reads a server's `transport`.
 *
 * @param value - The `transport` field.
 * @returns How it is reached; anything that isn't streamable HTTP reads as a program.
 */
function transportOf(value: unknown): Transport {
  const transport = recordOf(value);
  if (transport.type === STREAMABLE_HTTP) {
    return { type: STREAMABLE_HTTP, url: textOf(transport.url) ?? '', headers: stringsOf(transport.headers) };
  }
  const args = Array.isArray(transport.args) ? transport.args.filter((arg) => typeof arg === 'string') : [];
  return { type: STDIO, command: textOf(transport.command) ?? '', args, cwd: textOf(transport.cwd) ?? '' };
}

/**
 * Says where a server came from, in a few words.
 *
 * @param value - The `source` field.
 * @returns Such as "npm: @scope/pkg@1.2.0" or "Added by hand".
 */
function describeSource(value: unknown): string {
  const source = recordOf(value);
  const version = textOf(source.version);
  const at = version === undefined ? '' : `@${version}`;
  if (source.type === From.Registry) {
    return `${textOf(source.registry) ?? 'registry'}: ${textOf(source.serverName) ?? ''}${at}`;
  }
  if (source.type === From.Npm) {
    return `npm: ${textOf(source.package) ?? ''}${at}`;
  }
  if (source.type === From.Pypi) {
    return `PyPI: ${textOf(source.package) ?? ''}${at}`;
  }
  return 'Added by hand';
}

/**
 * Says how a server is reached, in a line.
 *
 * @param transport - Its transport.
 * @returns The program it runs, or the address it is called at.
 */
function describeTransport(transport: Transport): string {
  if (transport.type === STREAMABLE_HTTP) {
    return transport.url;
  }
  return [transport.command, ...transport.args]
    .map((part) => (/\s/.test(part) ? JSON.stringify(part) : part))
    .join(' ');
}

/**
 * Reads arguments typed one per line.
 *
 * @param text - The text.
 * @returns The lines, each trimmed, blank ones dropped.
 */
function argsFromLines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

/**
 * Checks a server's name as mcp-router will.
 *
 * @param name - The name, trimmed.
 * @returns What is wrong with it, or null.
 */
function nameError(name: string): string | null {
  if (name.length > NAME_MAX_CHARS) {
    return `At most ${NAME_MAX_CHARS} characters.`;
  }
  const isValid = NAME_PATTERN.test(name);
  return isValid ? null : 'Lowercase letters, digits, dots, dashes and underscores, starting with a letter or digit.';
}

/**
 * Builds the record mcp-router stores from a list's rows. A stored row left blank keeps the stored value, a new row
 * left blank is dropped, and a row taken out is gone.
 *
 * @param pairs - The rows.
 * @param stored - What mcp-router holds now.
 * @returns The record.
 */
function recordFromPairs(pairs: Pair[], stored: Record<string, string>): Record<string, string> {
  const entries = pairs
    .map((pair): [string, string | undefined] => {
      const key = pair.key.trim();
      const isKept = pair.isStored && pair.value === '';
      return [key, isKept ? stored[key] : pair.value];
    })
    .filter((entry): entry is [string, string] => entry[0] !== '' && entry[1] !== undefined && entry[1] !== '');
  return Object.fromEntries(entries);
}

/**
 * Lets a row's action fail quietly: the row shows its mutation's error.
 *
 * @param running - The action.
 */
function settle(running: Promise<unknown>): void {
  running.catch(() => undefined);
}

/**
 * Reads a thrown value as a line for the form.
 *
 * @param thrown - What was thrown.
 * @returns Its message.
 */
function messageOf(thrown: unknown): string {
  return thrown instanceof Error ? thrown.message : String(thrown);
}

/**
 * Name and value rows to edit: env vars or headers. Values are typed in password boxes, and a stored one is never
 * shown: left blank it keeps what mcp-router holds.
 *
 * @param props - The list's label and hint, what each column is called, the rows, and what to do on a change.
 * @returns The field.
 */
function PairsField({
  label,
  description,
  keyLabel,
  addLabel,
  pairs,
  onPairsChange,
}: {
  label: string;
  description: string;
  keyLabel: string;
  addLabel: string;
  pairs: Pair[];
  onPairsChange: (pairs: Pair[]) => void;
}) {
  const change = (id: number, patch: Partial<Pair>) =>
    onPairsChange(pairs.map((pair) => (pair.id === id ? { ...pair, ...patch } : pair)));
  return (
    <Section
      level={3}
      title={label}
      description={description}
      actionSlot={
        <Button
          variant="outline"
          size="xs"
          content={addLabel}
          onClick={() => onPairsChange([...pairs, pairOf('', '', false)])}
        />
      }
      contentSlot={
        <div className="flex flex-col gap-2">
          {pairs.length === 0 ? <EmptyState compact title={`No ${label.toLowerCase()}.`} /> : null}
          {pairs.map((pair) => (
            <div key={pair.id} className="flex items-center gap-2">
              <Input
                aria-label={keyLabel}
                placeholder={keyLabel}
                className="font-mono"
                autoComplete="off"
                readOnly={pair.isStored}
                value={pair.key}
                onChangeText={(key) => change(pair.id, { key })}
              />
              <PasswordInput
                aria-label={`${pair.key || keyLabel} value`}
                showLabel={`Show ${pair.key || 'value'}`}
                hideLabel={`Hide ${pair.key || 'value'}`}
                autoComplete="new-password"
                placeholder={pair.isStored ? 'Stored. Leave blank to keep it.' : 'Value'}
                value={pair.value}
                onChangeText={(value) => change(pair.id, { value })}
              />
              <Button
                variant="outline"
                size="xs"
                content="Remove"
                aria-label={`Remove ${pair.key || 'this row'}`}
                onClick={() => onPairsChange(pairs.filter((one) => one.id !== pair.id))}
              />
            </div>
          ))}
        </div>
      }
    />
  );
}

/**
 * An OAuth client typed in for a remote server whose login only takes known clients.
 *
 * @param props - The client id and secret typed, whether a secret is stored, and what to do on a change.
 * @returns The fold-out.
 */
function OAuthClientFields({
  clientId,
  clientSecret,
  hasStoredSecret,
  defaultOpen,
  description,
  onClientIdChange,
  onClientSecretChange,
}: {
  clientId: string;
  clientSecret: string;
  hasStoredSecret: boolean;
  defaultOpen: boolean;
  description: string;
  onClientIdChange: (value: string) => void;
  onClientSecretChange: (value: string) => void;
}) {
  return (
    <Collapsible
      title="OAuth client"
      description={description}
      defaultOpen={defaultOpen}
      contentClassName="flex flex-col gap-3 pt-2"
      contentSlot={
        <>
          <FormField
            label="Client ID"
            controlSlot={(props) => (
              <Input {...props} autoComplete="off" value={clientId} onChangeText={onClientIdChange} />
            )}
          />
          <FormField
            label="Client secret"
            controlSlot={(props) => (
              <PasswordInput
                {...props}
                showLabel="Show client secret"
                hideLabel="Hide client secret"
                autoComplete="new-password"
                placeholder={hasStoredSecret ? 'Stored. Leave blank to keep it.' : 'None'}
                value={clientSecret}
                onChangeText={onClientSecretChange}
              />
            )}
          />
        </>
      }
    />
  );
}

/**
 * Installs a server from npm or PyPI, or adds a program or an HTTP address by hand. A new HTTP server is asked whether
 * it wants a sign-in, so its row shows it.
 *
 * @param props - What to do when done.
 * @returns The dialog.
 */
function InstallForm({ onDone }: { onDone: () => void }) {
  const [from, setFrom] = useState<From>(From.Npm);
  const [pkg, setPkg] = useState('');
  const [version, setVersion] = useState('');
  const [command, setCommand] = useState('');
  const [args, setArgs] = useState('');
  const [url, setUrl] = useState('');
  const [headers, setHeaders] = useState<Pair[]>([]);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [name, setName] = useState('');
  const [env, setEnv] = useState<Pair[]>([]);
  const [error, setError] = useState<string | null>(null);
  const install = useMutation<{ installServer: { id: string; name: string } }>(INSTALL);
  const checkSignIn = useMutation(CHECK_SIGN_IN);
  const isByHand = from === From.Program || from === From.Http;
  const isPackage = from === From.Npm || from === From.Pypi;
  const typedName = name.trim();
  const typedNameError = typedName === '' ? null : nameError(typedName);
  const isChanged = [pkg, command, args, url, clientId, name].some((value) => value !== '') || env.length > 0;

  const missing = (() => {
    if (isPackage && pkg.trim() === '') {
      return 'Name the package.';
    }
    if (from === From.Program && command.trim() === '') {
      return 'Name the program.';
    }
    if (from === From.Http && /^https?:\/\/\S+$/.test(url.trim()) === false) {
      return 'Type an http:// or https:// URL.';
    }
    if (isByHand && typedName === '') {
      return 'Name it.';
    }
    return typedNameError;
  })();

  const input = () => {
    const named = typedName === '' ? {} : { name: typedName };
    const envRecord = recordFromPairs(env, {});
    if (isPackage) {
      const typedVersion = version.trim();
      return {
        ...named,
        source: { type: from, package: pkg.trim(), ...(typedVersion === '' ? {} : { version: typedVersion }) },
        env: envRecord,
      };
    }
    if (from === From.Program) {
      return {
        ...named,
        source: { type: 'remote' },
        transport: { type: STDIO, command: command.trim(), args: argsFromLines(args) },
        env: envRecord,
      };
    }
    const id = clientId.trim();
    const secret = clientSecret.trim();
    return {
      ...named,
      source: { type: 'remote' },
      transport: { type: STREAMABLE_HTTP, url: url.trim(), headers: recordFromPairs(headers, {}) },
      ...(id === '' ? {} : { oauthClient: { clientId: id, ...(secret === '' ? {} : { clientSecret: secret }) } }),
    };
  };

  const save = async () => {
    setError(null);
    try {
      const { installServer } = await install.mutate({ input: input() });
      if (from === From.Http) {
        // Whether it wants a sign-in, which its row then says. A failed check is its row's to show.
        await checkSignIn.mutate({ id: installServer.id }).catch(() => undefined);
      }
      onDone();
    } catch (thrown) {
      setError(messageOf(thrown));
    }
  };

  return (
    <DialogLayout
      open
      onOpenChange={(isOpen) => {
        if (isOpen === false) {
          onDone();
        }
      }}
      size="lg"
      title="New server"
      description="Installing from npm or PyPI downloads the package, which can take a minute."
      hasUnsavedChanges={isChanged && install.isPending === false}
      contentSlot={
        <div className="flex flex-col gap-3">
          <SegmentedGroup aria-label="Where it comes from" value={from} onValueChange={setFrom}>
            {FROM_CHOICES.map((choice) => (
              <SegmentedButton key={choice.value} value={choice.value}>
                {choice.label}
              </SegmentedButton>
            ))}
          </SegmentedGroup>
          {isPackage ? (
            <FieldRow
              contentSlot={[
                <FormField
                  key="package"
                  label="Package"
                  required
                  controlSlot={(props) => (
                    <Input
                      {...props}
                      placeholder={from === From.Npm ? '@modelcontextprotocol/server-everything' : 'mcp-server-fetch'}
                      autoCapitalize="none"
                      value={pkg}
                      onChangeText={setPkg}
                    />
                  )}
                />,
                <FormField
                  key="version"
                  label="Version"
                  description="Left blank, the latest."
                  controlSlot={(props) => <Input {...props} value={version} onChangeText={setVersion} />}
                />,
              ]}
            />
          ) : null}
          {from === From.Program ? (
            <>
              <FormField
                label="Command"
                required
                description="The program to start, never through a shell."
                controlSlot={(props) => (
                  <Input {...props} placeholder="npx" className="font-mono" value={command} onChangeText={setCommand} />
                )}
              />
              <FormField
                label="Arguments"
                description="One per line."
                controlSlot={(props) => (
                  <Textarea
                    {...props}
                    rows={4}
                    className="font-mono"
                    placeholder={'-y\nsome-mcp-server'}
                    value={args}
                    onChangeText={setArgs}
                  />
                )}
              />
            </>
          ) : null}
          {from === From.Http ? (
            <>
              <FormField
                label="URL"
                required
                description="A streamable HTTP server to pass calls on to."
                controlSlot={(props) => (
                  <Input
                    {...props}
                    type="url"
                    placeholder="https://mcp.example.com/mcp"
                    className="font-mono"
                    value={url}
                    onChangeText={setUrl}
                  />
                )}
              />
              <PairsField
                label="Headers"
                description="Sent with every request, such as Authorization."
                keyLabel="Header"
                addLabel="Add header"
                pairs={headers}
                onPairsChange={setHeaders}
              />
              <OAuthClientFields
                clientId={clientId}
                clientSecret={clientSecret}
                hasStoredSecret={false}
                defaultOpen={false}
                description="Most servers that ask for a sign-in register a client on their own. Fill these in only for one that needs a client set up in advance."
                onClientIdChange={setClientId}
                onClientSecretChange={setClientSecret}
              />
            </>
          ) : null}
          <FormField
            label="Name"
            required={isByHand}
            error={typedNameError ?? undefined}
            description={
              isByHand
                ? 'Its endpoint is /mcp/<name>, and its tools <name>__<tool> through the gathered one.'
                : 'Its endpoint is /mcp/<name>. Left blank, it is named after the package.'
            }
            controlSlot={(props) => (
              <Input {...props} autoCapitalize="none" className="font-mono" value={name} onChangeText={setName} />
            )}
          />
          {from === From.Http ? null : (
            <PairsField
              label="Environment"
              description="Env vars the program is started with."
              keyLabel="Variable"
              addLabel="Add variable"
              pairs={env}
              onPairsChange={setEnv}
            />
          )}
          {error === null ? null : (
            <Alert variant="destructive" title="Not added" description={`Couldn't add it in mcp-router: ${error}`} />
          )}
        </div>
      }
      footerActionsSlot={(close) => (
        <>
          <Button variant="outline" content="Cancel" onClick={close} />
          <Button
            variant="positive"
            content={isByHand ? 'Add server' : 'Install'}
            loading={install.isPending || checkSignIn.isPending}
            disabled={missing !== null}
            onClick={save}
          />
        </>
      )}
    />
  );
}

/**
 * Edits a server: what it is called, how it is run or reached, its env vars or headers, and an OAuth client for a
 * remote one. Its name is fixed once it exists. A change to how it runs restarts it. Stored env and header values are
 * never shown; left blank, each keeps what mcp-router holds.
 *
 * @param props - The server, its live state, and what to do when done.
 * @returns The dialog.
 */
function EditForm({ server, runtime, onDone }: { server: Server; runtime: Runtime | undefined; onDone: () => void }) {
  const transport = transportOf(server.transport);
  const storedEnv = stringsOf(server.env);
  const storedHeaders = transport.type === STREAMABLE_HTTP ? transport.headers : {};
  const oauth = runtime?.oauth ?? null;
  const [displayName, setDisplayName] = useState(server.displayName ?? '');
  const [description, setDescription] = useState(server.description ?? '');
  const [command, setCommand] = useState(transport.type === STDIO ? transport.command : '');
  const [args, setArgs] = useState(transport.type === STDIO ? transport.args.join('\n') : '');
  const [cwd, setCwd] = useState(transport.type === STDIO ? transport.cwd : '');
  const [idleSeconds, setIdleSeconds] = useState(
    server.idleTimeoutMs === null ? '' : String(Math.round(server.idleTimeoutMs / MS_PER_SECOND)),
  );
  const [env, setEnv] = useState<Pair[]>(() => Object.keys(storedEnv).map((key) => pairOf(key, '', true)));
  const [url, setUrl] = useState(transport.type === STREAMABLE_HTTP ? transport.url : '');
  const [headers, setHeaders] = useState<Pair[]>(() => Object.keys(storedHeaders).map((key) => pairOf(key, '', true)));
  const [clientId, setClientId] = useState(oauth?.clientId ?? '');
  const [clientSecret, setClientSecret] = useState('');
  const [isChanged, setIsChanged] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const update = useMutation(UPDATE);
  // Every setter marks the form changed, so closing it asks first.
  const edit =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      set(value);
      setIsChanged(true);
    };

  const missing = (() => {
    if (transport.type === STDIO && command.trim() === '') {
      return 'Name the program.';
    }
    if (transport.type === STREAMABLE_HTTP && /^https?:\/\/\S+$/.test(url.trim()) === false) {
      return 'Type an http:// or https:// URL.';
    }
    const isBadIdle =
      idleSeconds.trim() !== '' && (Number.isInteger(Number(idleSeconds)) === false || Number(idleSeconds) < 1);
    return isBadIdle ? 'Stop when idle takes whole seconds, at least 1.' : null;
  })();

  // A client: null removes the stored one, undefined leaves it alone, and a blank secret keeps a stored one.
  const oauthClient = () => {
    const id = clientId.trim();
    const secret = clientSecret.trim();
    const current = oauth?.clientId ?? null;
    if (id === '') {
      return current === null ? undefined : null;
    }
    if (id === current && secret === '') {
      return undefined;
    }
    return { clientId: id, ...(secret === '' ? {} : { clientSecret: secret }) };
  };

  const input = () => {
    const named = {
      displayName: displayName.trim() === '' ? null : displayName.trim(),
      description: description.trim() === '' ? null : description.trim(),
    };
    if (transport.type === STDIO) {
      return {
        ...named,
        idleTimeoutMs: idleSeconds.trim() === '' ? null : Number(idleSeconds) * MS_PER_SECOND,
        transport: {
          type: STDIO,
          command: command.trim(),
          args: argsFromLines(args),
          ...(cwd.trim() === '' ? {} : { cwd: cwd.trim() }),
        },
        env: recordFromPairs(env, storedEnv),
      };
    }
    const client = oauthClient();
    return {
      ...named,
      transport: { type: STREAMABLE_HTTP, url: url.trim(), headers: recordFromPairs(headers, storedHeaders) },
      ...(client === undefined ? {} : { oauthClient: client }),
    };
  };

  const save = async () => {
    setError(null);
    try {
      await update.mutate({ id: server.id, input: input() });
      onDone();
    } catch (thrown) {
      setError(messageOf(thrown));
    }
  };

  return (
    <DialogLayout
      open
      onOpenChange={(isOpen) => {
        if (isOpen === false) {
          onDone();
        }
      }}
      size="lg"
      title={`Edit ${server.name}`}
      description={`Its name, and its endpoint /mcp/${server.name}, are fixed. Changing how it runs restarts it.`}
      hasUnsavedChanges={isChanged && update.isPending === false}
      contentSlot={
        <div className="flex flex-col gap-3">
          <FormField
            label="Display name"
            description={`What people see. Left blank, it shows as ${server.name}.`}
            controlSlot={(props) => <Input {...props} value={displayName} onChangeText={edit(setDisplayName)} />}
          />
          <FormField
            label="Description"
            controlSlot={(props) => (
              <Textarea {...props} rows={2} value={description} onChangeText={edit(setDescription)} />
            )}
          />
          {transport.type === STDIO ? (
            <>
              <FormField
                label="Command"
                required
                controlSlot={(props) => (
                  <Input {...props} className="font-mono" value={command} onChangeText={edit(setCommand)} />
                )}
              />
              <FormField
                label="Arguments"
                description="One per line."
                controlSlot={(props) => (
                  <Textarea {...props} rows={4} className="font-mono" value={args} onChangeText={edit(setArgs)} />
                )}
              />
              <FieldRow
                contentSlot={[
                  <FormField
                    key="cwd"
                    label="Working folder"
                    description="Left blank, its install folder."
                    controlSlot={(props) => (
                      <Input
                        {...props}
                        className="font-mono"
                        placeholder="/absolute/path"
                        value={cwd}
                        onChangeText={edit(setCwd)}
                      />
                    )}
                  />,
                  <FormField
                    key="idle"
                    label="Stop when idle for"
                    description="Seconds without a call. Left blank, the default."
                    controlSlot={(props) => (
                      <Input {...props} type="number" min={1} value={idleSeconds} onChangeText={edit(setIdleSeconds)} />
                    )}
                  />,
                ]}
              />
              <PairsField
                label="Environment"
                description="Env vars it is started with. Stored values are not shown; a blank one keeps what is stored."
                keyLabel="Variable"
                addLabel="Add variable"
                pairs={env}
                onPairsChange={edit(setEnv)}
              />
            </>
          ) : (
            <>
              <FormField
                label="URL"
                required
                description="Moving it to another address signs it out."
                controlSlot={(props) => (
                  <Input {...props} type="url" className="font-mono" value={url} onChangeText={edit(setUrl)} />
                )}
              />
              <PairsField
                label="Headers"
                description="Sent with every request, such as Authorization. Stored values are not shown; a blank one keeps what is stored."
                keyLabel="Header"
                addLabel="Add header"
                pairs={headers}
                onPairsChange={edit(setHeaders)}
              />
              <OAuthClientFields
                clientId={clientId}
                clientSecret={clientSecret}
                hasStoredSecret={oauth?.hasClientSecret === true}
                defaultOpen={oauth?.clientId != null}
                description="Only for a server whose login needs a client set up in advance. Changing it signs it out."
                onClientIdChange={edit(setClientId)}
                onClientSecretChange={edit(setClientSecret)}
              />
            </>
          )}
          {error === null ? null : (
            <Alert variant="destructive" title="Not saved" description={`Couldn't save in mcp-router: ${error}`} />
          )}
        </div>
      }
      footerActionsSlot={(close) => (
        <>
          <Button variant="outline" content="Cancel" onClick={close} />
          <Button
            variant="positive"
            content="Save"
            loading={update.isPending}
            disabled={missing !== null || isChanged === false}
            onClick={save}
          />
        </>
      )}
    />
  );
}

/** What the row's open question asks before it applies: turning the server off, or signing it out. */
const Question = { TurnOff: 'turn-off', SignOut: 'sign-out' } as const;
type Question = (typeof Question)[keyof typeof Question];

/**
 * One server: what it is, how it runs, its live state and last error, and what can be done to it. On and off is the
 * switch, Edit and Delete are icon buttons, and Restart and the sign-in actions are in its ⋯ menu.
 *
 * @param props - The server, its live state, and what to do to edit it.
 * @returns The row.
 */
function ServerRow({
  server,
  runtime,
  onEdit,
}: {
  server: Server;
  runtime: Runtime | undefined;
  onEdit: (server: Server) => void;
}) {
  const transport = transportOf(server.transport);
  const [question, setQuestion] = useState<Question | null>(null);
  const switchOn = useMutation(UPDATE);
  const restart = useMutation(RESTART);
  const remove = useMutation(DELETE);
  const checkSignIn = useMutation(CHECK_SIGN_IN);
  const signOut = useMutation(SIGN_OUT);
  const oauth = runtime?.oauth ?? null;
  const failure = [switchOn, restart, remove, checkSignIn, signOut].find((one) => one.error !== null)?.error ?? null;
  const lastError = server.enabled ? (runtime?.lastError ?? null) : null;
  const tools = runtime?.toolCount == null ? null : `${runtime.toolCount} tools`;
  const signIn = oauth === null ? null : oauth.signedIn ? 'Signed in' : 'Not signed in';
  const isSignedIn = oauth?.signedIn === true;
  const canCheckSignIn = transport.type === STREAMABLE_HTTP && isSignedIn === false;
  const setEnabled = (enabled: boolean) => settle(switchOn.mutate({ id: server.id, input: { enabled } }));
  return (
    <>
      <ListItem
        title={server.displayName ?? server.name}
        description={
          <span className="flex flex-col gap-1">
            <span className="font-mono break-all">{describeTransport(transport)}</span>
            <span>
              {[describeSource(server.source), `/mcp/${server.name}`, tools, signIn].filter(Boolean).join(' · ')}
            </span>
            {lastError === null ? null : <span className="text-negative">Last error: {lastError}</span>}
            {failure === null ? null : (
              <span className="text-negative">Couldn't change it in mcp-router: {failure.message}</span>
            )}
          </span>
        }
        meta={server.enabled && runtime !== undefined ? <StatusBadge status={runtime.state} statuses={STATES} /> : null}
        actionSlot={
          <span className="flex items-center justify-end gap-1">
            <Switch
              aria-label={`${server.name} on`}
              hint={server.enabled ? 'On. Turning it off asks first.' : 'Off'}
              checked={server.enabled}
              disabled={switchOn.isPending}
              onCheckedChange={(isOn) => {
                if (isOn) {
                  setEnabled(true);
                  return;
                }
                setQuestion(Question.TurnOff);
              }}
            />
            <Button
              aria-label={`Edit ${server.name}`}
              variant="outline"
              size="icon-sm"
              iconSlot={<Pencil />}
              onClick={() => onEdit(server)}
            />
            <Menu>
              <MenuTrigger asChild>
                <Button
                  aria-label={`More for ${server.name}`}
                  variant="outline"
                  size="icon-sm"
                  iconSlot={<Ellipsis />}
                  loading={restart.isPending || checkSignIn.isPending || signOut.isPending}
                />
              </MenuTrigger>
              <MenuContent align="end" aria-label={`More for ${server.name}`}>
                <MenuItem
                  iconSlot={<RefreshCw />}
                  label="Restart"
                  disabled={server.enabled === false}
                  onSelect={() => settle(restart.mutate({ id: server.id }))}
                />
                {canCheckSignIn ? (
                  <MenuItem
                    iconSlot={<KeyRound />}
                    label="Check sign-in"
                    onSelect={() => settle(checkSignIn.mutate({ id: server.id }))}
                  />
                ) : null}
                {isSignedIn ? (
                  <MenuItem iconSlot={<LogOut />} label="Sign out" onSelect={() => setQuestion(Question.SignOut)} />
                ) : null}
              </MenuContent>
            </Menu>
            <ConfirmButton
              aria-label={`Delete ${server.name}`}
              size="icon-sm"
              iconSlot={<Trash2 />}
              title={`Delete ${server.name}?`}
              description="It is stopped, its sign-in forgotten and its installed package deleted. Every workspace it is in loses it."
              requireText={server.name}
              loading={remove.isPending}
              onConfirm={() => settle(remove.mutate({ id: server.id }))}
            />
          </span>
        }
      />
      <ConfirmDialog
        open={question === Question.TurnOff}
        onOpenChange={(isOpen) => setQuestion(isOpen ? Question.TurnOff : null)}
        title={`Turn ${server.name} off?`}
        description="It takes no calls, at its own endpoint, the gathered one or a workspace's. It is kept as it is, to turn on again."
        confirmLabel="Turn off"
        onConfirm={() => {
          setQuestion(null);
          setEnabled(false);
        }}
      />
      <ConfirmDialog
        open={question === Question.SignOut}
        onOpenChange={(isOpen) => setQuestion(isOpen ? Question.SignOut : null)}
        title={`Sign out of ${server.name}?`}
        description="Its tokens are forgotten. It won't answer until it is signed in again."
        confirmLabel="Sign out"
        onConfirm={() => {
          setQuestion(null);
          settle(signOut.mutate({ id: server.id }));
        }}
      />
    </>
  );
}

/**
 * The MCP servers a workspace picks its tools from: add one from npm, PyPI, a program or an HTTP address,
 * edit it, turn it on or off, restart or delete it, and see its live state and last error.
 *
 * @returns The module.
 */
export default function McpServers() {
  const [editing, setEditing] = useState<Server | 'new' | null>(null);
  const query = useQuery<ServersData>(SERVERS, { refetchIntervalSeconds: REFRESH_SECONDS });
  const servers = query.data?.servers ?? [];
  const runtimes = query.data?.serverRuntimes ?? [];
  const runtimeOf = (server: Server) => runtimes.find((one) => one.serverId === server.id);
  const needsSignIn = servers.filter((server) => server.enabled && runtimeOf(server)?.state === 'NEEDS_AUTH');
  return (
    <CardLayout
      title="Tools"
      description="MCP servers: what agents and clients can call. Each workspace picks which it has."
      actionSlot={
        <Button variant="info-outline" iconSlot={<Plus />} content="New server" onClick={() => setEditing('new')} />
      }
      contentSlot={
        <div className="flex flex-col gap-4">
          {editing === 'new' ? <InstallForm onDone={() => setEditing(null)} /> : null}
          {editing === null || editing === 'new' ? null : (
            <EditForm server={editing} runtime={runtimeOf(editing)} onDone={() => setEditing(null)} />
          )}
          {needsSignIn.length === 0 ? null : (
            <Alert
              variant="warning"
              title={`Needs a sign-in: ${needsSignIn.map((server) => server.name).join(', ')}`}
              description={
                needsSignIn.length === 1
                  ? "This server needs a sign-in, which Symphony can't do yet."
                  : "These servers need a sign-in, which Symphony can't do yet."
              }
            />
          )}
          <LoadState
            query={query}
            what="the servers"
            count={servers.length}
            emptySlot={<EmptyState compact title="No servers yet." />}
            compact
          />
          <List
            label="Servers"
            contentSlot={servers.map((server) => (
              <ServerRow key={server.id} server={server} runtime={runtimeOf(server)} onEdit={setEditing} />
            ))}
          />
        </div>
      }
    />
  );
}
