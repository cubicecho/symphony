// The tools that plan, install, update, remove and export packages: a directory of modules, concepts and pages
// in a git repository, installed against this instance's upstreams.

import type { McpServer } from '@cubicecho/mcp-host';
import { z } from 'zod';
import type { PackageRecord, Services } from '../core/services.ts';
import { summarizePlan } from '../packages/summary.ts';
import { jsonResult } from './answers.ts';
import { guard } from './tool-kit.ts';

/** How to get a smaller package answer. */
const NARROW = 'Plan or export fewer things at once.';

/** Where a package is. */
const sourceArg = z
  .string()
  .min(1)
  .describe(
    'https://github.com/<owner>/<repo>[/tree/<ref>/<path>], github:<owner>/<repo>[/<path>]@<ref>, or file:<dir> while developing one.',
  );

/** A git ref over the source's. */
const refArg = z.string().min(1).optional().describe('A branch, tag or commit, over any the source names.');

/** Slot bindings. */
const bindingsArg = z
  .record(z.string(), z.string())
  .optional()
  .describe(
    "Slot key → upstream name or id. A slot left out keeps its binding, or binds to the upstream named in its suggestion. `list_upstreams` names them; `save_upstream` adds one a slot's suggestion describes.",
  );

/**
 * Describes an installed package.
 *
 * @param record - The package.
 * @returns What the agent is told.
 */
function packageRow(record: PackageRecord): Record<string, unknown> {
  return {
    name: record.name,
    version: record.version,
    description: record.description,
    source: record.source,
    ref: record.ref,
    commit: record.commit,
    bindings: record.bindings,
    updatedAt: record.updatedAt.toISOString(),
  };
}

/**
 * Registers plan_package, install_package, update_package, uninstall_package, list_packages and export_package.
 *
 * @param server - The MCP server.
 * @param services - The shared services.
 */
export function registerPackageTools(server: McpServer, services: Services): void {
  server.registerTool(
    'plan_package',
    {
      title: 'Plan a package',
      description:
        "Fetches a package and says what installing it would do, writing nothing: each slot's bound upstream, how it was picked (bindingSource: given, stored, or guessed from its suggestion or slot name), and missing requirements, each graph, concept, wiring override, module and page as create, update, unchanged or delete, module compile errors against the bound schemas, modules edited locally that an install would overwrite, and the problems that block it. Pass an installed package's name as source to plan its update.",
      inputSchema: z.object({ source: sourceArg, ref: refArg, bindings: bindingsArg }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    guard('plan_package', async ({ source, ref, bindings }) => {
      const plan = await services.packages.plan({ source, ref: ref ?? null, bindings: bindings ?? {} });
      return jsonResult(summarizePlan(plan), NARROW);
    }),
  );

  server.registerTool(
    'install_package',
    {
      title: 'Install a package',
      description:
        "Installs a package, or updates the installed one of the same name, once `plan_package` shows no problems. Its modules run in every visitor's browser, so install only packages the user trusts.",
      inputSchema: z.object({ source: sourceArg, ref: refArg, bindings: bindingsArg }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    guard('install_package', async ({ source, ref, bindings }) => {
      const applied = await services.packages.install({ source, ref: ref ?? null, bindings: bindings ?? {} });
      return jsonResult({ package: packageRow(applied.package), plan: summarizePlan(applied.plan) }, NARROW);
    }),
  );

  server.registerTool(
    'update_package',
    {
      title: 'Update a package',
      description:
        'Updates an installed package from where it was installed, at its ref or a new one. Removes what the new version no longer has and overwrites local edits to its modules; `plan_package` with its name shows both first.',
      inputSchema: z.object({
        name: z.string().min(1).describe('The installed package. `list_packages` names them.'),
        ref: refArg,
        bindings: bindingsArg,
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    guard('update_package', async ({ name, ref, bindings }) => {
      const applied = await services.packages.update({ name, ref: ref ?? null, bindings: bindings ?? {} });
      return jsonResult({ package: packageRow(applied.package), plan: summarizePlan(applied.plan) }, NARROW);
    }),
  );

  server.registerTool(
    'uninstall_package',
    {
      title: 'Uninstall a package',
      description:
        'Removes a package and every graph, concept, wiring override, module and page it made. Upstreams stay.',
      inputSchema: z.object({ name: z.string().min(1).describe('The installed package.') }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    guard('uninstall_package', async ({ name }) => {
      const removed = await services.packages.uninstall(name);
      return jsonResult({ removed }, NARROW);
    }),
  );

  server.registerTool(
    'list_packages',
    {
      title: 'List packages',
      description: 'Lists the installed packages: version, source, the commit installed and the slot bindings.',
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    guard('list_packages', async () => jsonResult((await services.packages.list()).map(packageRow), NARROW)),
  );

  server.registerTool(
    'export_package',
    {
      title: 'Export a package',
      description:
        "Turns modules, pages (with the modules on them) and concepts on this instance into a package's files: symphony-package.json, modules/<key>.tsx and concepts/<key>.json, each upstream a slot. Write the files to a repository to share them.",
      inputSchema: z.object({
        name: z.string().min(1).describe('The package name: lowercase letters and digits joined by dashes.'),
        version: z.string().min(1).optional().describe('Left out, 0.1.0.'),
        description: z.string().optional(),
        modules: z.array(z.string().min(1)).optional().describe('Module ids or slugs.'),
        pages: z.array(z.string().min(1)).optional().describe('Page slugs.'),
        concepts: z.array(z.string().min(1)).optional().describe('Concept ids.'),
      }),
      annotations: { readOnlyHint: true },
    },
    guard('export_package', async (input) => {
      const exported = await services.packages.export({
        name: input.name,
        ...(input.version === undefined ? {} : { version: input.version }),
        ...(input.description === undefined ? {} : { description: input.description }),
        ...(input.modules === undefined ? {} : { modules: input.modules }),
        ...(input.pages === undefined ? {} : { pages: input.pages }),
        ...(input.concepts === undefined ? {} : { concepts: input.concepts }),
      });
      return jsonResult({ files: exported.files }, NARROW);
    }),
  );
}
