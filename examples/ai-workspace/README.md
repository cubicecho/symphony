# ai-workspace

An example package: one **Workspace** across the ai-router stack's three services, agent-router, llm-router and
mcp-router. Each service keeps its own workspaces; this package treats the three as one entity stored under one
shared UUID. A create lands in every service, or only the ones you tick, and the list shows where each workspace
exists.

> **Status: it does not install yet.** The concept engine can't express the routers' workspaces today, so the plan
> refuses the concept. See [What stops it](#what-stops-it). The package is kept as the target the engine is
> working towards, and `tests/packages/ai-workspace-example.test.ts` pins exactly where it falls short.

## What it makes

| Kind    | Key          | What                                                                                |
| ------- | ------------ | ----------------------------------------------------------------------------------- |
| Slots   | `agents`     | agent-router                                                                        |
|         | `llm`        | llm-router                                                                          |
|         | `mcp`        | mcp-router                                                                          |
| Graph   | `ai`         | `ai-workspace-ai`, over the three slots                                             |
| Concept | `workspace`  | `Workspace`, in the `ai` graph ([concepts/workspace.json](concepts/workspace.json)) |
| Module  | `workspaces` | **AI workspaces**: the list, where each exists, and a create, edit and delete form  |
| Page    | `workspaces` | **AI workspaces** (`ai-workspace-workspaces`), with the module full width           |

### The Workspace concept

| Field               | Mode   | Lives in                                      |
| ------------------- | ------ | --------------------------------------------- |
| `id`                | —      | every service, as its own id: the shared UUID |
| `name`              | shared | every service                                 |
| `slug`              | shared | every service                                 |
| `description`       | shared | every service                                 |
| `maxConcurrentRuns` | owned  | `agents`                                      |
| `llmEnabled`        | owned  | `llm`, as its `enabled`                       |
| `mcpEnabled`        | owned  | `mcp`, as its `enabled`                       |

llm-router and mcp-router both have an `enabled`, agent-router doesn't. A shared field is written to every member,
and an owned one has exactly one owner, so `enabled` is two owned fields, one per service, each aliased from that
service's `enabled`. They are also two different switches: a workspace can be on for models and off for tools.

Each member uses the routers' generic `workspace(where:)`, `createWorkspace(values:)`, `updateWorkspace(where:, set:)`
and `deleteWorkspace(where:)`, which all three have with the same shape. `createWorkspace` takes an optional `id`,
which is how the shared UUID gets in.

## Install

1. Add the three routers as upstreams, named `agent-router`, `llm-router` and `mcp-router` so the slots bind to them
   by their suggestion (or bind them by hand in the plan):

   | Upstream       | URL in `docker-compose.stack.yml` | Header                                                        |
   | -------------- | --------------------------------- | ------------------------------------------------------------- |
   | `agent-router` | `http://<host>:3100/graphql`      | `Authorization`: `Bearer <AGENT_ROUTER_ADMIN_TOKEN>`          |
   | `llm-router`   | `http://llm-router:3000/graphql`  | none: llm-router has no auth yet                              |
   | `mcp-router`   | `http://<host>:3300/graphql`      | `x-api-key`: `<MCP_ROUTER_API_KEY>`, or a key that can manage |

   Enter each credential as a Secret header, or as `${env:SYMPHONY_UPSTREAM_…}`. The package names the headers and
   never carries a value. In the web app's install dialog, **Create upstream** on an unbound slot fills in the name,
   URL and header for you.

2. Plan, then install, from GitHub:

   ```graphql
   query {
     planPackage(source: "github:cubicecho/symphony/examples/ai-workspace@main") {
       problems
       slots { key upstream { name } bindingSource missing }
     }
   }

   mutation {
     installPackage(source: "github:cubicecho/symphony/examples/ai-workspace@main") { package { name commit } }
   }
   ```

   Or from a checkout while you work on it (off when `NODE_ENV=production`):
   `file:/path/to/symphony/examples/ai-workspace`.

### Symphony has to reach llm-router

llm-router has no auth, so the stack publishes no port for it: it is reached only from inside the stack's network
(ai-router talks to it as `http://llm-router:3000`). For Symphony to bind the `llm` slot, Symphony has to run on that
network too (on the docker.lan stack, as another service in it), or llm-router has to be published to it, on a
network you trust.

## Existing workspaces

Only workspaces that share one UUID across the services are one Workspace. A workspace made in the ai-router UI, or
in each service on its own, has a different id in each, so the list shows it once per service, each present in one.
To join them, move them onto one id first: delete and recreate them here (ticking every service), or update the ids
in the services' own databases. **Attach** (ticking a service in the edit form) creates a workspace in one more
service under the id it already has, copying its shared fields.

## What stops it

These are gaps in Symphony, found while writing this package. Each is pinned by
`tests/packages/ai-workspace-example.test.ts`.

1. **`$id` must be `ID!` or `String!`.** The routers type every id as their `UUID` scalar, and GraphQL won't pass an
   `ID!` variable where a `UUID` goes. So every member document declares `$id: UUID!`, and validation refuses all
   twelve. The concept can't be saved, so the plan refuses the install. The concept's API also types its
   `Workspace.id` as `ID!`, where the routers have `UUID!`, and that is the one thing left stopping the graph from
   composing with the concept in it.
2. **A concept has no list query.** It serves one entity by id, so the module lists the ids each service has (from
   its slot) and reads each through the concept for its fields and presence.

Fixed since the package was written:

- **A member's lookup may bind `$id` inside a filter.** The routers look a workspace up through
  `workspace(where: { id: { eq: $id } })`. Wiring now merges through it, with the merge key's `keyArg` the path to
  the id, `where.id.eq`.
- **The three routers compose as one graph.** Their generated schemas share names that mean different things
  (`Provider`, `deleteProvider`, `saveWorkspace`, and more), and the concept's API shares theirs (`createWorkspace`).
  A graph now prefixes a clash with the router's name, as the unified API does between graphs: the concept keeps
  its names, then the oldest router, and a newer one's become `llmRouterDeleteProvider`, `LlmRouterProvider`,
  `agentRouterCreateWorkspace`. The `Workspace` the concept merges, and its lookups, keep theirs. The renames show
  as generated wiring on the graph's wiring page and in `get_wiring`, and a wiring override can change them.

The module itself compiles: its documents for each service against that service's schema, and its graph documents
against the API the concept generates.
