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
- Site: Vite with plain TypeScript (no UI framework), GSAP with ScrollTrigger and Lenis for motion, markdown-it for
  the Docs pages, fonts self-hosted in `apps/site/fonts/` (Inter, Inter Tight, Geist Mono). The hunt server serves
  the built files from `dist/site-assets/`. Site tests run in Vitest under jsdom; the smoke test uses Playwright
  with `@axe-core/playwright`.

## Pipeline

EARS parser → check compiler (an intermediate form per requirement) → OTLP receiver → streaming evaluator → store →
Hunt API and Site views → bugfix-spec writer, MCP server and the Site.

The hunt runner records Hunt_Start, its clock reading at start-up, and does not judge a sequence trigger span that
started before it (telemetry-hunt 7.14), so a restart does not open violations for triggers whose response was
never stored.

## Conventions

- The parser and compiler are pure functions with no I/O, so they can be property-tested directly.
- Each check shape has a property test: it fires on synthetic violating traces and stays quiet on compliant ones.
- The parser must round-trip every requirement in this repository's own specs.
- Secrets live in environment variables. Never commit `.env` files or tokens.
- Validate input at the OTLP endpoint, the Hunt API, the Site views and fault proxy, the MCP tools and the GitHub
  connection; everything behind them can trust parsed types.
- Comments explain non-obvious reasons only.

## Commands

Keep this section accurate as scripts change.

- `npm test`: run four type-checks (`typecheck`, `typecheck:test`, `typecheck:shop`, `typecheck:site`), then the
  Vitest tests once in two projects from `vitest.config.ts`: `node` for `test/` and `demo/shop/test/`, and `site`
  under jsdom for `apps/site/test/`. It excludes every `*.e2e.test.ts` file, all of `demo/shop/e2e/` and all of
  `apps/site/e2e/`.
- `npm run test:watch`: Vitest in watch mode.
- `npm run test:spec`: run the parser, compiler and dogfood tests only (`test/ears`, `test/checks`,
  `test/dogfood.test.ts`).
- `npm run build`: compile `src/` to `dist/` with `tsc`.
- `npm run typecheck`: type-check `src/` only.
- `npm run typecheck:test`: type-check the tests with `tsconfig.test.json`.
- `npm run typecheck:shop`: type-check the demo shop's source and tests.
- `npm run typecheck:site`: type-check the Site's source and tests (`apps/site/tsconfig.json`,
  `apps/site/tsconfig.test.json`).
- `npm run build:site`: build SpecHunter, write the Site facts (`dist/site-facts.json`, from
  `apps/site/build/facts.ts`), run Vite with `apps/site/vite.config.ts` into `dist/site-assets/`, then render the
  Docs pages from `docs/guide/` into the same folder (`apps/site/build/docs.ts`).
- `npm run hunt`: build, then start the hunt server (`dist/hunt-server.js`). It compiles the specs into checks,
  accepts OTLP traces, evaluates the checks, records results and violations in SQLite and serves the Hunt API, and
  the Site when `SPECHUNTER_SITE=1`. Without `npm run build:site` first, the Site pages answer 503 and the server
  logs that the assets folder is missing.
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
- `npm run test:e2e:site`: build the Site and the shop, then run the Site smoke test
  (`apps/site/e2e/site.e2e.test.ts`) with Playwright (`apps/site/e2e/playwright.config.ts`). It starts the hunt
  server with the Site and public demo on, the shop and the traffic generator on free ports with temporary
  databases, then drives the Site in the system Google Chrome (`channel: 'chrome'`), so no browser is downloaded,
  and runs axe on the pages. On a machine without Chrome, run `npx playwright install chromium` (about 150 MB) and
  remove the `channel` line. It is not part of `npm test`.

The Recompile hook (`.kiro/hooks/recompile-on-save.json`) runs `npm run checks` and then `npm run test:spec` when a
`requirements.md` file is saved by the Kiro agent; a save made by hand in the editor does not fire it.

The Hunt API and the Site share the OTLP port: `/v1/traces` goes to the receiver, `/api/v1` and `/api/v1/*` to the
Hunt API, and any other path to the Site when `SPECHUNTER_SITE=1`. Without the Site any other path is 404; with it,
the Site serves its pages, assets and `/site-api/v1/*` views and answers every other path with the same 404. Each
part checks only its own token. Every Hunt API request needs `Authorization: Bearer $SPECHUNTER_API_TOKEN`; without the variable the API
answers 503. Only `GET` is allowed. The routes, all JSON:

- `GET /api/v1/checks`: the compiled checks with their state. Query `spec`, `criterion`, `limit` (1 to 200, default
  50), `cursor`.
- `GET /api/v1/violations`: violations. Query `status` (`open`, `closed` or `all`, default `all`), `since` (Unix ms),
  `spec`, `criterion`, `limit` (1 to 200, default 50), `cursor`.
- `GET /api/v1/violations/<id>`: one violation with its evidence.
- `GET /api/v1/traces/<trace id>`: the stored spans of one trace. Query `limit` (1 to 500, default 200), `cursor`.

A page of checks, violations or trace spans is capped at 1 MiB; a page that would go over ends early and continues
through `cursor`.

### Site

With `SPECHUNTER_SITE=1` the hunt server serves the Site from `dist/site-assets/` (`src/site/`). Its pages are `/`
(Home), `/lab` (The Lab), `/autopsy` and `/autopsy/<id>` (one violation), `/judges` (For judges), `/docs` and
`/docs/<slug>`. Every Site answer carries the security headers of `src/site/headers.ts`, a Content-Security-Policy
among them.

The Site views are public JSON routes under `/site-api/v1/` that need no token. Only `GET` is allowed, an unknown
query parameter is 400, and a body is capped at 1 MiB:

- `GET /site-api/v1/lab`: the Lab snapshot: the checks with their state and measurement series, counts,
  recent events, whether spans are arriving, and time to open. One snapshot is shared for 500 ms.
- `GET /site-api/v1/requirements`: counts, unobservable requirements (also grouped by reason), unbound requirements
  and compile errors.
- `GET /site-api/v1/violations`: violations with a one-line headline. Query `status` (`open`, `closed` or `all`,
  default `all`), `limit` (1 to 50, default 20), `cursor`.
- `GET /site-api/v1/violations/<id>`: one violation with its evidence and headline.
- `GET /site-api/v1/violations/<id>/traces/<trace id>`: the spans of a trace that is evidence of that violation; any
  other trace is 404. Query `limit` (1 to 500, default 200), `cursor`.
- `GET /site-api/v1/violations/<id>/bugfix.md` and `.../bugfix.zip`: the violation's bugfix spec as a download,
  rendered in memory with no file written; the zip holds `bugfix.md` and `.config.kiro` under
  `.kiro/specs/<folder>/`. Limited to 20 downloads per client address in any 60 s (429 with `Retry-After`).
- `GET /site-api/v1/config`: whether the public demo is on, and the GitHub and video links that are set.

With `SPECHUNTER_PUBLIC_DEMO=1` as well, the fault proxy (`src/site/faults.ts`) serves the shop's fault switches;
without it these paths are 404:

- `GET /site-api/v1/faults`: each switch's state, the milliseconds left before it turns off (`autoOffInMs`) and
  since it was switched on (`onForMs`), and the criterion it breaks, from `demo/shop/fault-map.json`. One shop read
  answers every client for 1 s. The Site remembers in sessionStorage the faults this browser switched on, so a
  switch says "You switched this on" or "Someone else switched this on".
- `POST /site-api/v1/faults/<name>`: body exactly `{"enabled": true}` or `{"enabled": false}` as
  `application/json`, at most 1024 bytes. A request with an `Origin` from another host is 403. Requests are
  limited to 6 per client address and 60 in total in any 60 s, counted before anything else is checked (429 with
  `Retry-After`).

The proxy holds `SPECHUNTER_SHOP_ADMIN_TOKEN` and sends it only to the shop's `/admin/faults` paths, with no
redirects followed and a 5 s timeout; a shop failure is 502. A fault switched on turns itself off after 120 s
(switching it on again keeps the same turn-off time); a failed turn-off is retried every 10 s. At start-up the proxy
turns every fault off, retrying from 2 s and doubling up to 10 s until the shop answers, and at shutdown it turns off
the faults it turned on. The client address for the limits is the socket address, or the last `X-Forwarded-For`
entry when `SPECHUNTER_TRUST_PROXY=1`.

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
| `SPECHUNTER_RETENTION_MS` | how long spans and check results are kept, positive integer ms; the evidence traces of open violations and of the 50 newest violations are kept longer | `86400000` (24 h) |
| `SPECHUNTER_PRUNE_INTERVAL_MS` | time between prunes, integer ms from 1 to 2147483647; each prune also returns freed pages to the file system | `600000` (10 min) |
| `SPECHUNTER_API_TOKEN` | bearer token for the Hunt API; unset or empty disables the API (503) | unset |
| `SPECHUNTER_BUGFIX_ON_OPEN` | `1` writes a bugfix spec for each violation as it opens, read from the store; any other value is off | off |
| `SPECHUNTER_BUGFIX_DIR` | where `SPECHUNTER_BUGFIX_ON_OPEN` writes bugfix specs, as `<dir>/.kiro/specs/<folder>/` | `var/bugfix-specs` |
| `SPECHUNTER_REPO_DIR` | checkout of the monitored code, searched to fill a bugfix spec's Suspected Area (the bugfix downloads too); unset or empty skips the search | unset |

The Suspected Area search reads only the files git tracks (`git ls-files`) when the directory is a git checkout,
so git-ignored files are never read. It skips tests (`test/`, `tests/`, `e2e/`, `fixtures/`, `*.test.*` and
`*.spec.*` scripts), markdown files, `.kiro/` and `docs/`, reads files under a `src` folder first, and stops after
10 files with a match.

Environment variables for the Site, also read by `npm run hunt` (`src/site/config.ts`). A bad value stops start-up
with a message; the start-up log shows tokens only as `set` or `not set`:

| Variable | Meaning | Default |
| --- | --- | --- |
| `SPECHUNTER_SITE` | `1` serves the Site pages, assets and Site views; any other value leaves them 404 | off |
| `SPECHUNTER_PUBLIC_DEMO` | `1` turns on the fault proxy (needs `SPECHUNTER_SITE=1` to be reachable); any other value is off | off |
| `SPECHUNTER_SHOP_URL` | the demo shop the fault proxy reaches, http or https; checked only under the public demo | `http://127.0.0.1:3000` |
| `SPECHUNTER_SHOP_ADMIN_TOKEN` | the shop's `SHOP_ADMIN_TOKEN`, used on the server side only; required when `SPECHUNTER_PUBLIC_DEMO=1` | unset |
| `SPECHUNTER_TRUST_PROXY` | `1` takes the client address for the rate limits from the last `X-Forwarded-For` entry | off |
| `SPECHUNTER_SITE_GITHUB_URL` | GitHub link shown on the Site; must be https | unset, no link |
| `SPECHUNTER_SITE_VIDEO_URL` | video link shown on the Site; must be https | unset, no link |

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

- `npm run demo`: run `npm run build:site` (which builds SpecHunter) and build the shop, then start three processes
  with prefixed output: the hunt server on `127.0.0.1:4318` hunting `.kiro/specs/demo-shop` with
  `demo/shop/bindings.json` (settle and lookback 10000 ms, database `demo/shop/var/hunt.db`, `SPECHUNTER_SITE=1`,
  `SPECHUNTER_REPO_DIR` set to the repository root), the shop on `127.0.0.1:3000` exporting to the hunt server, and
  the traffic generator. The Site is at `http://127.0.0.1:4318/`. Each child gets only a short list of system
  variables plus its own settings. `SHOP_ADMIN_TOKEN` is passed to the shop; without it the fault switches are
  disabled. `SPECHUNTER_API_TOKEN` is passed to the hunt server only; without it the Hunt API is disabled, so the MCP
  server and bugfix CLI cannot read it. With `SPECHUNTER_PUBLIC_DEMO=1` the hunt server also gets
  `SPECHUNTER_PUBLIC_DEMO=1`, `SPECHUNTER_SHOP_URL` and, when set, `SHOP_ADMIN_TOKEN` as
  `SPECHUNTER_SHOP_ADMIN_TOKEN`, so the Site shows the fault switches; without `SHOP_ADMIN_TOKEN` the hunt server
  refuses to start. Ctrl-C stops all three.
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

### Hosting

The hosted demo runs in one container on one always-on Fly.io machine. The commands the human runs to create the app,
the volume and the secrets and to deploy are in the root README's Deploy section; the agent never runs a `fly`
command.

- `node demo/shop/dist/scripts/hosted.js`: the hosted launcher (`demo/shop/scripts/hosted.ts`, built by
  `npm run build -w demo/shop`), the container's command. It exits 1 before starting anything when
  `SPECHUNTER_INGEST_TOKEN`, `SHOP_ADMIN_TOKEN` or `SPECHUNTER_API_TOKEN` is unset or empty (naming the variables,
  never a value) or when it runs as root. Otherwise it creates `/data` if needed and starts the same three processes
  as `npm run demo`: the hunt server on `0.0.0.0:4318` with `SPECHUNTER_SITE=1`, `SPECHUNTER_PUBLIC_DEMO=1`,
  `SPECHUNTER_TRUST_PROXY=1`, the ingest token, the database `/data/hunt.db`, `SPECHUNTER_RETENTION_MS=900000`
  (15 minutes of spans) and `SPECHUNTER_PRUNE_INTERVAL_MS=60000`; the shop on `127.0.0.1:3000` with
  `/data/shop.db`, exporting to the hunt server with `OTEL_EXPORTER_OTLP_HEADERS` set to send the ingest token; and
  the traffic generator at `TRAFFIC_CHECKOUTS_PER_MINUTE=60` and `TRAFFIC_BROWSERS_PER_MINUTE=10`, the lowest rate
  that keeps at least 20 payment charges in every 30 s window. It passes `SPECHUNTER_SITE_GITHUB_URL` and `SPECHUNTER_SITE_VIDEO_URL` on when set, and
  reads no other new variable.
- `Dockerfile`: two stages on `node:22.23.5-bookworm-slim`. The build stage runs `npm ci`, `npm run build:site`,
  `npm run build -w demo/shop` and `npm prune --omit=dev`; the runtime stage copies `/app` and runs
  `deploy/entrypoint.sh`, which hands `/data` to the `node` user and starts the hosted launcher as `node` with
  `setpriv`. The image has no `.git`, so the Suspected Area search walks `/app`.
- `.dockerignore`: keeps `.git`, `node_modules`, `dist`, `var`, `demo/shop/var`, database files, `.env` files and
  every private markdown file out of the build context, with the same `!` exceptions as `.gitignore`.
- `fly.toml`: `app = "spechunter"` and `primary_region = "iad"` (the hosted demo), the Site's GitHub and video links
  in `[env]`, one HTTP service on `internal_port = 4318` with
  `auto_stop_machines = "off"` and `min_machines_running = 1`, a health check on `GET /site-api/v1/config`, the
  `spechunter_data` volume of 1 GB at `/data`, and 512 MB of memory. The three tokens are Fly secrets, never entries
  in it.
- `test/deploy-config.test.ts` (in `npm test`) checks these files: the base image version, the command, the hosted
  hunt server's host and port against `internal_port`, the single service with no port 3000, the machine and volume
  settings, the health check route, that no file assigns a token, the drop to `node`, and the `.dockerignore`
  patterns.
