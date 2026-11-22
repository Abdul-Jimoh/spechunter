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

Early build. Update this section as phases land.
