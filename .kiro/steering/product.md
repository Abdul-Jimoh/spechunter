---
inclusion: always
---

# SpecHunter: product

SpecHunter checks, in production, the requirements a team wrote in Kiro specs.

Kiro specs hold requirements in EARS form ("WHEN <trigger> THE SYSTEM SHALL <response>"). They are checked when the
code is written, then nobody looks at them again while production drifts. SpecHunter turns the observable ones into
live checks over OpenTelemetry traces, shows which are alive or violated, and writes a Kiro bugfix spec when one breaks.

## What it does

1. **Connect.** Accepts OTLP/HTTP telemetry. Reads `.kiro/specs/**/requirements.md` from a GitHub repository.
2. **Compile.** Parses EARS requirements, decides which are observable from spans and attributes, and compiles each
   into a check. Requirements that cannot be observed are listed as unobservable, not hidden.
3. **Hunt.** Evaluates incoming spans against checks over rolling windows. Each violation keeps the traces that caused it.
4. **Haunt dashboard.** Every requirement shown as alive or violated, with history and evidence.
5. **Bugfix spec.** For a violation, writes a Kiro bugfix spec (requirement, evidence, suspected area).

## Check shapes in scope

- Latency: "within 2 seconds".
- Error rate: a ceiling on failing operations.
- Sequence: "WHEN X happens THEN Y happens within T".

Anything else is classified unobservable until a shape is added for it.

## Principles

- Be honest about coverage. A requirement SpecHunter cannot check is reported as such.
- Evidence over assertion. A violation always links to the traces behind it.
- Demo data comes from a real instrumented demo shop with switchable faults, not invented figures.

## Status

Update this section as phases land.

- **Landed: EARS parser and check compiler.** Requirements compile into latency, error-rate and sequence checks;
  the rest are listed as unobservable, unbound or as parse or compile errors.
- **Landed: OTLP receiver, evaluator and store.** `npm run hunt` accepts OTLP/HTTP traces (JSON or protobuf,
  optionally gzipped), stores spans in SQLite, evaluates checks over rolling windows and records violations with
  their evidence traces. Specs are read from a local directory for now; the GitHub connection is not built yet.
- **Landed: demo shop.** `demo/shop` is a small web shop instrumented with OpenTelemetry, selling 50 products priced
  from Open Prices. It has three fault switches (`slow-db`, `payment-failure`, `skip-email`), one for each check
  shape, and a traffic generator. `npm run demo` starts the hunt server, shop and traffic together. An end-to-end
  test turns each fault on and off and checks that the matching violation opens and then closes.
- **Not built yet:** the bugfix-spec writer, the MCP server, the GitHub connection and the dashboard.
