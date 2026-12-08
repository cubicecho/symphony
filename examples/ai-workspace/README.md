# ai-workspace

An example package: one **Workspace** across the ai-router stack's three services, agent-router, llm-router and
mcp-router. Each service keeps its own workspaces; this package treats the three as one entity stored under one
shared UUID. A create lands in all three, the list shows where each workspace exists, and the form also chooses what
the workspace uses in llm-router (pools and providers) and mcp-router (MCP servers).

> **Status: it installs and works.** The concept validates, the three routers and the concept compose as one graph,
> and `tests/packages/ai-workspace-example.test.ts` installs the package and creates and lists a workspace through
> it. The caveats are [existing workspaces](#existing-workspaces) and [reaching llm-router](#symphony-has-to-reach-llm-router).

## What it makes

| Kind    | Key             | What                                                                                                                         |
| ------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Slots   | `agents`        | agent-router                                                                                                                 |
|         | `llm`           | llm-router                                                                                                                   |
|         | `mcp`           | mcp-router                                                                                                                   |
| Graph   | `ai`            | `ai-workspace-ai`, over the three slots                                                                                      |
| Concept | `workspace`     | `Workspace`, in the `ai` graph ([concepts/workspace.json](concepts/workspace.json))                                          |
| Module  | `workspaces`    | **AI workspaces**: the list, where each exists, and a form with [pickers](#the-forms-pickers)                                |
|         | `llm-providers` | **LLM providers**: llm-router's providers and pools, over the `llm` slot ([setup](#setting-up-what-the-pickers-choose-from)) |
|         | `mcp-servers`   | **MCP servers**: mcp-router's servers, over the `mcp` slot ([setup](#setting-up-what-the-pickers-choose-from))               |
| Page    | `workspaces`    | **AI workspaces** (`ai-workspace-workspaces`), with the three modules full width, in that order                              |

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
which is how the shared UUID gets in. Each member's `list` document is `workspaces(limit: $limit, orderBy: { id })`,
selecting only the ids.

The concept serves `workspace(id:)`, `workspaceList(limit:, offset:)`, `workspaceCreate`, `workspaceUpdate`,
`workspaceAttach` and `workspaceDelete`. Noun first, so they never meet the routers' own `createWorkspace` and
`workspaces`. The module reads the whole list, with each workspace's presence, from `workspaceList`.

## The form's pickers

The create and edit dialog has a section per router for what the workspace uses there, beyond the concept's fields.
They are the choices ai-router's own workspace pages offer, as multi-selects:

| Section    | Picks                                                      | Read with                                  | Saved with                                    |
| ---------- | ---------------------------------------------------------- | ------------------------------------------ | --------------------------------------------- |
| llm-router | **Pools** the workspace serves                             | `pools`, and the workspace's `pools`       | `setWorkspacePools(workspaceId:, poolIds:)`   |
|            | **Providers** whose models it serves (every model of each) | `providers`, and the workspace's `members` | `setWorkspaceMembers(workspaceId:, members:)` |
| mcp-router | **Servers** behind its endpoint, `/mcp/w/<slug>`           | `servers`, and the workspace's `members`   | `saveWorkspace(input: { id, … members })`     |

The module lists the two routers as upstreams of their own beside the graph (`upstreams: ["ai", "llm", "mcp"]`), and
sends these documents to each with `gql.from('llm')` and `gql.from('mcp')`, so it never depends on the names the graph
gives the routers' clashing fields.

A save writes the concept first: `workspaceCreate` (which mints the shared id) or `workspaceUpdate`, plus
`workspaceAttach` for any service the workspace is missing from (the form says which). Then, for each router the write
reached and whose picks changed, it saves that router's picks by the workspace's id. A failure in any step is listed in
the dialog by router, and the dialog stays open. After a create that reached any service, it stays open as that
workspace's edit form, so saving again attaches it where it is missing instead of making a second one.

- **llm-router** uses `setWorkspacePools` and `setWorkspaceMembers`, both by id, rather than `saveWorkspace`, which
  keys on the slug and names pools and providers by name. A provider taken out keeps its member, switched off, with
  the models chosen for it, as ai-router does; one added serves every model. Choosing single models stays in
  llm-router's own UI.
- **mcp-router**'s `saveWorkspace` replaces the workspace with its whole member list, so the module sends the name,
  slug, description and switch the concept just wrote, and every kept server's member as stored, overrides and its own
  switch included. Overrides are set in mcp-router's own UI.
- **agent-router** has its own per-workspace link to another service, its MCP link (`setWorkspaceMcp`), but it takes
  an mcp-router endpoint URL and key, so the form leaves it to agent-router's UI.

## Setting up what the pickers choose from

The workspace form's pickers choose from what each router already has, so the page also sets those up:

- **LLM providers** (`modules/llm-providers.tsx`, alias `llm`):
  - **Providers:** name, display name, base URL, API key, extra headers, description, and whether it takes calls. The key is typed into a password box and never shown back: llm-router serves only whether one is set. Left blank on edit, it keeps the stored key, and **Clear key** removes it. A provider has no model list of its own: it serves whatever its server lists.
  - **Pools:** how they pick a target (least busy, in turn, at random), sticky conversations, load factor, and the ordered targets, each a provider and one of the models it lists now. A pool and its targets save in one `savePool`.
- **MCP servers** (`modules/mcp-servers.tsx`, alias `mcp`):
  - **Add** from a registry (searched by name), an npm or PyPI package, a program, or an HTTP address with headers and an optional OAuth client.
  - **Each row** shows the server's state, tool count, sign-in and last error, with Edit, Restart, Turn on/off, Delete (type its name), and Check sign-in / Sign out.
  - Env and header values are typed into password boxes, and a stored one shows blank: left blank, the value mcp-router already holds is sent back. mcp-router returns stored values to a key that can manage servers, so they do reach the browser, unshown.
  - **Signing in** to an OAuth server is left to mcp-router's own UI: its API does not say what its public address is, so there is nothing to link to.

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
     planPackage(
       source: "github:cubicecho/symphony/examples/ai-workspace@main"
     ) {
       problems
       slots {
         key
         upstream {
           name
         }
         bindingSource
         missing
       }
     }
   }

   mutation {
     installPackage(
       source: "github:cubicecho/symphony/examples/ai-workspace@main"
     ) {
       package {
         name
         commit
       }
     }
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
To join them, move them onto one id first: delete and recreate them here, or update the ids in the services' own
databases. Saving the edit form of a workspace missing from a service **attaches** it there: it is created in that
service under the id it already has, copying its shared fields.

## How it works with the routers

The routers are generated by drizzle-graphql, so three things about them shape the graph:

- **Ids are the `UUID` scalar.** Every member document declares `$id: UUID!`, as the routers type ids, and the
  concept's own `Workspace.id` takes its members' type, `UUID!`, so it composes with theirs.
- **A lookup binds `$id` inside a filter.** The routers look a workspace up through
  `workspace(where: { id: { eq: $id } })`. Wiring merges through it, with the merge key's `keyArg` the path to the
  id, `where.id.eq`.
- **The routers share names.** Their schemas share names that mean different things (`Provider`, `deleteProvider`,
  `saveWorkspace`, and more), and the same generic workspace fields (`createWorkspace`, `workspaces`). The graph
  prefixes a clash with the router's name: the oldest router keeps its names, and a newer one's become
  `llmRouterDeleteProvider`, `LlmRouterProvider`, `llmRouterCreateWorkspace`. The `Workspace` the concept merges,
  and its lookups, keep theirs. The renames show as generated wiring on the graph's wiring page and in
  `get_wiring`, and a wiring override can change them. The concept's own fields put the noun first
  (`workspaceCreate`, `workspaceList`), so they clash with none of the routers'.
