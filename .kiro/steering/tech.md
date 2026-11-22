---
inclusion: always
---

# SpecHunter: tech

## Stack

- Language: TypeScript (strict), Node.js 22.
- Package manager: npm.
- Tests: Vitest for unit tests, fast-check for property-based tests.
- Telemetry input: OTLP/HTTP (JSON first; protobuf if time allows).
- Store: SQLite. Driver to be chosen when the store is specified.
- Demo app: a small web shop instrumented with OpenTelemetry, with fault switches.

## Pipeline

EARS parser → check compiler (an intermediate form per requirement) → OTLP receiver → streaming evaluator → store →
dashboard and bugfix-spec writer.

## Conventions

- The parser and compiler are pure functions with no I/O, so they can be property-tested directly.
- Each check shape has a property test: it fires on synthetic violating traces and stays quiet on compliant ones.
- The parser must round-trip every requirement in this repository's own specs.
- Secrets live in environment variables. Never commit `.env` files or tokens.
- Validate input at the OTLP endpoint and the GitHub connection; everything behind them can trust parsed types.
- Comments explain non-obvious reasons only.

## Commands

Filled in as the project is scaffolded. Keep this section accurate.
