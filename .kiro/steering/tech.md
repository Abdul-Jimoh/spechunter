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
- MCP: `@modelcontextprotocol/server` for the MCP server (stdio), `@modelcontextprotocol/client` in its tests, and
  `zod` for the tool input schemas.
- Demo app: a small web shop instrumented with OpenTelemetry, with fault switches.

## Pipeline

EARS parser → check compiler (an intermediate form per requirement) → OTLP receiver → streaming evaluator → store →
Hunt API → bugfix-spec writer, MCP server and (planned) dashboard.

## Conventions

- The parser and compiler are pure functions with no I/O, so they can be property-tested directly.
- Each check shape has a property test: it fires on synthetic violating traces and stays quiet on compliant ones.
- The parser must round-trip every requirement in this repository's own specs.
- Secrets live in environment variables. Never commit `.env` files or tokens.
- Validate input at the OTLP endpoint, the Hunt API, the MCP tools and the GitHub connection; everything behind them
  can trust parsed types.
- Comments explain non-obvious reasons only.

## Commands

Keep this section accurate as scripts change.

- `npm test`: type-check `src/`, `test/` and the demo shop (`demo/shop/`, source and tests), then run the Vitest
  tests in `test/` and `demo/shop/test/` once. It excludes every `*.e2e.test.ts` file and all of `demo/shop/e2e/`.
- `npm run test:watch`: Vitest in watch mode.
- `npm run test:spec`: run the parser, compiler and dogfood tests only (`test/ears`, `test/checks`,
  `test/dogfood.test.ts`).
- `npm run build`: compile `src/` to `dist/` with `tsc`.
- `npm run typecheck`: type-check `src/` only.
- `npm run typecheck:test`: type-check the tests with `tsconfig.test.json`.
- `npm run typecheck:shop`: type-check the demo shop's source and tests.
- `npm run hunt`: build, then start the hunt server (`dist/hunt-server.js`). It compiles the specs into checks,
  accepts OTLP traces, evaluates the checks, records results and violations in SQLite and serves the Hunt API.
- `npm run checks -- <path>`: build, then compile one `requirements.md` file and print what can be checked: the
  checks of each shape, unobservable requirements, unbound phrases, parse errors and compile errors. It writes
  nothing. The binding file comes from `spec-bindings.json`, which maps a spec folder name to a binding file; a spec
  with no entry is compiled with an empty binding file. A relative path is resolved from where the command was typed.
  Exit code 0, 1 when there are parse or compile errors, 2 for a usage or loading error.
- `npm run bugfix -- <id> [--overwrite]`: build, then write the Kiro bugfix spec for violation `<id>`, read through
  the Hunt API of a running hunt server. It prints the paths written. An existing spec is left unchanged unless
  `--overwrite` is given. Exit code 0, 1 on failure, 2 for a usage error.
- `npm run mcp`: start the MCP server on stdio (`dist/mcp/main.js`) without building; run `npm run build` first.
  Kiro starts it through `.kiro/settings/mcp.json`. Its tools are `list_checks`, `list_violations`, `get_violation`
  and `get_trace`, which read the Hunt API, and `write_bugfix_spec`.
- `npm run test:e2e:bugfix`: build SpecHunter and the shop, then run `test/mcp/main.e2e.test.ts` (the built MCP
  server over stdio) with `vitest.e2e.config.ts`, then the demo shop's bugfix end-to-end test
  (`demo/shop/e2e/bugfix.e2e.test.ts`), which writes the bugfix spec of a `payment-failure` violation through
  `write_bugfix_spec`. It is not part of `npm test`.
- `npm run test:e2e:hunt`: run the hunt server's own end-to-end test, `test/hunt-server.e2e.test.ts`, with
  `vitest.e2e.config.ts`. It starts the hunt server in-process from `src/`, so it needs no build. It is not part of
  `npm test`.

The Recompile hook (`.kiro/hooks/recompile-on-save.json`) runs `npm run checks` and then `npm run test:spec` when a
`requirements.md` file is saved by the Kiro agent; a save made by hand in the editor does not fire it.

The Hunt API shares the OTLP port: `/v1/traces` goes to the receiver, `/api/v1/*` to the Hunt API, and any other path
is 404. Every Hunt API request needs `Authorization: Bearer $SPECHUNTER_API_TOKEN`; without the variable the API
answers 503. Only `GET` is allowed. The routes, all JSON:

- `GET /api/v1/checks`: the compiled checks with their state. Query `spec`, `criterion`, `limit` (1 to 200, default
  50), `cursor`.
- `GET /api/v1/violations`: violations. Query `status` (`open`, `closed` or `all`, default `all`), `since` (Unix ms),
  `spec`, `criterion`, `limit` (1 to 200, default 50), `cursor`.
- `GET /api/v1/violations/<id>`: one violation with its evidence.
- `GET /api/v1/traces/<trace id>`: the stored spans of one trace. Query `limit` (1 to 500, default 200), `cursor`.

A page of checks, violations or trace spans is capped at 1 MiB; a page that would go over ends early and continues
through `cursor`.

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
| `SPECHUNTER_API_TOKEN` | bearer token for the Hunt API; unset or empty disables the API (503) | unset |
| `SPECHUNTER_BUGFIX_ON_OPEN` | `1` writes a bugfix spec for each violation as it opens, read from the store; any other value is off | off |
| `SPECHUNTER_BUGFIX_DIR` | where `SPECHUNTER_BUGFIX_ON_OPEN` writes bugfix specs, as `<dir>/.kiro/specs/<folder>/` | `var/bugfix-specs` |
| `SPECHUNTER_REPO_DIR` | checkout of the monitored code, searched to fill a bugfix spec's Suspected Area; unset or empty skips the search | unset |

Environment variables read by the MCP server (`npm run mcp`, or Kiro through `.kiro/settings/mcp.json`):

| Variable | Meaning | Default |
| --- | --- | --- |
| `SPECHUNTER_URL` | hunt server base URL, http or https, with no user name or password | `http://127.0.0.1:4318` |
| `SPECHUNTER_API_TOKEN` | the hunt server's Hunt API token; unset, empty or an unexpanded `${...}` makes every tool call answer with an error | unset |
| `SPECHUNTER_BUGFIX_DIR` | where `write_bugfix_spec` writes, resolved from the working directory | `var/bugfix-specs` |
| `SPECHUNTER_REPO_DIR` | checkout searched for the Suspected Area, resolved from the working directory; unset or empty skips the search | unset |

Kiro expands `${SPECHUNTER_URL}` and `${SPECHUNTER_API_TOKEN}` in `.kiro/settings/mcp.json` only for variables
approved in its "Mcp Approved Env Vars" setting.

Environment variables read by the bugfix CLI (`npm run bugfix`):

| Variable | Meaning | Default |
| --- | --- | --- |
| `SPECHUNTER_URL` | hunt server base URL, http or https, with no user name or password | `http://127.0.0.1:4318` |
| `SPECHUNTER_API_TOKEN` | the hunt server's Hunt API token | required, no default |
| `SPECHUNTER_BUGFIX_DIR` | where the spec is written, resolved from the working directory | `var/bugfix-specs` |
| `SPECHUNTER_REPO_DIR` | checkout searched for the Suspected Area, resolved from the working directory; unset or empty skips the search | unset |

`npm run checks` reads no SpecHunter variable; it uses npm's `INIT_CWD` to resolve a relative path.

### Demo shop

The demo shop is the npm workspace `demo/shop`.

- `npm run demo`: build SpecHunter, its Site and the shop, then start three processes with prefixed output: the hunt
  server on `127.0.0.1:4318` hunting `.kiro/specs/demo-shop` with `demo/shop/bindings.json` (settle and lookback
  10000 ms, database `demo/shop/var/hunt.db`, `SPECHUNTER_REPO_DIR` set to the repository root), the shop on `127.0.0.1:3000` exporting to the hunt server, and the traffic
  generator. `SHOP_ADMIN_TOKEN` is passed to the shop only; without it the fault switches are disabled.
  `SPECHUNTER_API_TOKEN` is passed to the hunt server only; without it the Hunt API is disabled, so the MCP server and
  bugfix CLI cannot read it. Ctrl-C stops all three.
- `npm run test:e2e:demo`: build both, then run the shop's fault end-to-end test
  (`demo/shop/e2e/faults.e2e.test.ts`, selected by the `faults` filter). It starts the hunt server, shop and traffic
  generator on free ports, turns each fault switch on and off, and checks that the matching violation opens and
  closes. It takes several minutes and is not part of `npm test`. The shop's bugfix end-to-end test runs under
  `npm run test:e2e:bugfix`.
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
