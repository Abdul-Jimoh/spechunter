---
inclusion: always
---

# SpecHunter: product

SpecHunter checks, in production, the requirements a team wrote in Kiro specs.

Kiro specs hold requirements in EARS form ("WHEN <trigger> THE SYSTEM SHALL <response>"). They are checked when the
code is written, then nobody looks at them again while production drifts. SpecHunter turns the observable ones into
live checks over OpenTelemetry traces, shows which are alive or violated, and writes a Kiro bugfix spec when one breaks.

## What it does

1. **Connect.** Accepts OTLP/HTTP telemetry. Reads `.kiro/specs/**/requirements.md` from the repository's
   `.kiro/specs` directory on disk (`SPECHUNTER_SPECS_DIR`); reading them from GitHub is not built.
2. **Compile.** Parses EARS requirements, decides which are observable from spans and attributes, and compiles each
   into a check. Requirements that cannot be observed are listed as unobservable, not hidden.
3. **Hunt.** Evaluates incoming spans against checks over rolling windows. Each violation keeps the traces that caused it.
4. **Site.** The Lab shows every check as alive or violated, with recent measurements and events; each violation has
   an Autopsy page with its evidence traces.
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
  their evidence traces. Specs are read from the repository's `.kiro/specs` directory (`SPECHUNTER_SPECS_DIR`); the
  GitHub connection is not built.
- **Landed: demo shop.** `demo/shop` is a small web shop instrumented with OpenTelemetry, selling 50 products priced
  from Open Prices. It has three fault switches (`slow-db`, `payment-failure`, `skip-email`), one for each check
  shape, and a traffic generator. `npm run demo` starts the hunt server, shop and traffic together. An end-to-end
  test turns each fault on and off and checks that the matching violation opens and then closes.
- **Landed: Hunt API.** The hunt server serves read-only JSON routes for checks, violations, violation evidence and
  traces on its OTLP port, behind the bearer token `SPECHUNTER_API_TOKEN`.
- **Landed: bugfix-spec writer.** For a violation it writes a Kiro bugfix spec (`bugfix.md` and `.config.kiro`) with
  the requirement, the evidence traces and a suspected area found by searching the monitored code. It runs from
  `npm run bugfix -- <id>`, from the MCP tool `write_bugfix_spec`, and automatically for each violation as it opens
  when `SPECHUNTER_BUGFIX_ON_OPEN=1`. Checked by hand with Kiro 1.5.49: Kiro accepted a written spec as a bugfix spec
  (recorded in the root README).
- **Landed: MCP server.** `.kiro/settings/mcp.json` registers it for Kiro, with tools to list checks and violations,
  read a violation and a trace, and write a bugfix spec.
- **Landed: Kiro automation.** A hook recompiles a requirements file and runs the parser and compiler tests when the
  Kiro agent saves it, and the `/docs-refresh` command updates the public docs on request.
- **Landed: the Site.** With `SPECHUNTER_SITE=1` the hunt server serves a website on port 4318, the same port as
  OTLP ingest and the Hunt API, built from
  `apps/site/`, with five pages: Home; The Lab, a live view of every check with its measurements, events and,
  under `SPECHUNTER_PUBLIC_DEMO=1`, the demo shop's fault switches (each turns itself off after 2 minutes); Autopsy,
  one violation with its evidence traces as a waterfall and its bugfix spec as a download; For judges; and Docs,
  rendered from `docs/guide/`.
- **Deployed: the hosted demo.** https://spechunter.fly.dev runs from a `Dockerfile`, `fly.toml` and a hosted
  launcher: the hunt server, shop and traffic generator in one container on one always-on Fly.io machine, with the
  databases on a 1 GB volume. The root README's Deploy section lists the commands; the human runs each deploy.
- **Not built yet:** the GitHub connection.
