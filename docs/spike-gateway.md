# Spike: a unified gateway with Mesh v1 composition and the Hive Gateway runtime

Can Symphony compose the upstreams added through its UI into one supergraph at runtime, and serve it in-process?
Yes. All six questions have a passing test in `tests/gateway/`, against in-process fixtures: a GraphQL "directory"
(`tests/fixtures/directory-service.ts`), a REST "billing" service described by OpenAPI 3
(`tests/fixtures/billing-service.ts`), and an in-memory "presence" schema (`tests/fixtures/presence-schema.ts`).
The code is in `server/gateway/`. There is no `mesh.config.ts` and no CLI step.

## Answers

| #   | Question                                          | Result                   | Test                         |
| --- | ------------------------------------------------- | ------------------------ | ---------------------------- |
| 1   | Merge `Team` by key across non-Federation sources | Works                    | `merge.test.ts`              |
| 2   | `additionalTypeDefs` + `@resolveTo`               | Works, with a workaround | `additional-fields.test.ts`  |
| 3   | Recompose and hot-swap at runtime                 | Works                    | `hot-swap.test.ts`           |
| 4   | In-process subgraph, no HTTP                      | Works                    | `in-process.test.ts`         |
| 5   | Per-source headers, server-side                   | Works                    | `headers.test.ts`            |
| 6   | Structured composition errors                     | Works                    | `composition-errors.test.ts` |

### 1. Merging on a key

Composition uses `composeSubgraphs(subgraphs)` from `@graphql-mesh/fusion-composition`. Each source gets two
transforms:

- `createRenameTransform({ renames })` renames `DirectoryTeam` and `BillingTeam` to `Team`, and the clashing
  `members` fields to `directoryMembers` and `billingMembers`. The catch is that a field rename has to name the
  source's own type on both ends: `{ from: { type: 'DirectoryTeam', field: 'members' }, to: { type: 'DirectoryTeam', field: 'directoryMembers' } }`.
  Mesh compares the field rename against the type name from before the type rename, so `to: { type: 'Team' }`
  silently does nothing.
- `createFederationTransform({ Team: { shareable: true, key: { fields: 'slug', resolveReference: { fieldName: 'team', keyField: 'slug' } } } })`
  declares the key. `resolveReference` names the root field that looks the entity up. It becomes a Mesh
  `@merge(subgraph:, keyField:, argsExpr: "slug: $key.slug")` on that field, plus `@key(fields: "slug")` on the type.
  `shareable: true` is required: both sources resolve `slug` and `name`, and the Federation composer refuses
  non-shareable fields that more than one subgraph resolves (`INVALID_FIELD_SHARING`).

This is how keys and merge lookups are declared for plain GraphQL and OpenAPI subgraphs in Mesh v1. The other
option is naming conventions: a root field named `<type>`, `<type>_by_<key>` or `get_<types>_by_<keys>`, with an
argument matching a field of the type, is annotated automatically unless `ignoreSemanticConventions` is set. That
is too implicit for user-added sources, so the module always declares keys explicitly (`mergeKeys` on a source).
There is no `@merge` in `additionalTypeDefs` and no separate type-merging transform in v1. The v0 `typeMerging`
transform is gone.

OpenAPI sources load with `loadOpenAPISubgraph(name, { source: specUrl, endpoint })(ctx).schema$` from
`@omnigraph/openapi`. `ctx` is `{ fetch, cwd, logger }`, where `logger` must be a Mesh logger with `child()`, and
`console` does not work. Operation ids become root fields (`billingTeam`, `teamInvoices`), and component schemas
become types (`BillingTeam`).

The gateway plans `{ team(slug: "a") { slug name plan directoryMembers billingMembers } }` as one POST to the
directory, then `GET /teams/a` to billing. The query also works the other way in, starting from `billingTeam`.

### 2. `additionalTypeDefs` with `@resolveTo`

`Team.invoices` resolves from billing's second route:

```graphql
extend type Team {
  invoices: [Invoice]
    @resolveTo(
      sourceName: "billing"
      sourceTypeName: "Query"
      sourceFieldName: "teamInvoices"
      requiredSelectionSet: "{ slug }"
      sourceArgs: { slug: "{root.slug}" }
    )
}
```

The workaround: `composeSubgraphs` has no `additionalTypeDefs` option. Only the compose CLI's
`getComposedSchemaFromConfig` has one, and on any failure that function calls `process.exit(1)`, which rules it out
inside a server. `composeSupergraph` does what the CLI does instead: it adds each extension's fields to the
composed type, marks them `@additionalField`, and the runtime wires their `@resolveTo`. It is about 40 lines, done
on the graphql-js AST. The runtime's own `additionalTypeDefs` option would also work, but it is fixed for the life
of the runtime, so it would not change on a swap.

### 3. Recompose and hot swap

`createGatewayRuntime({ supergraph: () => current.sdl, ... })` takes the supergraph as a function. A swap sets
`current`, calls `runtime.invalidateUnifiedGraph()`, and awaits `runtime.getSchema()`. The runtime object stays the
same, so the Express mount and the handler identity survive. Polling is not needed, and neither is recreating the
runtime.

Cost, on this machine with the fixtures: composing 1 source took about 40 ms, and 2 sources (one of them OpenAPI)
about 65 ms. A swap took 5 to 20 ms, and the first query after it took about 4 ms.

By default the runtime disposes the previous generation immediately, which aborts in-flight operations with
`SCHEMA_RELOAD`. Queries are retried; mutations are not. The gateway sets
`gracefulSchemaReload: { drainTimeout: GATEWAY_DEFAULTS.swapDrainMs }`, so in-flight operations drain on the old
generation. A failed `recompose` throws before the swap, so the last good supergraph keeps serving (tested).

### 4. In-process subgraph without HTTP

This works through a custom transport. A `schema` source is marked with a schema-level
`@transport(kind: "in-process")` directive in its `extensions` before composition, and the composer carries it into
the supergraph. The runtime's `transports` option is a getter from kind to transport. For `in-process`, it returns
`{ getSubgraphExecutor: ({ subgraphName }) => createDefaultExecutor(schema) }`, where `createDefaultExecutor` comes
from `@graphql-mesh/transport-common`. The presence schema adds `Team.presence`, merged by `slug` like any other
source, and owns `setPresence`. The mutation runs in the schema's resolver with no request to any network source,
and the gateway still fills `name` from the directory on the mutation's result. A `fetch` override was not needed.

Passing `transports` replaces the runtime's default loader (`import('@graphql-mesh/transport-<kind>')`). The getter
therefore also maps `http` to `@graphql-mesh/transport-http` and `rest` to `@graphql-mesh/transport-rest`, and both
are direct dependencies.

### 5. Per-source headers

A gateway plugin with an `onFetch` hook does it. Every subgraph fetch, GraphQL and REST, carries
`executionRequest.subgraphName`, and the plugin merges that source's `headers` with `setOptions`. The test shows
each fixture receiving only its own secret. Caller headers such as `cookie` are not forwarded unless a plugin adds
them (`usePropagateHeaders` exists for that). The plugin reads the current sources on every fetch, so a header
change takes effect on the next swap with no new runtime. `transportEntries: { <name>: { headers } }` is an
alternative for HTTP sources, but it is fixed at creation.

### 6. Composition errors

`composeSubgraphs` returns `errors: GraphQLError[]` and does not throw. Each error has a Federation code in
`extensions.code`, for example `FIELD_TYPE_MISMATCH` with the message
`Type of field "Team.members" is incompatible across subgraphs: it has type "Int!" in subgraph "billing" but type
"[DirectoryMember!]!" in subgraph "directory"`, or `INVALID_FIELD_SHARING`. Transforms throw instead
(`TransformValidationError`, for example a merge key on a missing type), and so do source loaders.
`composeSupergraph` turns all three into one `SupergraphCompositionError` with
`issues: { message, code, source? }[]`. Load and transform failures come back as `SOURCE_LOAD_FAILED` and
`TRANSFORM_FAILED` and name the source: the module dry-runs each source's transforms to get that attribution.
Federation errors name the subgraphs only in their message text. A bad OpenAPI URL that answers 404 with JSON does
not fail to load: it fails later, as a transform error, because the loader accepts any JSON.

### The unified API as an upstream

The served supergraph is also a built-in upstream named `unified` (fixed id `UNIFIED_UPSTREAM_ID`), added with the
graphs by `withGraphUpstreams` in `server/gateway/graph-upstreams.ts`. `createApp` decorates the stored upstream service with
it and hands the decorated one to `/graphql`, `/mcp`, `/proxy` and the modules. The concepts, the wiring and the
gateway get the stored one, so the gateway never composes from its own output. Its schema is introspected in-process
from the runtime after each successful composition (so it is exactly what `/unified/graphql` serves); requests are
validated against it and run through `runtime.fetch`, with no HTTP round trip. Adding, editing, refreshing or deleting
it, or naming another upstream `unified`, is refused with BAD_USER_INPUT. The admin API marks it `builtIn: true`, and so
does `list_upstreams`.

When a composition changes the served SDL, the gateway tells `servedSchemas`, and the app re-checks the modules
written against `unified` (`ModuleService.recheck`). A stored upstream's refresh re-checks its modules the same way. A
composition that fails, or serves the same SDL, re-checks nothing. Modules carry their upstream's id without a foreign
key now (the built-in upstream has no row); removing a stored upstream deletes its modules in the same transaction.

## Dependencies

Added, all pinned exactly: `@graphql-hive/gateway-runtime@2.14.4`, `@graphql-mesh/fusion-composition@0.11.4`,
`@omnigraph/openapi@0.112.7`, `@graphql-mesh/transport-http@1.2.7`, `@graphql-mesh/transport-rest@0.12.5` and
`@graphql-mesh/transport-common@1.1.3`. The runtime package was used instead of `@graphql-hive/gateway`, which is the
CLI and pulls in more.

The weight is 233 new entries in `package-lock.json` (94 top-level installs) and about 84 MB on disk. No existing
package changed version. The 2.14 line shares Symphony's `graphql-yoga@5` (deduped), so no second yoga is installed. graphql 16 is fine: the peer range is
`^16.9 || ^17`. `@apollo/protobufjs` arrives with an install script, which npm's `allowScripts` blocks. Nothing
here needs it.

## What contradicts the plan

- **The compose CLI cannot run inside a server.** `getComposedSchemaFromConfig` calls `process.exit(1)` on a load or
  composition failure, so `fusion-composition` is used directly and `additionalTypeDefs` is re-implemented (see 2).
- **Version skew (resolved by pinning).** The spike first used `@graphql-hive/gateway-runtime@3.0.0`, released the day of
  the spike, but the REST transport (`transport-rest@0.12.5`, the latest) is still built on `transport-common@1`,
  which needed a logger adapter and a cast. Symphony now pins the mature 2.14 line (`gateway-runtime@2.14.4`,
  `transport-http@1.2.7`, `transport-common@1.1.3`), where every transport shares one `transport-common` and no
  adapter is needed. Move to 3.x once `transport-rest` is built on `transport-common@2`.
- **Merged types must be shareable.** Composition is Federation 2 semantics. Every type that is merged is marked
  `@shareable` in every source, which also hides genuine conflicts on non-key fields (two sources both claiming
  `name` with different meanings). Symphony now finds those and serves each from one source (see Concepts).
- **Shared fields need compatible types.** Federation composition compares the types of a field resolved by several
  sources, which is how the `members` clash fails. The fixtures use `String!` for `slug` on both sides. `ID!` against
  `String!` was not tested, but it is expected to fail the same way. Real upstreams may need a type-coercing
  transform.

## Graphs

Concepts first belonged to the one unified API. They now belong to a graph: some of the upstreams, composed on their
own. `server/gateway/graph-gateways.ts` runs one gateway per graph (`served-graph.ts`) and one for the unified API,
which composes the graphs' _served_ schemas and the upstreams in no graph. `assembly.ts` reads each one's sources.

- **Why layered, not one flat supergraph.** In a flat composition each upstream gets one set of renames, so it could
  not be in two graphs, two graphs could not each have a `Team`, and one upstream that fails to compose takes
  everything down. Layered, a graph that fails keeps serving what it last composed, and so does the unified API. The
  cost is a gateway per graph, and a second planning step for a query that comes in through the unified API.
- **A graph as a source.** A `graph` source has the in-process transport, and runs its documents on the graph's own
  gateway. The introspected schema of a Mesh gateway carries Mesh's own directives and `_DirectiveExtensions`, which
  another composition refuses as duplicates, so `withoutGatewayTypes` removes them first.
- **Names that clash** (`name-clashes.ts`). Without merge keys, the composer fuses two graphs' `Team` and `createTeam`
  silently, or fails with `SATISFIABILITY_ERROR`. With any merge key in the composition it is strict, and refuses a
  root field or an object type two sources resolve (`INVALID_FIELD_SHARING`). So the older source keeps a name and the
  newer's is prefixed with its source, as generated wiring in the unified API. Scalars, and enums both define the same,
  are shared. Two upstreams in no graph are left as they are. Inside a graph the same rule runs over its upstreams,
  with the concept subgraph first so the concept's API keeps its names. Merged entity types and their lookups are
  claimed before anything else and never renamed, and a merged type's field two sources give different types (once
  their own types are prefixed) is prefixed in the later source, its key field excepted.
- **Merging across graphs** is never automatic. An override in the unified API removes the generated type rename, and
  gives both graphs a merge key.
- **Recomposing.** A change recomposes the graphs it touches; a graph whose served schema changed then recomposes the
  unified API. At boot the graphs compose first, so no module is checked against a unified API without them.

## Concepts

A concept (`server/concepts/`) is one entity stored in several upstreams, its members. The concept subgraph serves
`<name>(id:)`, `<name>List(limit:, offset:)` and four mutations per concept, and the gateway merges it with the
members on `id`.

- **The id's type.** Composition wants a merged field typed the same in every source, so the concept's `id` takes
  the type its members give the field their fetch selects as `id`, and validation refuses members that differ. For
  cubicecho members that is drizzle-graphql's `UUID` scalar: the concept subgraph then declares `scalar UUID` too,
  and composition merges the declarations into one (`tests/gateway/concepts-uuid.test.ts`). Members typing ids as
  `ID` give `id: ID!`, and no `UUID` scalar appears. Every member document declares `$id` as `UUID!`, `ID!` or
  `String!`, whichever its argument takes; the generated query, list and mutations type the id the same way.
- **The member's lookup.** A member's fetch document names the root field the gateway merges through, which binds
  `$id` and nothing else: as the argument (`team(id: $id)`), or as the one field at each level of an argument's
  input object (drizzle-graphql's `workspace(where: { id: { eq: $id } })`). The merge key's `keyArg` is then the
  dotted path, `where.id.eq`, and the gateway's `@merge` builds `where: { id: { eq: $key.id } }` from it.
- **Generated names put the noun first:** `teamList`, `teamCreate`, `teamUpdate`, `teamAttach`, `teamDelete`.
  Members are often generated APIs whose root fields put the verb first (drizzle-graphql's `createTeam`,
  `updateTeam`, `deleteTeam`) or pluralize the noun (`teams`, `teamsAggregate`), with other arguments and results.
  A root field two subgraphs both resolve stops the graph composing, and wiring renames a member's lookup but no other
  root field, so the concept's names must be ones such an API never generates. A namespace object
  (`mutation { team { create } }`) was not used: its root field still needs a name of its own, the obvious ones
  (`team`, `teams`) are the members' too, and fields under it run in parallel, not one after another as root
  mutations do.
- **Listing.** A member's optional `list` document is a query whose one root field returns a list of the entities,
  selecting each `id`; it binds only `$limit: Int`. `<name>List` joins the ids every member lists, in member order
  without repeats, and reads each id on the page from every member, as `<name>(id:)` does, presence included. To
  fill page `offset`, `limit` it binds each member's `$limit` to `offset + limit`. A member whose list fails is left
  out; only when every member that lists fails is the list `UPSTREAM_FAILED`. With no list document in any member,
  the query is not generated. `limit` defaults to 50, at most 100 (`CONCEPT_LIST_DEFAULTS`).
- **Where a create lands.** `<name>Create(in:, except:)`: `in` names the apps exactly. Left out, the entity is
  created in every member whose `createByDefault` is true (the default), minus those in `except`. A concept whose
  members all keep the default lives across all its apps. Giving both arguments, or ending up with no app, is
  `BAD_USER_INPUT` before any app is called.
- **Field conflicts and `priority`.** `server/gateway/field-conflicts.ts` finds every non-key field of a merged
  type that more than one source provides once renames apply. Each is served from one source, first rule that
  applies: the concept's `priority: { <field>: <member> }`; for a shared field, the concept subgraph (its value is
  the first member, in definition order, that has the entity, which is also what drift is measured against); for an
  owned field, its owner. The other sources' copies are removed from their subgraph before composing
  (`hiddenFields` on a source, a `mapSchema` transform after the renames). Mesh's filter transform was not used
  because it marks fields `@inaccessible`, which Federation applies to the whole supergraph, and `@override` takes
  one `from` subgraph per field and needs the sanitized subgraph names. A conflict nothing settles is left to the
  gateway. Conflicts settled by a priority, and those nothing settles, are reported as `warnings` on the concept
  (`Concept.warnings`, `get_concept`) and in the graph's `status.warnings` / `get_unified_status`, with the type, field,
  sources, `priority` and `servedBy`. Warnings never stop anything being served. Saving checks that a priority's
  member gives the type that field, as its generated wiring renames it. Serving a shared field from the concept
  subgraph costs a fetch of every member when a query starts from a member's root field.
- **Member names and upstream renames.** A member's name (`app`, the upstream's name when left out) is what the
  API uses: the `<Name>App` value, the own-fields argument, the `<app><Name>` lookup field, `owner`, `priority` and
  the `app` in results. Renaming an upstream rewrites every stored member that names it to the new upstream and
  writes the old name into `app`, so the unified API keeps its names (`server/gateway/concept-service.ts`; it
  subscribes before the gateway, so the recompose sees the rewrite). Removing an upstream leaves the definitions
  alone: the concept stops being served, with a problem placed on the member, until it is edited.
