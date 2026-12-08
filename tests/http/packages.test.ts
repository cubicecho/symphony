// The admin API's packages over a whole app: plan, install, list, export and uninstall the demo package.
import { eq } from 'drizzle-orm';
import { graphql } from 'graphql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Services } from '../../server/core/services.ts';
import type { OpenedDatabase } from '../../server/db/client.ts';
import { packages } from '../../server/db/schema.ts';
import { buildSchema } from '../../server/graphql/schema.ts';
import { createApp } from '../../server/http/app.ts';
import { RUNTIME_IMPORTS } from '../../server/modules/allowlist.ts';
import { createPackageFetcher } from '../../server/packages/fetch.ts';
import { createPackageService } from '../../server/packages/package-service.ts';
import { openTestDatabase } from '../db.ts';
import { createConceptUpstreams } from '../fixtures/concept-upstreams.ts';
import { DEMO_DIR } from '../fixtures/demo-package.ts';
import { FIXTURE_URL, fixtureFetch } from '../fixtures/upstream.ts';

const SOURCE = `file:${DEMO_DIR}`;
const BINDINGS = [
  { slot: 'directory', upstream: 'dir-api' },
  { slot: 'billing', upstream: 'billing-api' },
];
/** An upstream id nothing has. */
const GONE_ID = '00000000-0000-7000-8000-000000000000';
const PLAN = `query($source: String!, $bindings: [PackageBindingInput!]) {
  planPackage(source: $source, bindings: $bindings) {
    name canApply problems installedRef
    slots { key upstream { name } bindingSource missing }
    changes { kind key action locallyModified compileErrors { message } }
  }
}`;
const INSTALL = `mutation($source: String!, $bindings: [PackageBindingInput!]) {
  installPackage(source: $source, bindings: $bindings) {
    package { name version bindings { slot upstreamId upstream { name } } }
  }
}`;
const EXPORT = `mutation($input: ExportPackageInput!) {
  exportPackage(input: $input) { name version manifest files { path } archiveBase64 }
}`;

let opened: OpenedDatabase;
let services: Services;
const schema = buildSchema();

/**
 * Runs one operation against the admin schema.
 *
 * @param source - The document.
 * @param [variables] - Its variables.
 * @returns The result.
 */
function run(source: string, variables: Record<string, unknown> = {}) {
  return graphql({ schema, source, variableValues: variables, contextValue: services });
}

beforeAll(async () => {
  opened = await openTestDatabase();
  const teams = createConceptUpstreams();
  const shop = fixtureFetch();
  const route: typeof fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return url.hostname === new URL(FIXTURE_URL).hostname ? shop(input, init) : teams.fetch(input, init);
  };
  const app = createApp({
    db: opened.db,
    mcpKey: '',
    fetch: route,
  });
  services = app.services;
  // The default allowlist reads web/src/components; the demo imports only the runtime.
  services.packages = createPackageService({
    db: opened.db,
    upstreams: services.upstreams,
    fetcher: createPackageFetcher({ allowLocal: true }),
    allowedImports: async () => new Set(RUNTIME_IMPORTS),
  });
  await services.upstreams.add({ name: 'shop', url: FIXTURE_URL, headers: [] });
  await services.upstreams.add({ name: 'dir-api', url: 'http://directory.test/graphql', headers: [] });
  await services.upstreams.add({ name: 'billing-api', url: 'http://billing.test/graphql', headers: [] });
});
afterAll(() => opened.close());

describe('packages over the admin API', () => {
  it('plans, installs, lists, exports and uninstalls', async () => {
    const planned = await run(PLAN, { source: SOURCE, bindings: BINDINGS });
    expect(planned.errors).toBeUndefined();
    expect(planned.data?.planPackage).toMatchObject({
      name: 'demo',
      canApply: true,
      problems: [],
      installedRef: null,
      slots: expect.arrayContaining([
        { key: 'directory', upstream: { name: 'dir-api' }, bindingSource: 'GIVEN', missing: [] },
        { key: 'shop', upstream: { name: 'shop' }, bindingSource: 'SUGGESTED', missing: [] },
      ]),
      changes: expect.arrayContaining([
        { kind: 'MODULE', key: 'orders', action: 'CREATE', locallyModified: false, compileErrors: [] },
      ]),
    });

    const installed = await run(INSTALL, { source: SOURCE, bindings: BINDINGS });
    expect(installed.errors).toBeUndefined();
    expect(installed.data?.installPackage).toMatchObject({
      package: {
        name: 'demo',
        version: '0.1.0',
        bindings: expect.arrayContaining([
          { slot: 'shop', upstreamId: expect.any(String), upstream: { name: 'shop' } },
        ]),
      },
    });
    const listed = await run('{ packages { name commit } }');
    expect(listed.data?.packages).toEqual([{ name: 'demo', commit: null }]);

    const exported = await run(EXPORT, { input: { name: 'copy', pages: ['demo-main'] } });
    expect(exported.errors).toBeUndefined();
    const result = exported.data?.exportPackage as {
      name: string;
      version: string;
      files: { path: string }[];
      archiveBase64: string;
    };
    expect([result.name, result.version]).toEqual(['copy', '0.1.0']);
    expect(result.files.map((file) => file.path)).toContain('modules/team-card.tsx');
    expect(Buffer.from(result.archiveBase64, 'base64').subarray(0, 2)).toEqual(Buffer.from([0x1f, 0x8b]));

    const removed = await run('mutation { uninstallPackage(name: "demo") }');
    expect(removed.data?.uninstallPackage).toBe(true);
  });

  it("keeps a binding's upstream id when the upstream is gone", async () => {
    await run(INSTALL, { source: SOURCE, bindings: BINDINGS });
    await opened.db
      .update(packages)
      .set({ bindings: { shop: GONE_ID } })
      .where(eq(packages.name, 'demo'));
    const listed = await run('{ packages { bindings { slot upstreamId upstream { name } } } }');
    expect(listed.data?.packages).toEqual([{ bindings: [{ slot: 'shop', upstreamId: GONE_ID, upstream: null }] }]);
    await run('mutation { uninstallPackage(name: "demo") }');
  });

  it('refuses an install whose plan has problems, listing them', async () => {
    const refused = await run(INSTALL, { source: SOURCE, bindings: [{ slot: 'shop', upstream: 'dir-api' }] });
    expect(refused.errors?.[0]?.extensions).toMatchObject({
      code: 'BAD_USER_INPUT',
      problems: expect.arrayContaining([expect.stringMatching(/Slot "shop"/)]),
    });
  });
});
