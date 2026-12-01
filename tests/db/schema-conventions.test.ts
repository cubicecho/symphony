import { checkSchemaConventions } from '@cubicecho/server-kit/testing';
import * as dbSchema from '../../server/db/schema.ts';

checkSchemaConventions(dbSchema, {
  legacyIds: {
    pages: 'A page is known by its slug, which its URL and its items use.',
    upstream_schemas: 'One row per upstream, keyed by the upstream since before ids were UUIDv7.',
    module_upstreams: 'A join whose upstream has no foreign key, since a built-in upstream has no row.',
  },
});
