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
  shop/         (planned) instrumented demo shop with fault switches, its bindings.json and traffic generator;
                SpecHunter hunts its spec in .kiro/specs/demo-shop
apps/
  dashboard/    (planned) web UI
test/           property-based and unit tests, mirroring src/; fixtures/ holds sample requirements, bindings and traces
```

## Rules

- Build order follows the phases: parser and compiler, then receiver and evaluator, then the demo shop, then bugfix
  writer and MCP, then the interface.
- Each phase starts as a Kiro spec (requirements, design, tasks) before implementation.
- Throwaway spikes done by vibe coding are labelled as spikes and not kept as product code.
