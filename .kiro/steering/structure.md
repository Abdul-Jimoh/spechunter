---
inclusion: always
---

# SpecHunter: structure

Current layout. Entries marked (planned) do not exist yet. Update when the tree changes.

```
.kiro/
  specs/        one spec per build phase, written before code
  steering/     product, tech, structure, and docs-refresh (manual inclusion, the /docs-refresh command)
  hooks/        recompile-on-save.json: runs `npm run checks` and `npm run test:spec` when the Kiro agent saves a
                requirements.md (a save by hand in the editor does not fire it)
  settings/     mcp.json: registers the spechunter MCP server (`node dist/mcp/main.js`)
spec-bindings.json  maps each spec folder name to its binding file, for `npm run checks`
Dockerfile      the hosted demo's image: builds SpecHunter, the Site and the shop, then runs deploy/entrypoint.sh
.dockerignore   keeps .git, node_modules, dist, var, databases, .env files and private markdown out of the image
fly.toml        Fly.io app config: one always-on machine, port 4318, health check, the 1 GB /data volume
deploy/
  entrypoint.sh the container's entry point: hands /data to the node user, then runs the hosted launcher as node
proto/          vendored OTLP and google.rpc .proto files, the official OTLP JSON example, source and licence notes
src/
  index.ts      public exports (pure modules only; nothing that opens a socket or file)
  logger.ts     minimal logger interface
  hunt-server.ts  entry point for `npm run hunt`: config, check loading, store, runner, receiver, Hunt API and
                  auto bugfix on open
  spec-name.ts  spec name of a requirements file (the folder under .kiro/specs) and its displayed path
  ears/         EARS parser and pretty-printer
  checks/       check compiler, intermediate form, bindings, serializer
  otlp/         OTLP/HTTP receiver, JSON and protobuf codecs, span mapper, encoder
  evaluator/    reference evaluator, window selection, violation rule, hunt runner
  store/        SQLite schema and store on node:sqlite; reader.ts holds the read queries behind the Hunt API
  api/          Hunt API: shared-port listener, bearer auth, routes, query parsing, cursors, paging, views, and the
                HTTP client used by the bugfix CLI and MCP server
  evidence/     guards for telemetry values in evidence: allowed attributes, length cap, safe string literals
  bugfix/       bugfix-spec writer: violation report, template, renderer, spec id, suspected-area search (only files
                git tracks, in a git checkout), file writer
  mcp/          MCP server on stdio (main.ts) and its five tools (tools.ts)
  cli/          checks.ts (`npm run checks`) and bugfix.ts (`npm run bugfix`)
  site/         the Site on the shared port: config, listener, static files, security headers, Site views, Lab
                snapshot and measurement series, fault proxy, rate limiter, zip archive for bugfix downloads
docs/
  guide/        the public guide (manifest.json and one Markdown file per page), rendered into the Site's Docs pages
demo/
  shop/         instrumented demo shop (npm workspace) with fault switches and a traffic generator;
                SpecHunter hunts its spec in .kiro/specs/demo-shop
    bindings.json   maps names in the demo-shop requirements to the shop's span names
    fault-map.json  maps each fault switch to the criterion it breaks, with the title and switch label the Site shows
    README.md       running the demo, toggling faults, exporter settings, data attribution
    data/           catalog.json seed (50 products from Open Prices) and its ODbL NOTICE.txt
    src/            shop: config, SQLite database, fault state, catalog, payment and email simulators,
                    telemetry, admin endpoint, pages, router and checkout, entry point (main.ts)
      traffic/      traffic generator: schedule and declines, session plans, entry point
    scripts/        build-catalog.ts (seed builder), demo.ts (launcher behind `npm run demo`) and hosted.ts (the
                    hosted launcher the container runs, built to dist/scripts/hosted.js)
    test/           shop unit and property tests, run by `npm test`
    e2e/            end-to-end tests and their Vitest config: harness.ts (shared helpers: child processes, output
                    waits, polling, a read-only view of the hunt database), faults.e2e.test.ts (run by
                    `npm run test:e2e:demo`) and bugfix.e2e.test.ts (run by `npm run test:e2e:bugfix`)
    var/            (git-ignored) shop and hunt databases, downloaded snapshot cache
apps/
  site/         the Site (Vite, plain TypeScript), built by `npm run build:site` into dist/site-assets/
    index.html, lab.html, autopsy.html, judges.html, docs/index.html   page entries: Home, The Lab, Autopsy,
                    For judges, Docs
    vite.config.ts, tsconfig.json, tsconfig.test.json
    build/      build steps: facts.ts (Site facts from the repository and the built MCP tools), vite.ts (Vite config),
                shell.ts (header, navigation and live region written into every page), meta.ts (each page's
                description and Open Graph tags, and the og-image.png share image), docs.ts (Docs pages and
                search index from docs/guide/), and their run-*.mjs entry points
    src/        browser code: one controller per page (home, lab, autopsy, judges, docs search), the shared shell
                (config, live polling, menu, span indicator), renderers (text, waterfall, fault switch), motion
                (GSAP, Lenis, reduced-motion fallback) and styles
    fonts/      self-hosted Inter, Inter Tight and Geist Mono with their OFL licences and SOURCES.txt
    test/       Site unit and property tests, run under jsdom by `npm test`
    e2e/        Playwright smoke test (site.e2e.test.ts) and playwright.config.ts, run by `npm run test:e2e:site`
test/           property-based and unit tests, mirroring src/; fixtures/ holds sample requirements, bindings and traces
  site/         Site config, static files, Site views, Lab state and series, fault proxy, rate limiter, archive and
                secrets tests
  docs/         checks docs/guide/ against the code: scripts, paths, environment variables and routes
  kiro-config.test.ts  the Recompile hook, MCP settings, docs-refresh steering file, spec-bindings.json and .gitignore
  fixtures/kiro-bugfix-sample/  a bugfix spec made with Kiro's own Bug Fix workflow; pins the format the writer copies
  fixtures/bugfix-golden/       expected bugfix.md and .config.kiro for a latency, an error-rate and a sequence violation
  deploy-config.test.ts   checks Dockerfile, .dockerignore, fly.toml and deploy/entrypoint.sh against the hosting
                          requirements
  demo-shop-spec.test.ts  compiles the demo-shop requirements with demo/shop/bindings.json and pins the three checks
  hunt-server.e2e.test.ts  hunt server end to end; excluded from `npm test`; run by `npm run test:e2e:hunt`
  mcp/main.e2e.test.ts     the built MCP server over stdio; run by `npm run test:e2e:bugfix`
vitest.config.ts      `npm test` config: a node project (test/, demo/shop/test/) and a jsdom project
                      (apps/site/test/); excludes every *.e2e.test.ts file, demo/shop/e2e/ and apps/site/e2e/
vitest.e2e.config.ts  config for the end-to-end tests under test/
```

## Rules

- Build order follows the phases: parser and compiler, then receiver and evaluator, then the demo shop, then bugfix
  writer and MCP, then the interface.
- Each phase starts as a Kiro spec (requirements, design, tasks) before implementation.
- Throwaway spikes done by vibe coding are labelled as spikes and not kept as product code.
