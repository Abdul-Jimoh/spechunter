---
inclusion: always
---

# SpecHunter: structure

Planned layout. Update when the tree changes.

```
.kiro/
  specs/        one spec per build phase, written before code
  steering/     product, tech, structure
  hooks/        automation (recompile checks when a requirements file is saved)
src/
  ears/         EARS parser
  checks/       check compiler and intermediate form
  otlp/         OTLP/HTTP receiver
  evaluator/    streaming evaluation over rolling windows
  store/        SQLite persistence
  bugfix/       bugfix-spec writer
  mcp/          MCP server exposing violations and traces to Kiro
apps/
  demo-shop/    instrumented demo app with fault switches
  dashboard/    web UI
test/           property-based and unit tests
```

## Rules

- Build order follows the phases: parser and compiler, then receiver and evaluator, then the demo shop, then bugfix
  writer and MCP, then the interface.
- Each phase starts as a Kiro spec (requirements, design, tasks) before implementation.
- Throwaway spikes done by vibe coding are labelled as spikes and not kept as product code.
