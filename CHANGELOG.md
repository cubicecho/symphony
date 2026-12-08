# [7.2.0](https://github.com/cubicecho/symphony/compare/v7.1.0...v7.2.0) (2026-12-08)

### Bug Fixes

* **examples:** a create that reached a service turns the ai-workspace dialog into its edit form ([687f814](https://github.com/cubicecho/symphony/commit/687f81459bb677dcf81fc3718c0699c004a21fc9))
* **examples:** Create waits for mcp-router's servers, which a new workspace starts with ([8f78548](https://github.com/cubicecho/symphony/commit/8f7854876251e8bba4eb251345ecf56a14f5d67e))
* **examples:** save an empty workspace description as '', in a dialog form ([2306b83](https://github.com/cubicecho/symphony/commit/2306b835740839745e5b940fec9dfdc9c026483f))
* **examples:** the LLM providers query fits llm-router's cost limit ([9cc3f73](https://github.com/cubicecho/symphony/commit/9cc3f7307b22c8500b4dec446759438f2795caec))

### Features

* **examples:** link a workspace's tools and models in agent-router on save ([cea1f83](https://github.com/cubicecho/symphony/commit/cea1f83610d10c7adca8640ed8c7c61e9fdee100))
* **examples:** link llm-router as agent-router's provider in one press ([b18f7f9](https://github.com/cubicecho/symphony/commit/b18f7f993ed58d6a088c3017a91f3a8507b09e0e))
* **examples:** pick a workspace's agents and make its keys in agent-router, and set up agents, in the ai-workspace package ([8c85ef2](https://github.com/cubicecho/symphony/commit/8c85ef2b3ff381a2630fcda948532707e815ea4a))
* **examples:** pick a workspace's pools, providers and MCP servers in the ai-workspace form ([1b9ed81](https://github.com/cubicecho/symphony/commit/1b9ed8191960bbdf13f47844d5d2b3404666bfa8))
* **examples:** set up llm-router providers and pools, and mcp-router servers, in the ai-workspace package ([6a10b39](https://github.com/cubicecho/symphony/commit/6a10b397efebaf8a769941f281f8167ef1e4a87d))
* **examples:** the ai-workspace package as one app in four tabs ([81b0346](https://github.com/cubicecho/symphony/commit/81b034670b668e768ad35520ef67778bcd6e85cc))

# [7.1.0](https://github.com/cubicecho/symphony/compare/v7.0.1...v7.1.0) (2026-12-08)

### Features

* **pages:** draw a TABS page as tabs, one per item, the open one in the URL ([3698887](https://github.com/cubicecho/symphony/commit/3698887afb83ad52f13df882861d9ae289bc5045))
* **pages:** store a page's layout, grid or tabs, and serve it over GraphQL, MCP and packages ([2c6f0cc](https://github.com/cubicecho/symphony/commit/2c6f0cc85130e2ee4d8226c525fb4b2b1c2e0db9))
* **pages:** the page layout contract: PageLayout GRID or TABS on Page and SavePageInput ([58a6ff1](https://github.com/cubicecho/symphony/commit/58a6ff111cafbe3e1565bb23abbc0566e4088af4))

## [7.0.1](https://github.com/cubicecho/symphony/compare/v7.0.0...v7.0.1) (2026-12-08)

### Bug Fixes

* **examples:** the ai-workspace buttons press on onClick ([9d960e9](https://github.com/cubicecho/symphony/commit/9d960e9dbb6cc5220b4340dc97cf5a70bf7d5cbb))

# [7.0.0](https://github.com/cubicecho/symphony/compare/v6.0.0...v7.0.0) (2026-12-08)

* feat(concepts)!: name generated mutations noun first ([0c43f99](https://github.com/cubicecho/symphony/commit/0c43f99eee2e54e7d3fa3cac01125a314f67893b))

### Bug Fixes

* **concepts:** mint concept ids as UUIDv7, like cubicecho servers store ([3c7d471](https://github.com/cubicecho/symphony/commit/3c7d4710f48161f3218c0f24bba6767f98f82886))
* **concepts:** type concept ids as the UUID scalar cubicecho APIs use ([2bbc899](https://github.com/cubicecho/symphony/commit/2bbc899f220c72631f035187a07f6fff4c41cc7a))

### Features

* **concepts:** list a concept's entities across its members ([9c9deb7](https://github.com/cubicecho/symphony/commit/9c9deb7b5cc5a1af56c070eaaad1272a775cd5be))
* **examples:** ai-workspace package over agent-router, llm-router and mcp-router ([d3cb099](https://github.com/cubicecho/symphony/commit/d3cb09943cd80725706a58f9e373a5357ab5c66b))
* **graphs:** prefix the names a graph's upstreams share ([5d6c789](https://github.com/cubicecho/symphony/commit/5d6c7892757109ac9e8aab7bbab67588c6ef0670))
* **packages:** packages carry wiring overrides for their graphs ([38d7c91](https://github.com/cubicecho/symphony/commit/38d7c91d4042690908d9a720a03536470fdd81cf))
* **wiring:** merge through a lookup that binds $id inside a filter ([6a0ebdb](https://github.com/cubicecho/symphony/commit/6a0ebdb82de14a43734a1b5b779371a166a95077))

### BREAKING CHANGES

* clients calling createX/updateX/attachX/deleteX on a
  concept must call xCreate/xUpdate/xAttach/xDelete.

# [6.0.0](https://github.com/cubicecho/symphony/compare/v5.0.0...v6.0.0) (2026-12-08)

### Bug Fixes

* backfill module slugs as slugOf makes them, within the longest slug ([8b35661](https://github.com/cubicecho/symphony/commit/8b35661694a44e338337084f6e70548ed0a3a74e))
* slugs drop accents and stay within their length limit ([8eb1200](https://github.com/cubicecho/symphony/commit/8eb1200f3eb062f0a8ebd88be00c771ba73d4e7b))

### Features

* **db:** packages table, module slugs and upstream aliases ([40e80c6](https://github.com/cubicecho/symphony/commit/40e80c67d496b8b9c8b0381f4e3cb50237420744))
* **graphql:** serverStatus says whether secret headers can be sealed ([6fa810d](https://github.com/cubicecho/symphony/commit/6fa810d49569e4082426d801d2c69913a6cb9eda))
* **mcp:** tools to set an instance up and lay out its pages ([5c1a2d6](https://github.com/cubicecho/symphony/commit/5c1a2d6af4c31f6ef347136f0e265492a082f84a))
* **modules:** upstream aliases and slug upserts ([34002ba](https://github.com/cubicecho/symphony/commit/34002ba5e7222aaf4228cc76dcc637a2c499adc5))
* **packages:** admin API and MCP tools for packages ([cb98093](https://github.com/cubicecho/symphony/commit/cb98093fa9fee4fd65b1a9b51a0d481789479329))
* **packages:** fetch, plan, apply, export and uninstall packages ([798a05d](https://github.com/cubicecho/symphony/commit/798a05d33c5e6bcf4de5ea1a1a3a8067181a5e0a))
* **packages:** tell how a slot was bound, the installed ref, and an export's name ([e217d30](https://github.com/cubicecho/symphony/commit/e217d30dc71ee956072213745dce702d4522f4aa))
* save upstreams, graphs and pages by name or slug ([b0515b2](https://github.com/cubicecho/symphony/commit/b0515b202882c0a97e00c15ab705e921969e6f80))
* **web:** create an upstream from a slot's suggestion, and mark guessed bindings ([86fdd6e](https://github.com/cubicecho/symphony/commit/86fdd6e167c573307bd4fe3c227ff9ab52fc2831))
* **web:** first-run checklist on Home, and a secret-key notice ([3fd60ce](https://github.com/cubicecho/symphony/commit/3fd60ce80c07ebfdffffe631085c60341608e7b8))
* **web:** package operations, hooks and plan helpers ([bb7cc90](https://github.com/cubicecho/symphony/commit/bb7cc90812a4b39b277bac2185c59ceb942c03be))
* **web:** Packages page to install, update, uninstall and export packages ([a6537d8](https://github.com/cubicecho/symphony/commit/a6537d87483d3bbd21cb6ae495fc3ad05b139e37))

### BREAKING CHANGES

* **modules:** ModuleRecord.upstreamIds is replaced by

# [5.0.0](https://github.com/cubicecho/symphony/compare/v4.0.0...v5.0.0) (2026-12-05)

* fix!: let header references read only SYMPHONY_UPSTREAM_ variables ([9f0b5a4](https://github.com/cubicecho/symphony/commit/9f0b5a4a032f1a96d0415189c1c079466afec31e))

### Bug Fixes

* keep stored secret headers with the server they were saved for ([0e91430](https://github.com/cubicecho/symphony/commit/0e914306acaae8377eef3939298ab2df8871f734))

### BREAKING CHANGES

* a header reference to any other SYMPHONY_... variable no
  longer resolves; requests to that upstream fail and saving it is
  refused. Rename the variable in .env with SYMPHONY_UPSTREAM_ in place of
  SYMPHONY_ (SYMPHONY_SHOP_TOKEN -> SYMPHONY_UPSTREAM_SHOP_TOKEN) and
  change the header to ${env:SYMPHONY_UPSTREAM_SHOP_TOKEN}. Headers marked
  Secret are not affected.

# [4.0.0](https://github.com/cubicecho/symphony/compare/v3.5.0...v4.0.0) (2026-12-05)

* feat!: move to server-kit 0.20 and announce /mcp for server/discover ([ad8e637](https://github.com/cubicecho/symphony/commit/ad8e637c5fa434d5658110c67fa351934eedd589))

### Features

* keep secret upstream headers encrypted in Symphony ([e2e4811](https://github.com/cubicecho/symphony/commit/e2e4811163ebd6533470f341c7aebb1d4ddea75f))
* serve /mcp on @cubicecho/mcp-host, for both protocol eras ([e6592ba](https://github.com/cubicecho/symphony/commit/e6592bac8309bf4005e1f8b32f410442beae30f0))

### BREAKING CHANGES

* /.well-known/ai-catalog.json and /mcp/server-card are no
  longer served. Discover Symphony over mDNS and ask /mcp with
  server/discover instead.

# [3.5.0](https://github.com/cubicecho/symphony/compare/v3.4.0...v3.5.0) (2026-12-04)

### Features

* add REST APIs described by OpenAPI as upstreams ([1d2e925](https://github.com/cubicecho/symphony/commit/1d2e92500333ed9232e8f5a8e022c65856fafad5))

# [3.4.0](https://github.com/cubicecho/symphony/compare/v3.3.0...v3.4.0) (2026-12-02)

### Features

* stream subscriptions through graphs over SSE ([4da6c6a](https://github.com/cubicecho/symphony/commit/4da6c6a569b9b8f0f953efe3c1e6ad09bb4d0a45))

# [3.3.0](https://github.com/cubicecho/symphony/compare/v3.2.0...v3.3.0) (2026-12-02)

### Features

* let agents refresh an upstream's schema over MCP ([7b70782](https://github.com/cubicecho/symphony/commit/7b7078223bdf5ee679fad7c1d422f5e9179d1939))

# [3.2.0](https://github.com/cubicecho/symphony/compare/v3.1.0...v3.2.0) (2026-12-02)

### Features

* filter modules with a multi-select of graphs and upstreams ([8d6a169](https://github.com/cubicecho/symphony/commit/8d6a169189ca289794da5e2e24029f50e34240c7))

# [3.1.0](https://github.com/cubicecho/symphony/compare/v3.0.0...v3.1.0) (2026-12-02)

### Features

* search and filter the modules list by graph ([4303e2b](https://github.com/cubicecho/symphony/commit/4303e2b8c3d5ab8b047e04bc226f869e41bf25c1))

# [3.0.0](https://github.com/cubicecho/symphony/compare/v2.0.1...v3.0.0) (2026-12-02)

* feat!: run on Postgres 18 with server-kit, and keep PGlite for tests ([6a31c7b](https://github.com/cubicecho/symphony/commit/6a31c7b76339d643ee8418146c48c303031f2a80))
* feat!: take errors and operation limits from server-kit ([2828e50](https://github.com/cubicecho/symphony/commit/2828e50cb5492fcd8a8dd5c72bbb917973d589d8))
* feat!: take the health check, static files and HTTP defaults from server-kit ([7ce49a0](https://github.com/cubicecho/symphony/commit/7ce49a0fe671f72ad48922ce2fe290db829eef5e))

### Features

* default ids to uuidv7 and check the schema's conventions ([7bf2092](https://github.com/cubicecho/symphony/commit/7bf2092e38fb4ba023e615de14eec9b298aca004))

### BREAKING CHANGES

* a failed /healthz no longer has an `error` field, and a
  hashed asset that is gone is a 404 instead of the page.
* an operation over the limits is answered with HTTP 400
  and reads differently, and __typename no longer adds to its cost.
* the built-in database is gone and DATABASE_URL is
  required; data in DATA_DIR/pg has to be moved (README, "Upgrading from
  Symphony 2"). Postgres 17 and older are refused. In production, TLS is
  used to a Postgres on a public host unless the URL sets sslmode.

## [2.0.1](https://github.com/cubicecho/symphony/compare/v2.0.0...v2.0.1) (2026-12-01)

### Bug Fixes

* survive an idle Postgres connection that drops ([3dd7120](https://github.com/cubicecho/symphony/commit/3dd7120b3ff4514dd85d45af84d98c0cc42017f9))

# [2.0.0](https://github.com/cubicecho/symphony/compare/v1.4.0...v2.0.0) (2026-12-01)

* feat!: group upstreams into graphs, each with its own concepts ([9a0f0cf](https://github.com/cubicecho/symphony/commit/9a0f0cf0f3bc3767338b073df19663f198fd6a05))

### Features

* **web:** add the graphs screen, and show concepts and wiring per graph ([8120e34](https://github.com/cubicecho/symphony/commit/8120e342c66300bed1e546878a9c44a1c0961a31))

### BREAKING CHANGES

* concepts, proposals and concept wiring belong to a graph.
  saveConcept and submitConceptProposal need `graph` unless there is exactly
  one, and sourceWiring and the wiring override mutations mean the unified API
  when it is left out. Existing concepts move into a graph named "main".

# [1.4.0](https://github.com/cubicecho/symphony/compare/v1.3.0...v1.4.0) (2026-11-28)

### Features

* find GraphQL APIs on the LAN and add them as upstreams ([#11](https://github.com/cubicecho/symphony/issues/11)) ([05b0491](https://github.com/cubicecho/symphony/commit/05b0491a17dbff4aeed866146479bc31a0cbfba7))

# [1.3.0](https://github.com/cubicecho/symphony/compare/v1.2.0...v1.3.0) (2026-11-28)

### Bug Fixes

* name the server card symphony instead of modules ([04efbe8](https://github.com/cubicecho/symphony/commit/04efbe8f620dc85245f4158b3b61a2467c42847d))

### Features

* advertise the MCP endpoint with mcp-discovery ([41061e8](https://github.com/cubicecho/symphony/commit/41061e8a5459a126fbb90272683eb517382bdbd9))

# [1.2.0](https://github.com/cubicecho/symphony/compare/v1.1.0...v1.2.0) (2026-11-28)

### Bug Fixes

* **compile:** resolve route names through Babel scopes ([ed51237](https://github.com/cubicecho/symphony/commit/ed51237faa8df3c6e0dc21fb8567bb3774668e19))
* **config:** require positive whole numbers for the SUBSCRIPTION_* limits ([edd0807](https://github.com/cubicecho/symphony/commit/edd08079a4e91a5750b6b31011466c642f50ed71)), closes [#6](https://github.com/cubicecho/symphony/issues/6)
* **proxy:** route streams on the operation, and close them cleanly ([a20edcd](https://github.com/cubicecho/symphony/commit/a20edcd53c0e68509bb85d31770e47822b2e4685)), closes [#6](https://github.com/cubicecho/symphony/issues/6)
* **runtime:** give each subpage a fresh route view ([8de1fec](https://github.com/cubicecho/symphony/commit/8de1fec98bbd2caf662c6c29ff95d0c1ffd70979))
* **runtime:** keep useSubscription's backoff, limit and callback sound ([9985d46](https://github.com/cubicecho/symphony/commit/9985d46984623be00333a57ef5632e3ac1e14991)), closes [#6](https://github.com/cubicecho/symphony/issues/6)
* **web:** clear a module's failure when its path changes ([993f37f](https://github.com/cubicecho/symphony/commit/993f37f31e8fe76554fca70c09abe690b60e8c9d))
* **web:** keep the page's other module paths through a full-page visit ([cbead61](https://github.com/cubicecho/symphony/commit/cbead61859af5039991aba072415a73ad51c40ed))
* **web:** make item paths from the URL start with a slash ([618c7df](https://github.com/cubicecho/symphony/commit/618c7df0bc1db89b7197cf95756c48da438ba66d))
* **web:** start an editor preview at the path its link opened ([73da83c](https://github.com/cubicecho/symphony/commit/73da83ca399fc2cdc3dfad5ed6ba9b15791a3fc1))

### Features

* **compile:** check literal route paths against the module's Routes ([da4089a](https://github.com/cubicecho/symphony/commit/da4089a8a844b25b0f3e1d235c2e86f7f6d56ee3))
* **mcp:** refuse subscriptions in run_query ([2728d3f](https://github.com/cubicecho/symphony/commit/2728d3fce9eed645bdd42c343bc12a58289fba79)), closes [#6](https://github.com/cubicecho/symphony/issues/6)
* **proxy:** stream subscriptions over SSE ([db07922](https://github.com/cubicecho/symphony/commit/db07922330af82cacfd30f99f399b94bc1396eb8)), closes [#6](https://github.com/cubicecho/symphony/issues/6)
* **runtime:** add Routes, RouteLink and useRoute to the module runtime ([bd36b70](https://github.com/cubicecho/symphony/commit/bd36b70564ca65ef428c24716156f7d8a52a0dc4))
* **runtime:** add useSubscription to the module runtime ([638ddc8](https://github.com/cubicecho/symphony/commit/638ddc864511bfa7a6757ad5754957f37fa80e99)), closes [#6](https://github.com/cubicecho/symphony/issues/6)
* **web:** open a module full page outside edit mode ([fbf3dca](https://github.com/cubicecho/symphony/commit/fbf3dcaa5c2a0e5f919d4b508aa6b93bacc8b5a3))
* **web:** open a placed module full page ([3030e88](https://github.com/cubicecho/symphony/commit/3030e88f73411a8be9f44b0eaafca7c35635b2bc))

# [1.1.0](https://github.com/cubicecho/symphony/compare/v1.0.0...v1.1.0) (2026-11-27)

### Bug Fixes

* draft concept proposals from the stored upstreams only ([ad74752](https://github.com/cubicecho/symphony/commit/ad747522203dc9d98ebaf76d09894e9d5e2f3e44))
* print the concept proposal types into the codegen schema ([5fb3488](https://github.com/cubicecho/symphony/commit/5fb3488511444b133f7faf98038cb0920858f724))

### Features

* concepts as data, with a generated subgraph over their member upstreams (spike, track A) ([06c1158](https://github.com/cubicecho/symphony/commit/06c11589890785d2e8c7fd95e333021ad455d0ea))
* **concepts:** create in every default member unless told otherwise ([58bd4b0](https://github.com/cubicecho/symphony/commit/58bd4b043b1ad9ea64dbd0be065694d8b706c2a4))
* **concepts:** follow upstream renames in stored concept definitions ([2faab93](https://github.com/cubicecho/symphony/commit/2faab930de432dc34d581683629649c74472d1c6))
* **concepts:** key every concept entity by one Symphony UUID ([d7d080e](https://github.com/cubicecho/symphony/commit/d7d080e8a6278d01bf5574d543d8bf33c2258fef))
* derive gateway wiring from concepts and apply user overrides ([54d23bf](https://github.com/cubicecho/symphony/commit/54d23bff7539ec8207e8ef62883d4662f05d1b3e))
* draft concepts from the upstreams' schemas and review them as proposals ([9101a19](https://github.com/cubicecho/symphony/commit/9101a193c58c5416e88dc6d0e8507878b89eb89a))
* **gateway:** warn about field conflicts and serve each from one source ([4af0dcf](https://github.com/cubicecho/symphony/commit/4af0dcf39248a3e172b857b3b2f77554f39b1bff))
* let a module read several upstreams, mixed with unified ([bfab8d0](https://github.com/cubicecho/symphony/commit/bfab8d08fd3ce38b03d0771a19f731c5698878d5))
* serve the unified graph as a built-in upstream and re-check modules on recompose ([ff53541](https://github.com/cubicecho/symphony/commit/ff535410d18ec420246c805da5b796b39b0fa1fe))
* spike a runtime-composed unified gateway (Mesh v1 + Hive Gateway) ([4392575](https://github.com/cubicecho/symphony/commit/43925752628f9ab221bc64fdaf1d4c61ff7bbac1))
* store concepts and wiring overrides, and serve the unified gateway at /unified/graphql ([207992c](https://github.com/cubicecho/symphony/commit/207992ceeb409d97965b1bb684b54873e0764963))
* **web:** concepts, wiring and unified status screens ([22595e1](https://github.com/cubicecho/symphony/commit/22595e130510425e314a565a7a44a617bbb86902))
* **web:** propose concepts and review proposals ([cae6954](https://github.com/cubicecho/symphony/commit/cae6954134d4e5b31eb6ddf300e9e8142ad08a32))

# 1.0.0 (2026-11-26)

### Features

* wrap GraphQL APIs in runtime UI modules (phase 1) ([44e5c5d](https://github.com/cubicecho/symphony/commit/44e5c5d08edc894cca20f65e4a12c3f03393605f))
