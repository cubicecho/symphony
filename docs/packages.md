# Packages

A package is a directory, usually in a git repository, holding modules, concepts and pages that Symphony installs
against your own upstreams. Install one to get a ready-made UI over a set of services; build modules and pages in
Symphony and export them to make one.

## Trust

**A package's modules run in the browser of everyone who opens Symphony**, with the same access to your upstreams
as any module you write yourself. Install only packages whose code you trust, and read the plan first.

There is no install gate yet: anyone who can reach Symphony's admin API or MCP endpoint can install a package, as
they can already save a module. When sign-in arrives, it decides who may install, in one place
(`guardPackageAdmin` in `server/packages/package-service.ts`).

## The format

```text
symphony-package.json
modules/<key>.tsx
concepts/<key>.json
```

`symphony-package.json`:

```json
{
  "name": "ai-workspace",
  "version": "0.1.0",
  "description": "Workspaces over the agent router.",
  "slots": {
    "agents": {
      "description": "The agent router.",
      "requires": ["Query.workspace", "Mutation.createWorkspace"],
      "suggest": { "name": "agent-router", "url": "http://agent-router.lan/graphql", "headers": ["Authorization"] }
    },
    "llm": { "requires": ["Query.models"] }
  },
  "graphs": [{ "key": "ai", "slots": ["agents", "llm"] }],
  "concepts": [{ "key": "workspace", "graph": "ai", "file": "concepts/workspace.json" }],
  "wiring": [{ "graph": "ai", "source": "llm", "override": { "renames": { "types": { "Model": "LlmModel" } } } }],
  "modules": [
    {
      "key": "workspaces",
      "file": "modules/workspaces.tsx",
      "name": "Workspaces",
      "description": "Every workspace and its agents.",
      "upstreams": ["ai", "agents"]
    }
  ],
  "pages": [{ "key": "ai", "title": "AI", "items": [{ "module": "workspaces", "columnSpan": 2 }] }]
}
```

| Field              | Means                                                                                                                                                        |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name`             | Lowercase letters and digits joined by dashes, at most 24 characters. It prefixes everything the package makes.                                              |
| `version`          | Any string; shown in the plan and the package list.                                                                                                          |
| `slots`            | The upstreams the package needs, by key. Each is bound to one of your upstreams at install.                                                                  |
| `slots.*.requires` | Schema coordinates (`Type.field`) the bound upstream must have. The install is refused without them.                                                         |
| `slots.*.suggest`  | What to bind it to, or create: a name, URL, kind (`graphql` or `openapi`) and the **names** of the headers it needs. A package never carries a header value. |
| `graphs`           | Graphs the package makes, each grouping some of its slots' upstreams. Named `name` when given, otherwise `<package>-<key>`.                                  |
| `concepts`         | Concept definitions, one JSON file each, saved in one of the package's graphs. Each member's `upstream` is a slot key.                                       |
| `wiring`           | Wiring overrides for the package's graphs, one per source: `graph` key, `source` (a slot key or `concepts`), `override`.                                     |
| `modules`          | One TSX file each. `upstreams` lists slot or graph keys, the default first.                                                                                  |
| `pages`            | Pages the package makes, slugged `<package>-<key>`, with its modules placed on them in order.                                                                |
| `pages.*.layout`   | `grid` (modules side by side, each at its own width) or `tabs` (one module at a time, a tab each, full width). Left out: `grid`.                             |

Every key is lowercase letters and digits joined by dashes, except slot keys, which follow upstream names' rules.
Files are named relative to the package root and can't leave it.

## Slots and aliases

A module calls its upstreams by **alias**: `gql.from('agents')` in the example goes to whatever the `agents` slot is
bound to, and a plain `gql` document to the first in its list (the `ai` graph). The aliases are the slot and graph
keys, so a package's source never names one instance's upstreams.

A concept's members are rewritten from slot keys to the bound upstreams' names when it is installed. Each member
keeps its slot key as its `app` name, so the API the graph serves names it the same whatever it is bound to.

## Wiring

A graph's wiring says how each source's types and fields are renamed and which keys entities merge on
(`get_wiring` and `set_wiring_override` over MCP). A package carries the overrides its graphs need, one per source,
in `wiring`:

| Field      | Means                                                                                                                                                             |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `graph`    | A graph key of the package.                                                                                                                                       |
| `source`   | A slot key of that graph, or `concepts` for the graph's concept subgraph (served as `symphony_concepts`).                                                         |
| `override` | `renames` (`types`, and `fields` keyed `Type.field`), `mergeKeys` and `removeMergeKeys`, as `set_wiring_override` takes them. No `upstream`: the source names it. |

At install a slot key is rewritten to the name of the upstream it is bound to, as concept members are, and the
override is checked as `set_wiring_override` checks one. The package owns the overrides it writes: an update replaces
them and drops those its new version no longer has, and an uninstall removes them. An override set by hand on a source
the package's wiring names is replaced by the package's; one you set on another source of a package graph stays until
the graph goes. Each shows in the plan as a **wiring** change, named `<source> in <graph>`.

## Binding

`planPackage` (admin API) or `plan_package` (MCP) fetches the package and binds each slot, in this order:

1. the upstream named in `bindings` (by id or name);
2. the upstream it was bound to before, for an installed package;
3. an upstream named as the slot's `suggest.name`;
4. an upstream named as the slot key.

Each slot of the plan says which of these picked its upstream, as `bindingSource`: `GIVEN`, `STORED`, `SUGGESTED`,
`SLOT_NAME`, or `NONE` when it is not bound (`given`, `stored`, `suggested`, `slot-name` and `none` in
`plan_package`). The last two are guesses by name, and the web app marks them so you can check them before installing.

A slot can't bind to a graph or the unified API: graphs are the package's own. To create an upstream a slot
suggests, add it first (`save_upstream` over MCP), entering its secret there as a Secret header, or as a reference
to a server variable, `${env:SYMPHONY_UPSTREAM_…}`. In the web app's install dialog, an unbound slot with a
suggestion has **Create upstream**: it opens the upstream form filled with the suggested name, URL and kind, and a
blank Secret row for each header it names; once saved, the plan is made again with the slot bound to it. Installing
never creates an upstream by itself.

## The plan

A plan writes nothing. It lists:

- each slot, the upstream it binds to, and the `requires` coordinates that upstream lacks;
- each graph, concept, wiring override, module and page as **create**, **update**, **unchanged** or **delete** (the package made it,
  and its manifest no longer has it);
- each module compiled against the bound schemas, with its errors. A module over a package graph that is new or
  changing is only parsed here; it is checked again once the graph composes;
- modules **edited locally** since the package wrote them, which an install would overwrite;
- the **problems** that block the install: an unbound slot, missing coordinates, a concept that does not fit its
  members, a name or slug another graph, module or page already has.

A module that does not compile does not block the install: it is stored failing, as a submitted one is.

## Install, update, uninstall

- **Install** applies the plan in one transaction, then announces the graph and concept changes, so the gateways
  recompose and modules are checked again. Installing a package that is already installed updates it; installing
  the same version again changes nothing.
- **Update** fetches the package again from where it was installed, at its ref or a new one. What the new version
  no longer has is deleted, local edits to its modules are overwritten, and its pages hold exactly what the manifest
  places, in its layout (items you added to a package page go, and a layout you changed goes back).
- An installed package's `bindings` keep each slot's `upstreamId` even after that upstream is deleted; its `upstream`
  is then null, and the package list says which slot lost its upstream. `PackagePlan.installedRef` is the ref the
  installed package was fetched at, which an update keeps unless given another.
- **Uninstall** deletes every graph, concept, wiring override, module and page the package made. Your upstreams stay. It is refused
  while a module from outside the package is written against one of its graphs.

## Sources

| Source                                                | Means                                                                                |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `https://github.com/<owner>/<repo>`                   | The repository root, at its default branch.                                          |
| `https://github.com/<owner>/<repo>/tree/<ref>/<path>` | A directory at a branch, tag or commit.                                              |
| `github:<owner>/<repo>[/<path>][@<ref>]`              | The same, shorter.                                                                   |
| `file:<absolute dir>`                                 | A directory on the server, for developing a package. Off when `NODE_ENV=production`. |

A git ref is resolved to its commit through GitHub's API, and that commit's tarball is downloaded, so an install is
pinned: the commit is shown in the package list, and an update says which commit it moves to. A private repository
needs `SYMPHONY_GITHUB_TOKEN` (read access to contents), which also raises GitHub's rate limit. Downloads and packages
are held to the limits in `PACKAGE_DEFAULTS` (`server/core/defaults.ts`): 25 MB of tarball, 2 MB and 200 files of
package.

## Export

`exportPackage` (admin API) or `export_package` (MCP) takes modules (by id or slug), pages (by slug; the modules on
them come too) and concepts (by id), and writes the package: each upstream they read becomes a slot named by the
alias the modules call it by, with a suggestion naming the upstream, its URL and its header names; each graph becomes
a package graph, and its wiring overrides (yours or a package's) its `wiring` entries. A page's `layout` is written only when it is
`tabs`. The admin API also returns the files as a `.tar.gz`, with the package's `name` and `version`; the
web app downloads it as `<name>-<version>.tar.gz`. Commit the files to a repository to share them.

## Example

Develop locally, then install from GitHub:

```graphql
query {
  planPackage(source: "file:/home/me/packages/ai-workspace", bindings: [{ slot: "agents", upstream: "agent-router" }]) {
    canApply
    problems
    changes {
      kind
      key
      action
      locallyModified
      compileErrors {
        message
      }
    }
  }
}

mutation {
  installPackage(source: "github:me/symphony-packages/ai-workspace@v0.1.0") {
    package {
      name
      version
      commit
    }
  }
}
```

## Examples

[examples/ai-workspace](../examples/ai-workspace) is one Workspace across agent-router, llm-router and mcp-router,
stored in each under one shared UUID: three slots, a graph over them, the Workspace concept, a module and a page.
Its README says how to install it (`github:cubicecho/symphony/examples/ai-workspace@main`) and how the graph
handles the routers' UUID ids, filter lookups and shared names.
