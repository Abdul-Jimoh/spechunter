---
inclusion: always
---

# SpecHunter: structure

Current layout. Entries marked (planned) do not exist yet. Update when the tree changes.

```
.kiro/
  specs/        one spec per build phase, written before code
  steering/     product, tech, structure
  hooks/        (planned) automation: recompile checks when a requirements file is saved
proto/          vendored OTLP and google.rpc .proto files, the official OTLP JSON example, source and licence notes
src/
  index.ts      public exports (pure modules only; nothing that opens a socket or file)
  logger.ts     minimal logger interface
  hunt-server.ts  entry point for `npm run hunt`: config, check loading, store, runner and receiver
  ears/         EARS parser and pretty-printer
  checks/       check compiler, intermediate form, bindings, serializer
  otlp/         OTLP/HTTP receiver, JSON and protobuf codecs, span mapper, encoder
  evaluator/    reference evaluator, window selection, violation rule, hunt runner
  store/        SQLite schema and store on node:sqlite
  bugfix/       (planned) bugfix-spec writer
  mcp/          (planned) MCP server exposing violations and traces to Kiro
demo/
  shop/         instrumented demo shop (npm workspace) with fault switches and a traffic generator;
                SpecHunter hunts its spec in .kiro/specs/demo-shop
    bindings.json   maps names in the demo-shop requirements to the shop's span names
    README.md       running the demo, toggling faults, exporter settings, data attribution
    data/           catalog.json seed (50 products from Open Prices) and its ODbL NOTICE.txt
    src/            shop: config, SQLite database, fault state, catalog, payment and email simulators,
                    telemetry, admin endpoint, pages, router and checkout, entry point (main.ts)
      traffic/      traffic generator: schedule and declines, session plans, entry point
    scripts/        build-catalog.ts (seed builder) and demo.ts (launcher behind `npm run demo`)
    test/           shop unit and property tests, run by `npm test`
    e2e/            end-to-end fault test and its Vitest config, run by `npm run test:e2e:demo`
    var/            (git-ignored) shop and hunt databases, downloaded snapshot cache
apps/
  dashboard/    (planned) web UI
test/           property-based and unit tests, mirroring src/; fixtures/ holds sample requirements, bindings and traces
  demo-shop-spec.test.ts  compiles the demo-shop requirements with demo/shop/bindings.json and pins the three checks
```

## Rules

- Build order follows the phases: parser and compiler, then receiver and evaluator, then the demo shop, then bugfix
  writer and MCP, then the interface.
- Each phase starts as a Kiro spec (requirements, design, tasks) before implementation.
- Throwaway spikes done by vibe coding are labelled as spikes and not kept as product code.
