---
inclusion: always
---

# SpecHunter: tech

## Stack

- Language: TypeScript (strict), Node.js >= 22.13 (needed for `node:sqlite`).
- Package manager: npm.
- Tests: Vitest for unit tests, fast-check for property-based tests.
- Telemetry input: OTLP/HTTP traces at `POST /v1/traces`, JSON and protobuf, optionally gzip. Protobuf uses
  `protobufjs` with the OTLP `.proto` files vendored in `proto/`.
- Store: SQLite through the built-in `node:sqlite` driver, in WAL mode.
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

Keep this section accurate as scripts change.

- `npm test`: type-check `src/` and `test/`, then run every Vitest test once.
- `npm run test:watch`: Vitest in watch mode.
- `npm run build`: compile `src/` to `dist/` with `tsc`.
- `npm run typecheck`: type-check `src/` only.
- `npm run typecheck:test`: type-check the tests with `tsconfig.test.json`.
- `npm run hunt`: build, then start the hunt server (`dist/hunt-server.js`). It compiles the specs into checks,
  accepts OTLP traces, evaluates the checks and records results and violations in SQLite.

Environment variables read by `npm run hunt`:

| Variable | Meaning | Default |
| --- | --- | --- |
| `SPECHUNTER_BINDINGS_FILE` | JSON file mapping names used in requirements to span names and error conditions | required, no default |
| `SPECHUNTER_SPECS_DIR` | directory searched for `requirements.md` files | `.kiro/specs` |
| `SPECHUNTER_PORT` | OTLP/HTTP listen port (0 to 65535) | `4318` |
| `SPECHUNTER_HOST` | listen address | `127.0.0.1` |
| `SPECHUNTER_DB_PATH` | SQLite database file | `spechunter.db` |
| `SPECHUNTER_INGEST_TOKEN` | bearer token required on ingest; unset or empty means no auth | unset |
| `SPECHUNTER_LOOKBACK_MS` | how far back evaluation windows reach, positive integer ms | `300000` |
| `SPECHUNTER_SETTLE_MS` | delay before a moment is evaluated, so late spans can arrive; integer ms, 0 allowed | `10000` |
