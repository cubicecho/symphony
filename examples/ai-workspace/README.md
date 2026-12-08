# ai-workspace

An example package: one **Workspace** across the ai-router stack's three services, agent-router, llm-router and
mcp-router. Each service keeps its own workspaces; this package treats the three as one entity stored under one
shared UUID. A create lands in all three, the list shows each workspace's status, and each workspace's page chooses
what it uses in llm-router (pools and providers), mcp-router (MCP servers) and agent-router (the agents it may run,
its keys, and its links to the workspace's models and tools). The package installs it as one app in four tabs.

> **Status: it installs and works.** The concept validates, the three routers and the concept compose as one graph,
> and `tests/packages/ai-workspace-example.test.ts` installs the package and creates and lists a workspace through
> it. The page needs a Symphony with page layouts: it is a `"layout": "tabs"` page. The caveats are
> [existing workspaces](#existing-workspaces) and [reaching llm-router](#symphony-has-to-reach-llm-router).

## What it makes

| Kind    | Key             | What                                                                                                    |
| ------- | --------------- | ------------------------------------------------------------------------------------------------------- |
| Slots   | `agents`        | agent-router                                                                                            |
|         | `llm`           | llm-router                                                                                              |
|         | `mcp`           | mcp-router                                                                                              |
| Graph   | `ai`            | `ai-workspace-ai`, over the three slots                                                                 |
| Concept | `workspace`     | `Workspace`, in the `ai` graph ([concepts/workspace.json](concepts/workspace.json))                     |
| Module  | `workspaces`    | **Workspaces**: the list, and [a page per workspace](#a-workspaces-page) with four sub-tabs             |
|         | `llm-providers` | **Models**: llm-router's providers and pools, over the `llm` slot ([setup](#what-workspaces-pick-from)) |
|         | `mcp-servers`   | **Tools**: mcp-router's servers, over the `mcp` slot ([setup](#what-workspaces-pick-from))              |
|         | `agent-setup`   | **Agents**: agent-router's agents, over the `agents` slot ([setup](#what-workspaces-pick-from))         |
| Page    | `workspaces`    | **AI workspaces** (`ai-workspace-workspaces`), laid out as tabs, one per module, in that order          |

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

## A workspace's page

**Workspaces** lists every workspace with its status: **Ready**, or **Needs attention** with a checklist (missing
from a service, holding other details there, or tools not linked in agent-router). **New workspace** takes a name, a
slug and a description and writes the workspace to all three services with defaults: every mcp-router server that is
on, the agent-router links below, no agents. It then opens the workspace's page (`/w/<id>/<tab>`), which lists any
step that failed. Each sub-tab has its own **Save**:

| Sub-tab           | Chooses                                                                       | Saved with                                                                                                |
| ----------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| **General**       | name, slug, description, max concurrent runs, model calls and tools on or off | `workspaceUpdate`, and `workspaceAttach` for a service it is missing from                                 |
| **Models**        | the **pools** it serves, and the **providers** whose models it serves         | llm-router's `setWorkspacePools`, `setWorkspaceMembers`, by id                                            |
| **Tools**         | the **servers** behind its endpoint, `/mcp/w/<slug>`                          | mcp-router's `saveWorkspace(input: { id, … members })`                                                    |
| **Agents & keys** | the **agents** it may run, and its **keys**                                   | agent-router's `createWorkspaceAgent`, `deleteWorkspaceAgent`, `createWorkspaceKey`, `revokeWorkspaceKey` |

The module lists the three routers as upstreams of their own beside the graph (`upstreams: ["ai", "llm", "mcp",
"agents"]`), and sends the sub-tabs' documents to each with `gql.from('agents')`, `gql.from('llm')` and
`gql.from('mcp')`, so it never depends on the names the graph gives the routers' clashing fields.

- **Models:** a provider taken out keeps its member, switched off, with the models chosen for it, as ai-router does;
  one added serves every model. Choosing single models stays in llm-router's own UI.
- **Tools:** `saveWorkspace` replaces the workspace with its whole member list, so the tab sends the shared fields
  and every kept server's member as stored, overrides and its own switch included. Overrides are set in mcp-router's
  own UI.
- **Agents & keys** shows where an OpenAI client calls the agents (agent-router's `publicUrl` + `/v1`, or
  `http://agent-router:3100/v1` inside the stack and `http://<host>:3100/v1` outside it when `AGENT_ROUTER_PUBLIC_URL`
  is unset), and the keys: each by name, the start of its secret, when it was made and when it ends, with **Revoke**.
  **New key** shows the secret `createWorkspaceKey` returns once, with a copy button; agent-router never serves it
  again.

### agent-router's links

Saving General, Tools or Agents & keys (and creating a workspace) makes sure agent-router can reach the workspace's
models and tools. Each is set only when agent-router lacks it, and each failure is its own line:

- **Shared models:** a provider `llm-router` at `http://llm-router:3000/v1`, which every agent may use as
  `llm-router/<model>`.
- **The workspace's models:** when the workspace is in llm-router, a provider `llm-<slug>` at
  `http://llm-router:3000/w/<slug>/v1`, llm-router's endpoint limited to the workspace's members, allowed models and
  pools, used as `llm-<slug>/<model>`. A slug that can't make a provider name is skipped. After a slug change the old
  provider stays, as agents may still use it.
- **Tools:** when the workspace is in mcp-router, `setWorkspaceMcp` links it to `http://mcp-router:3000/mcp/w/<slug>`.
  mcp-router's /mcp takes no client without a key (unless `routerStatus.mcpOpen`), so until agent-router stores one
  for the workspace the Tools sub-tab asks for the **mcp-router API key**: paste the stack's `MCP_ROUTER_API_KEY`.
  agent-router stores it for this workspace (it needs `AGENT_ROUTER_SECRET_KEY`) and never shows it again.

The addresses are the routers' names inside the ai-router stack, where agent-router reaches them; another setup
changes `MCP_ROUTER_URL` and `LLM_ROUTER_URL` in the module.

## What workspaces pick from

The other three tabs set up what a workspace's sub-tabs choose from:

- **Models** (`modules/llm-providers.tsx`, slot `llm`):
  - **Providers:** name, display name, base URL, API key, extra headers, description, and whether it takes calls. The
    key is typed into a password box and never shown back: llm-router serves only whether one is set. Left blank on
    edit, it keeps the stored key, and **Clear key** removes it. A provider serves whatever its server lists.
  - **Pools:** how they pick a target (least busy, in turn, at random), sticky conversations, load factor, and the
    ordered targets, each a provider and one of the models it lists now. A pool and its targets save in one
    `savePool`.
- **Tools** (`modules/mcp-servers.tsx`, slot `mcp`):
  - **Add** from a registry (searched by name), an npm or PyPI package, a program, or an HTTP address with headers
    and an optional OAuth client.
  - **Each row** shows the server's state, tool count, sign-in and last error, with Edit, Restart, Turn on/off,
    Delete (type its name), and Check sign-in / Sign out.
  - Env and header values are typed into password boxes, and a stored one shows blank: left blank, the value
    mcp-router already holds is sent back. mcp-router returns stored values to a key that can manage servers, so they
    do reach the browser, unshown.
  - **Signing in** to an OAuth server is left to mcp-router's own UI: its API does not say its public address.
- **Agents** (`modules/agent-setup.tsx`, slot `agents`): each agent is a `cubicecho.agent/2` document from a name (its
  `id`, which apps send as `model`), a display name, a model and a system prompt. The model is picked from
  `offeredModels`: the shared ones (`llm-router/<model>`) first, then each workspace's own (`llm-<slug>/<model>`).
  Saving makes the shared `llm-router` provider first if agent-router lacks it. An edit saves a new revision
  (`saveAgent`), which goes live at once and keeps the rest of the live document. A row shows the live revision's
  warnings, such as a model nothing offers.

## Testing with an OpenAI client

agent-router's `/v1` is OpenAI-compatible, so a client such as min-agent can call a workspace's agents:

1. In **Agents**, **New agent**: a name and a shared model.
2. In **Workspaces**, **New workspace**. On its page's **Tools** sub-tab, paste the stack's `MCP_ROUTER_API_KEY` into
   **mcp-router API key** if it asks, and save.
3. On **Agents & keys**, pick the agent, save, then **New key** and copy the key.
4. Point the client at it:

   | Setting  | Value                                                                      |
   | -------- | -------------------------------------------------------------------------- |
   | Base URL | `http://agent-router:3100/v1` inside the stack, or `http://<host>:3100/v1` |
   | API key  | the workspace key (`air_…`), sent as `Authorization: Bearer`               |
   | Model    | the agent's name, not a provider's model                                   |

   ```bash
   curl -s http://<host>:3100/v1/chat/completions \
     -H "authorization: Bearer $AGENT_ROUTER_KEY" -H 'content-type: application/json' \
     -d '{"model":"helper","messages":[{"role":"user","content":"Say hello."}]}'
   ```

`GET /v1/models` lists the agents the key may run. A 404 `model_not_found` means the agent is not one the workspace
may run; a 503 `no_worker` means nothing offers the agent's model (check its provider).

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
databases. Saving **General** for a workspace missing from a service **attaches** it there: it is created in that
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
