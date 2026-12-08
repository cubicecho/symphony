import { Alert } from '@/components/ui/alert';
import { CopyButton } from '@/components/ui/copy-button';
import { Bot } from '@/components/ui/icons';

/** The path the server's MCP door is at. */
const MCP_PATH = '/mcp';

/**
 * Where agents reach this Symphony over MCP: the web app and the MCP door share an origin.
 *
 * @returns The full URL.
 */
export function mcpUrl(): string {
  return `${window.location.origin}${MCP_PATH}`;
}

/** Tells people that agents can write modules too, and where to point them. */
export function McpNote() {
  const url = mcpUrl();
  return (
    <Alert
      variant="info"
      iconSlot={<Bot />}
      title="Agents can write modules too"
      description={`Point an agent at Symphony's MCP server, ${url}. It can read each upstream's schema, try queries, and submit modules, which then show up here.`}
      actionSlot={<CopyButton value={url} label="Copy MCP address" size="sm" variant="outline" />}
    />
  );
}
