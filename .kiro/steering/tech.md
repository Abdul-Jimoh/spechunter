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

- `npm test`: type-check `src/`, `test/` and the demo shop (`demo/shop/`, source and tests), then run every Vitest
  test once, including the shop's tests in `demo/shop/test/`. The shop's end-to-end test is excluded.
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

### Demo shop

The demo shop is the npm workspace `demo/shop`.

- `npm run demo`: build SpecHunter and the shop, then start three processes with prefixed output: the hunt server
  on `127.0.0.1:4318` hunting `.kiro/specs/demo-shop` with `demo/shop/bindings.json` (settle and lookback 10000 ms,
  database `demo/shop/var/hunt.db`), the shop on `127.0.0.1:3000` exporting to the hunt server, and the traffic
  generator. `SHOP_ADMIN_TOKEN` is passed to the shop only; without it the fault switches are disabled. Ctrl-C stops
  all three.
- `npm run test:e2e:demo`: build both, then run the shop's end-to-end test (`demo/shop/e2e/`). It starts the hunt
  server, shop and traffic generator on free ports, turns each fault switch on and off, and checks that the matching
  violation opens and closes. It takes several minutes and is not part of `npm test`.
- `npm run build:catalog -w demo/shop`: download the pinned Open Prices snapshot (checked by SHA-256, cached in
  `demo/shop/var/cache/`) and rewrite `demo/shop/data/catalog.json`.
- `npm start -w demo/shop`: build the shop and start it.
- `npm run traffic -w demo/shop`: build the shop and start the traffic generator against `SHOP_URL`.

The fault switches are `slow-db`, `payment-failure` and `skip-email`, toggled with
`PUT /admin/faults/<name>` and body `{"enabled": true}` or `{"enabled": false}`, with
`Authorization: Bearer $SHOP_ADMIN_TOKEN`. `GET /admin/faults` returns their state.

Environment variables read by the shop (`npm start -w demo/shop`):

| Variable | Meaning | Default |
| --- | --- | --- |
| `SHOP_PORT` | listen port (0 to 65535) | `3000` |
| `SHOP_HOST` | listen address | `127.0.0.1` |
| `SHOP_DB_PATH` | the shop's SQLite database file | `demo/shop/var/shop.db` |
| `SHOP_ADMIN_TOKEN` | bearer token for the fault switches; unset or empty disables them | unset |
| `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS` | standard OpenTelemetry exporter settings; the exporter takes no other configuration | SDK defaults (`http://localhost:4318`) |

Environment variables read by the traffic generator (`npm run traffic -w demo/shop`):

| Variable | Meaning | Default |
| --- | --- | --- |
| `SHOP_URL` | shop base URL, http or https | `http://127.0.0.1:3000` |
| `TRAFFIC_CHECKOUTS_PER_MINUTE` | buyer sessions per minute, above 0 and at most 60000 | `90` |
| `TRAFFIC_BROWSERS_PER_MINUTE` | browsing sessions per minute, 0 to 60000 | `20` |
| `TRAFFIC_DECLINE_SHARE` | share of buyers using the declining test card, between 0 and 1 exclusive | `0.03` |
| `TRAFFIC_MAX_IN_FLIGHT` | sessions running at once; a slot past the cap is skipped and logged, positive integer | `200` |
