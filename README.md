# Symphony

One UI for the cubicecho apps: it talks to each headless server over GraphQL, and to agents over MCP.
It builds runtime web UIs over GraphQL APIs that have none of their own.

- **Upstreams.** Register a GraphQL API: its URL, plus headers kept on the server. Symphony introspects it and caches the schema. A header marked **Secret** (an API token) is encrypted at rest with `SYMPHONY_SECRET_KEY` and never served back, only whether it is set; leaving it blank on save keeps it, unless the URL now names another server (scheme, host or port), when it must be typed again: a saved secret is only ever sent to the server it was saved for. A header may instead reference a server variable, `${env:SYMPHONY_UPSTREAM_…}`.
- **REST upstreams.** A REST API with an OpenAPI 3 document is an upstream too (kind `OPENAPI`): give its base URL and its document's URL. Symphony generates a GraphQL schema from the document (one root field per `operationId`), and runs each query on a gateway of its own that makes the REST calls, with the upstream's headers. It can join a graph like any other upstream. It has no subscriptions.
- **Modules.** A module is one React (TSX) file over one or more upstreams, listed in order. Plain `gql` documents go to the first (the default), and `gql.from('<name>')` documents to another. Agents write them over MCP, and people write them in the web editor.
- **Checks.** Symphony checks every module (allowed imports, a default export, and GraphQL documents each validated against its own upstream's cached schema), then compiles it with esbuild. Errors come back with line and column, so an agent can fix them and submit again.
- **Graphs.** A graph groups upstreams that share concepts, and composes them with its own concepts into one API at `/unified/<name>/graphql`. It is also a built-in upstream by its name, so a module, or an agent writing one, can work against just that graph. One upstream may be in several graphs, and two graphs may each have a concept of the same name. Where two of a graph's upstreams use one name for different things, the API its concepts generate keeps it, then the older upstream, and the newer's is prefixed (`Provider` becomes `LlmRouterProvider`, `deleteProvider` becomes `llmRouterDeleteProvider`), as generated wiring a wiring override can change; the entity a concept merges, and its lookups, are never renamed.
- **The unified upstream.** A built-in upstream named `unified` serves every graph, and the upstreams in none, composed into one API (the schema `/unified/graphql` serves). Where two graphs use one name, the older graph keeps it and the newer's is prefixed (`Team` becomes `HomeTeam`, `createTeam` becomes `homeCreateTeam`); to merge an entity across graphs, set a wiring override on them in the unified API. Graphs and `unified` can't be edited, refreshed or deleted as upstreams, and their modules are checked again whenever a recompose changes their schema.
- **Pages.** People place modules on pages. Modules render live data through Symphony's proxy, which checks each document before it forwards it. The browser never sees an upstream's address or its credentials.

The rules a module follows, and the `symphony` runtime it imports, are in
[docs/module-contract.md](docs/module-contract.md). Agents are served the same file.

## Quick start

```sh
npm install
cp .env.example .env        # set SYMPHONY_MCP_KEY (openssl rand -hex 32)
npm run db:up               # Postgres 18 in Docker, on :5436
npm run dev                 # web on http://localhost:3000, API on :8787
npm run fixture:upstream    # optional: a sample shop API on :4100 to wrap
```

In the web app, go to **Upstreams → Add upstream** and enter `http://localhost:4100/graphql`.

## Connecting an agent

Symphony listens on the network (`HOST=0.0.0.0`), so Claude Code on another machine can reach it:

```sh
claude mcp add --transport http symphony http://<symphony-host>:3000/mcp --header "x-api-key: <SYMPHONY_MCP_KEY>"
```

Then ask for a module, for example "a module showing recent orders as a table".

**The agent's tools:** `list_upstreams`, `get_schema`, `search_schema`, `run_query`, `refresh_schema`, `list_components`, `get_component_docs`, `get_module_contract`, `check_module`, `submit_module`, `list_modules`, `get_module`, and `list_graphs` with the concept and wiring tools, which take a `graph`. People choose the graphs, in the web app.

**What it does with them:**

1. Reads the schema and the cubeui component docs.
2. Tries its queries with `run_query`.
3. Submits the module, fixing it until it compiles.

You then place the module on a page.

**Concept proposals.** A proposal is for one graph, which all its members are in. `propose_concepts` drafts concepts from the upstreams' cached schemas: object types in two
or more upstreams whose names match once a prefix or suffix is removed, each with `id: UUID!` (the scalar cubicecho APIs
type ids with) or `id: ID!`, and a Query lookup by id; the drafted documents declare `$id` as the member's argument
takes it. Fields every member has with one scalar type are shared, the rest owned; `createX` / `updateX` / `deleteX`
become member documents when their arguments map by name, and a Query field listing the type becomes the optional
list document. Each draft comes with reasons, a confidence per
decision, and the concept validator's problems. `submit_concept` stores a definition as a pending proposal (resubmit
with the returned id until it passes), and a person accepts or rejects it over the admin API
(`acceptConceptProposal`, `rejectConceptProposal`); accepting saves it as a concept.

## Network discovery

Symphony's MCP endpoint answers `server/discover` (MCP 2026-07-28) without a key, so a tool such as
[mcp-router](https://github.com/cubicecho/mcp-router) that is given or finds its URL can ask what it is: its name,
version, protocol versions and instructions. Every other call still needs the key. There is no AI Catalog or Server
Card any more.

**Advertise on the local network** with `LAN_ADVERTISE=true` (off by default): Symphony then also announces itself
over mDNS once it is listening, so it can be found without knowing its address, and says goodbye on shutdown. It
announces two services under one name and port, through
[server-kit](https://github.com/cubicecho/server-kit)'s `createLanAdvertiser`: `/mcp` as `_mcp._tcp`, naming the
`Authorization` header a call needs but never the key, and the admin API at `/graphql` as `_graphql._tcp`. **The admin
API has no sign-in**: anyone who can reach the port can read and change upstreams, modules, pages, graphs and
concepts, and announcing it tells everyone on the LAN where it is. Only turn this on where everyone on the network is
trusted to administer Symphony. mDNS needs multicast, which Docker's default bridge network drops: in a container,
use `network_mode: host` (commented in `docker-compose.yml`) for the announcement to reach the LAN.

**Find GraphQL APIs on the local network** with `LAN_DISCOVER=true` (off by default). Symphony then watches for
`_graphql._tcp` services, the ones apps advertise with
[`@cubicecho/graphql-mdns-discovery`](https://github.com/cubicecho/graphql-mdns-discovery), and lists what it finds
under **Upstreams → On your network**:

- Nothing is added on its own. **Add** opens the usual dialog with the advertised address filled in. An API that
  says it needs a header (a token, say) is shown as "Needs a token", and it can't be added until that header has a
  value. Advertisements never carry header values.
- An upstream added this way follows its API: if the API turns up at a new address, the upstream's URL moves with
  it, and its name and headers stay as you set them. Changing the URL by hand ends that.
- An API that leaves the network is shown as offline. Its upstream is kept.
- Another Symphony's own API (one whose advertisement carries `io.github.cubicecho.symphony/role` in `_meta`) is never
  offered, so two Symphonies don't wrap each other.
- The admin API has the same: `lanDiscovery` lists what was found, and `addDiscoveredUpstream` adds one.

Advertising and discovery share one mDNS socket. Anything on the LAN can advertise, so add only what you recognise:
the same trust Symphony already places in the network it listens on.

## Packages

A package is a directory in a git repository with modules, concepts and pages that Symphony installs against your
own upstreams. Its upstreams are **slots** you bind at install, and its modules call them by the slot's name, so one
package works on any instance. Install from `https://github.com/<owner>/<repo>/tree/<ref>/<path>` (pinned to the
commit the ref resolves to), plan first to see what it would create, change or delete, and update or uninstall it
later; or export what you built here as one. **A package's modules run in your page**, so install only code you trust.
The format, binding and update rules are in [docs/packages.md](docs/packages.md). A private repository needs
`SYMPHONY_GITHUB_TOKEN`. [examples/ai-workspace](examples/ai-workspace) is an example: one workspace across the
ai-router stack's three services.

## Trust model (Phase 1)

- **Single operator, self-hosted.** The web UI, the admin API at `/graphql`, the unified API at `/unified/graphql` and the graphs under `/unified/` have no sign-in. Only `/mcp` takes a key. Run Symphony on a network you trust.
- **Modules run in the page itself.** There is no iframe sandbox. The compiler only allows the imports listed in the contract, but module code can do anything page script can.
- **Packages run in the page too**, and anyone who can reach `/graphql` or `/mcp` can install one. Sign-in will gate it.
- **Header secrets.** Header values may say `${env:SYMPHONY_UPSTREAM_…}`. The reference is stored, and the value is filled in only when a request goes out. Only variables named `SYMPHONY_UPSTREAM_…` can be read, and never Symphony's own settings (`SYMPHONY_MCP_KEY`, `SYMPHONY_SECRET_KEY`, `DATABASE_URL`), because whoever can edit an upstream chooses where its headers go.

## Upgrading from Symphony 4

Header references must now name a variable starting with `SYMPHONY_UPSTREAM_`. A reference to any other
`SYMPHONY_…` variable stops resolving: the upstream's requests fail, and saving it is refused, with a message naming
the new name. Rename each such variable in `.env` and in the header that references it:

```sh
# .env, before:  SYMPHONY_SHOP_TOKEN=…
SYMPHONY_UPSTREAM_SHOP_TOKEN=…
```

and change the header from `Bearer ${env:SYMPHONY_SHOP_TOKEN}` to `Bearer ${env:SYMPHONY_UPSTREAM_SHOP_TOKEN}` in the
web app. Headers marked **Secret** are not affected.

## Upgrading from Symphony 2

Symphony 3 runs on Postgres 18 or later and has no built-in database. **It starts empty until you move your data.** The
old data stays where it was: `DATA_DIR/pg`, which in Docker is the `symphony_symphony_data` volume
(`docker volume ls`).

To move it, stop Symphony and copy that folder out. From a checkout with `npm install` run, dump the copy and load it
into the new, empty database before Symphony first starts:

```sh
node scripts/dump-pglite.ts <copy of DATA_DIR>/pg > symphony.sql
docker compose up -d --wait postgres
docker compose exec -T postgres psql -U symphony -d symphony -v ON_ERROR_STOP=1 < symphony.sql
docker compose up -d
```

## Layout

```
server/   Express + graphql-yoga + drizzle on Postgres 18 (DATABASE_URL). PGlite is for tests only
  upstreams/  introspection, OpenAPI upstreams, schema cache, proxy, header secrets
  modules/    compile pipeline (babel parse → import allowlist → gql validation → esbuild) and storage
  pages/      pages and placed items
  packages/   installable packages: manifest, GitHub and local fetch, plan, apply, export (docs/packages.md)
  concepts/   concepts as data: validation, the generated concept subgraph and its engine
  gateway/    the graphs and the unified API: graph, concept and wiring storage, field conflicts, name clashes,
              composition, and the hot-swapped gateways under /unified (docs/spike-gateway.md, "Graphs")
  mcp/        the agents' door (@cubicecho/mcp-host: MCP 2026-07-28 and 2025-era clients on one URL)
  discovery/  the mDNS announcement of /graphql and /mcp (server-kit's createLanAdvertiser), and GraphQL APIs
              found on the LAN as upstreams (@cubicecho/graphql-mdns-discovery)
  catalog/    cubeui component catalogue and docs (synced by `npm run catalog:sync`)
web/      Vite + React + TanStack Router/Query + cubeui; web/src/modules is the module runtime and loader
docs/     module-contract.md, packages.md
tests/    Vitest; tests/fixtures/upstream.ts is the sample API
```

## Scripts

`npm run check && npm test` before committing. `npm run db:generate` after changing `server/db/schema.ts`.
`npm run catalog:sync` re-copies component docs from a cubeui checkout (`CUBEUI_DIR`).

## Roadmap

- **Phase 2:**
  - per-module Tailwind CSS
  - TypeScript type-checking against generated upstream types ([#3](https://github.com/cubicecho/symphony/issues/3))
  - module versions
  - graphql-mcp per-upstream tools
  - module settings
- **Phase 3:**
  - sections and placement over MCP
  - a code editor
  - sign-in
  - schema drift detection
- **Phase 4:** a built-in "Generate module" agent through ai-router.
