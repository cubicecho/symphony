// The tools that lay out pages: save a page, place a module on it, move and remove what is placed.

import type { CallToolResult, McpServer } from '@cubicecho/mcp-host';
import { z } from 'zod';
import { type Page, PageLayout, type Services } from '../core/services.ts';
import { jsonResult } from './answers.ts';
import { guard } from './tool-kit.ts';

/** How to get a smaller page answer. */
const NARROW_PAGE = 'The page has many items; the first ones are shown.';

/** The `id` argument of the item tools. */
const itemArg = z.string().min(1).describe("The item's id, from the page a page tool answered.");

/**
 * Answers with a page and what is placed on it.
 *
 * @param page - The page.
 * @returns The tool result.
 */
function pageResult(page: Page): CallToolResult {
  return jsonResult(page, NARROW_PAGE);
}

/**
 * Registers save_page, place_module, move_item and remove_item.
 *
 * @param server - The MCP server.
 * @param services - The shared services.
 */
export function registerPageTools(server: McpServer, services: Services): void {
  server.registerTool(
    'save_page',
    {
      title: 'Save a page',
      description:
        'Adds the page with this slug, or retitles the one that has it, setting its layout when given. Without a slug, adds a new page. Answers the page, its layout and its items.',
      inputSchema: z.object({
        title: z.string().min(1),
        slug: z
          .string()
          .min(1)
          .optional()
          .describe('Lower-case words joined by dashes, such as `sales`. `home` is Home.'),
        layout: z
          .enum([PageLayout.Grid, PageLayout.Tabs])
          .optional()
          .describe(
            "grid: modules side by side, each at its own width. tabs: one module at a time, a tab each, full width, in the items' order. Left out: an existing page keeps its layout, a new one is grid.",
          ),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    guard('save_page', async ({ title, slug, layout }) => {
      const saved = await services.pages.save({
        title,
        ...(slug === undefined ? {} : { slug }),
        ...(layout === undefined ? {} : { layout }),
      });
      return pageResult(saved);
    }),
  );

  server.registerTool(
    'place_module',
    {
      title: 'Place a module',
      description: 'Places a module last on a page. Answers the page, with the new item last.',
      inputSchema: z.object({
        page: z.string().min(1).describe("The page's slug."),
        module: z.string().min(1).describe("The module's id or slug."),
        column_span: z.number().int().optional().describe('Columns wide. Left out: the default width.'),
        full_width: z.boolean().optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    guard('place_module', async ({ page, module, column_span, full_width }) => {
      const placed = await services.pages.addItem({
        pageSlug: page,
        moduleId: module,
        ...(column_span === undefined ? {} : { columnSpan: column_span }),
        ...(full_width === undefined ? {} : { fullWidth: full_width }),
      });
      return pageResult(placed);
    }),
  );

  server.registerTool(
    'move_item',
    {
      title: 'Move an item',
      description: 'Moves an item on its page one place earlier (-1) or later (1). Answers the page.',
      inputSchema: z.object({
        id: itemArg,
        offset: z.union([z.literal(-1), z.literal(1)]),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    guard('move_item', async ({ id, offset }) => pageResult(await services.pages.moveItem(id, offset))),
  );

  server.registerTool(
    'remove_item',
    {
      title: 'Remove an item',
      description: 'Takes an item off its page. The module stays. Answers the page.',
      inputSchema: z.object({ id: itemArg }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    },
    guard('remove_item', async ({ id }) => pageResult(await services.pages.removeItem(id))),
  );
}
