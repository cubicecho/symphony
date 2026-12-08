# ai-workspace

An example package: one **Workspace** across the ai-router stack's three services, agent-router, llm-router and
mcp-router. Each service keeps its own workspaces; this package treats the three as one entity stored under one
shared UUID. A create lands in all three, the list shows where each workspace exists, and the form also chooses what
the workspace uses in agent-router (the agents it may run, its keys, and its links to the workspace's tools and
models), llm-router (pools and providers) and mcp-router (MCP servers).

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
|         | `agent-setup`   | **Agents**: agent-router's providers and agents, over the `agents` slot ([setup](#setting-up-what-the-pickers-choose-from))  |
| Page    | `workspaces`    | **AI workspaces** (`ai-workspace-workspaces`), with the four modules full width, in that order                               |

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

| Section      | Picks                                                      | Read with                                  | Saved with                                     |
| ------------ | ---------------------------------------------------------- | ------------------------------------------ | ---------------------------------------------- |
| agent-router | **Agents** the workspace may run                           | `agents`, and the workspace's `agents`     | `createWorkspaceAgent`, `deleteWorkspaceAgent` |
| llm-router   | **Pools** the workspace serves                             | `pools`, and the workspace's `pools`       | `setWorkspacePools(workspaceId:, poolIds:)`    |
|              | **Providers** whose models it serves (every model of each) | `providers`, and the workspace's `members` | `setWorkspaceMembers(workspaceId:, members:)`  |
| mcp-router   | **Servers** behind its endpoint, `/mcp/w/<slug>`           | `servers`, and the workspace's `members`   | `saveWorkspace(input: { id, … members })`      |

The module lists the three routers as upstreams of their own beside the graph (`upstreams: ["ai", "llm", "mcp",
"agents"]`), and sends these documents to each with `gql.from('agents')`, `gql.from('llm')` and `gql.from('mcp')`, so it never depends on the names the graph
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
  switch included. Overrides are set in mcp-router's own UI. A new workspace starts with every server that is on
  ticked, so it serves what the global set does until it is narrowed; an edit starts with what mcp-router holds.
- **agent-router** links the workspace to each agent it may run: a link is made for each agent added and deleted for
  each taken out. Its section also shows where an OpenAI client calls them (agent-router's `publicUrl` + `/v1`, or
  "agent-router's address + /v1" when `AGENT_ROUTER_PUBLIC_URL` is unset), and the workspace's **keys**: each by name,
  the start of its secret, when it was made and when it ends, with **Revoke**. **Make key** takes a name and shows the
  secret `createWorkspaceKey` returns once, with a copy button; agent-router never serves it again. Keys need the
  workspace to be in agent-router, so a create that reached agent-router leaves the dialog open as the edit form.
- **agent-router's links**, saved after the other routers' picks, one step after another, each failure its own line
  (`agent-router: LLM provider: …`, `agent-router: MCP link: …`):
  - **Models:** when the workspace is in llm-router and agent-router has no provider `llm-<slug>` at
    `http://llm-router:3000/w/<slug>/v1`, `setProvider` makes it. That is llm-router's endpoint for the workspace,
    limited to its members, allowed models and pools, so its agents can use models as `llm-<slug>/<model>`. A slug
    that can't make a provider name is skipped with a note. After a slug change the old provider stays, as agents
    may still use it.
  - **Tools:** when the workspace is in mcp-router and agent-router's link is missing or points elsewhere,
    `setWorkspaceMcp` links it to `http://mcp-router:3000/mcp/w/<slug>`. The section shows the link, the servers it
    lists and whether a key is stored. mcp-router's /mcp takes no client without a key (unless `routerStatus.mcpOpen`),
    so until agent-router stores one for the workspace the section asks for the **mcp-router API key**: paste the
    stack's `MCP_ROUTER_API_KEY`. agent-router stores it for this workspace (it needs `AGENT_ROUTER_SECRET_KEY`) and
    never shows it again; later saves leave it out and keep it. Left empty, the save skips the link and says the tools
    aren't linked yet.
  - Both addresses are the routers' names inside the ai-router stack, where agent-router reaches them; another setup
    changes `MCP_ROUTER_URL` and `LLM_ROUTER_URL` in the module.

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

- **Agents** (`modules/agent-setup.tsx`, alias `agents`):
  - **Providers:** name, base URL and API key (`setProvider`), kept by name, so a name can't change. Point one at
    llm-router: inside the stack, `http://llm-router:3000/v1`, or `http://llm-router:3000/w/<slug>/v1` for one
    workspace's models. Until one is set, no agent can run.
  - **Agents:** a `cubicecho.agent/2` document from a name (its `id`, which apps send as `model`), a display name, a
    model (`<provider>/<model>`, suggested from `offeredModels`) and a system prompt. An edit saves a new revision
    (`saveAgent`), which goes live at once, and keeps the rest of the live document: only the name, the model and the
    first system part change. A row shows the live revision's warnings, such as a model nothing offers.

## Testing with an OpenAI client

agent-router's `/v1` is OpenAI-compatible, so a client such as min-agent can call a workspace's agents:

1. In **Agents**, press **Link llm-router**: it makes llm-router agent-router's provider at `http://llm-router:3000/v1`, its address inside the ai-router stack (**Other address…** for another). Then add an agent whose model is one of its models.
2. In **AI workspaces**, create or edit a workspace, pick its servers under mcp-router and the agent under
   agent-router. The first time, paste the stack's `MCP_ROUTER_API_KEY` into **mcp-router API key**. Save: the
   workspace's tools (its mcp-router endpoint) and models (`llm-<slug>/<model>`) are linked in agent-router. Then
   **Make key** and copy the key.
3. Point the client at it:

   | Setting  | Value                                                                                        |
   | -------- | -------------------------------------------------------------------------------------------- |
   | Base URL | agent-router's address + `/v1`, as the form shows it (such as `http://agent-router:3100/v1`) |
   | API key  | the workspace key (`air_…`), sent as `Authorization: Bearer`                                 |
   | Model    | the agent's name, not a provider's model                                                     |

   ```bash
   curl -s http://<agent-router>:3100/v1/chat/completions \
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
