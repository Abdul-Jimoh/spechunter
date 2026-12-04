# AGENTS.md

A map of this repository for coding agents. SpecHunter parses the EARS requirements in Kiro specs
(`.kiro/specs/**/requirements.md`), compiles the observable ones into latency, error-rate and sequence checks,
evaluates them over OpenTelemetry traces received on OTLP/HTTP, records violations with their evidence traces in
SQLite, and writes a Kiro bugfix spec for a violation. The steering files in `.kiro/steering/` are the detailed
reference: `product.md` (what is built), `tech.md` (stack, commands, environment variables, routes) and
`structure.md` (layout).

## Where things live

| Path | What it holds |
| --- | --- |
| `.kiro/specs/` | one Kiro spec per build phase (`ears-compiler`, `telemetry-hunt`, `demo-shop`, `bugfix-and-mcp`, `interface`), each with requirements, design and tasks |
| `.kiro/steering/` | product, tech and structure steering, and `docs-refresh.md` (manual inclusion) |
| `.kiro/hooks/recompile-on-save.json` | runs `npm run checks` then `npm run test:spec` when the Kiro agent saves a `requirements.md` |
| `.kiro/settings/mcp.json` | registers the `spechunter` MCP server (`node dist/mcp/main.js`) |
| `src/ears/` | EARS parser and pretty-printer (pure) |
| `src/checks/` | check compiler, bindings, serializer (pure) |
| `src/otlp/` | OTLP/HTTP receiver, JSON and protobuf codecs, span mapper |
| `src/evaluator/` | reference evaluator, windows, violation rule, hunt runner |
| `src/store/` | SQLite store on `node:sqlite` and the read queries |
| `src/api/` | Hunt API (`/api/v1/*`, bearer token) and its HTTP client |
| `src/bugfix/` | bugfix-spec writer and the Suspected Area search |
| `src/mcp/` | MCP server on stdio and its five tools |
| `src/cli/` | `npm run checks` and `npm run bugfix` |
| `src/site/` | the Site on the shared port: static files, security headers, Site views, Lab snapshot, fault proxy, rate limiter, zip archive |
| `src/hunt-server.ts` | entry point of `npm run hunt` |
| `apps/site/` | Site source (Vite, plain TypeScript), built into `dist/site-assets/` |
| `docs/guide/` | the public guide, rendered into the Site's Docs pages |
| `docs/images/` | the README screenshots |
| `demo/shop/` | the instrumented demo shop (npm workspace), its fault switches, traffic generator, launchers and tests |
| `proto/` | vendored OTLP `.proto` files |
| `test/` | unit and property tests mirroring `src/`; `test/fixtures/` holds sample requirements, bindings, traces and golden bugfix specs |
| `Dockerfile`, `.dockerignore`, `fly.toml`, `deploy/entrypoint.sh` | hosting config for one Fly.io machine |
| `spec-bindings.json` | maps a spec folder to its binding file for `npm run checks` |

`dist/`, `var/`, `demo/shop/var/`, databases and `.env` files are git-ignored.

## Setup

Node.js 22.13 or later (`node:sqlite` is needed; `package.json` sets `engines.node` to `>=22.13`), then:

```sh
npm ci
```

## Run everything locally

```sh
export SHOP_ADMIN_TOKEN="$(openssl rand -hex 32)"
export SPECHUNTER_API_TOKEN="$(openssl rand -hex 32)"
SPECHUNTER_PUBLIC_DEMO=1 npm run demo
```

`npm run demo` builds SpecHunter, the Site and the shop, then starts the hunt server on `127.0.0.1:4318` (Site at
`http://127.0.0.1:4318/`), the shop on `127.0.0.1:3000` and the traffic generator. Each variable is optional:

- `SHOP_ADMIN_TOKEN` turns on the shop's fault switches (`/admin/faults`); without it they are disabled.
- `SPECHUNTER_PUBLIC_DEMO=1` shows the switches on the Site's Lab and For judges pages; it needs `SHOP_ADMIN_TOKEN`,
  or the hunt server refuses to start.
- `SPECHUNTER_API_TOKEN` turns on the Hunt API, which the MCP server and `npm run bugfix` read.

Ctrl-C stops all three processes. `demo/shop/README.md` covers the shop, its switches and the exporter settings.

## Tests

| Command | What it runs | Needs |
| --- | --- | --- |
| `npm test` | four type-checks, then the Vitest `node` project (`test/`, `demo/shop/test/`) and the jsdom `site` project (`apps/site/test/`); no end-to-end tests | nothing beyond `npm ci` |
| `npm run test:spec` | parser, compiler and dogfood tests | nothing |
| `npm run test:e2e:hunt` | `test/hunt-server.e2e.test.ts`, the hunt server in-process from `src/` | nothing; no build |
| `npm run test:e2e:demo` | `demo/shop/e2e/faults.e2e.test.ts`: each fault switch opens its violation and it closes again | builds first; several minutes; starts its own processes on free ports with generated tokens |
| `npm run test:e2e:bugfix` | `test/mcp/main.e2e.test.ts` (built MCP server over stdio) and `demo/shop/e2e/bugfix.e2e.test.ts` (writes the spec of a `payment-failure` violation through `write_bugfix_spec`) | builds first |
| `npm run test:e2e:site` | `apps/site/e2e/site.e2e.test.ts` with Playwright and axe | builds first; the system Google Chrome (`channel: 'chrome'`), no browser download |

## README claims and their proof

| Claim in `README.md` | Proof | Expected result |
| --- | --- | --- |
| Live demo at https://spechunter.fly.dev | `curl -fsS https://spechunter.fly.dev/site-api/v1/config` | `{"publicDemo":true}` |
| The hook runs `npm run checks -- <path>` then `npm run test:spec` on a save by the Kiro agent | `test/kiro-config.test.ts` ("Recompile_Hook file", "Recompile_Hook command") | passes in `npm test` |
| A save by hand in the editor does not fire the hook | checked by hand with Kiro 1.5.49 on 2026-11-30, recorded in the README; no automated test | none |
| `mcp.json` registers one `spechunter` server on `node dist/mcp/main.js`, holds its secrets only as `${...}` references (and `SPECHUNTER_REPO_DIR` as `.`), auto-approves the four read tools and not `write_bugfix_spec` | `test/kiro-config.test.ts` ("MCP_Config") | passes in `npm test` |
| The MCP server has five tools: `list_checks`, `list_violations`, `get_violation`, `get_trace`, `write_bugfix_spec` | `test/mcp/tools.test.ts` ("lists the five tools ..."), `test/mcp/main.e2e.test.ts` | passes |
| An unset or unexpanded token makes every tool answer with an error naming "Mcp Approved Env Vars" | `test/mcp/tools.test.ts` (14.6), `test/mcp/main.e2e.test.ts` | passes |
| `write_bugfix_spec` writes `bugfix.md` and `.config.kiro` and never into SpecHunter's own `.kiro/specs` | `test/mcp/tools.test.ts` ("refuses SpecHunter's own root ..."), `test/bugfix/write-files.test.ts`, `demo/shop/e2e/bugfix.e2e.test.ts` | passes |
| `npm run bugfix -- <id>` writes the same spec | `test/cli/bugfix.test.ts` | passes in `npm test` |
| The written spec follows Kiro's bugfix format | `test/bugfix/kiro-sample.test.ts` against `test/fixtures/kiro-bugfix-sample/`, golden files in `test/fixtures/bugfix-golden/` | passes in `npm test` |
| Kiro accepted a written bugfix spec (violation 2, criterion 6.2) | checked by hand with Kiro 1.5.49 on 2026-12-01, recorded in the README; no automated test | none |
| The demo launcher passes the API token to the hunt server only | `demo/shop/test/demo-launcher.test.ts` | passes in `npm test` |
| The demo-shop spec compiles into three checks (6.1 latency, 6.2 error rate, 6.3 sequence) | `test/demo-shop-spec.test.ts`; `npm run checks -- .kiro/specs/demo-shop/requirements.md` | the command prints `latency checks: 6.1`, `error-rate checks: 6.2`, `sequence checks: 6.3`, `unobservable requirements: 76`, `parse errors: 0`, `compile errors: 0`, exit 0 |
| Every requirement in this repository's specs parses and round-trips | `test/dogfood.test.ts` (`npm run test:spec`) | passes |
| The container runs three processes as `node`; hunt server on `0.0.0.0:4318`, shop on `127.0.0.1:3000`; databases on the 1 GB `/data` volume; one always-on machine | `test/deploy-config.test.ts`, `demo/shop/test/hosted.test.ts` | passes in `npm test` |
| The launcher refuses to start without the three secrets, naming them, and refuses to run as root | `demo/shop/test/hosted.test.ts` ("missingSecrets and refusal (26.7)"), `test/deploy-config.test.ts` | passes in `npm test` |
| No repository file holds a token value | `test/deploy-config.test.ts` ("no Deploy_Config file holds a token-like value"), `test/kiro-config.test.ts` ("holds no token value") | passes in `npm test` |
| The shop exporter sends the ingest token and the receiver refuses a wrong one | `demo/shop/test/hosted.test.ts` ("shop exporter to receiver round trip (26.6)") | passes in `npm test` |
| The Site pages and `/site-api/v1/` views need no token; the Hunt API needs `SPECHUNTER_API_TOKEN` | `test/site/views.test.ts`, `test/api/auth.property.test.ts`, `test/api/handler.test.ts` | passes in `npm test` |
| A fault switch turns itself off after 120 s; the fault proxy's rate limits | `test/site/faults.test.ts`, `test/site/ratelimit.test.ts`, `test/site/ratelimit.property.test.ts` | passes in `npm test` |
| A fault switch opens the matching violation, which then closes | `npm run test:e2e:demo` | each of `slow-db`, `payment-failure`, `skip-email` opens one violation on 6.1, 6.2, 6.3 and it clears |
| The Fly prices in the Cost section | Fly.io's pricing page, checked on 2026-12-03; not testable from the repository | none |

## Hosted demo

https://spechunter.fly.dev runs the hunt server, the demo shop and the traffic generator in one container on one
Fly.io machine, with the public demo on. The Site pages, the Site views and the fault switches need no login; each
switch turns itself off after 120 s. The Hunt API and the ingest endpoint need tokens that are Fly secrets and are not
in the repository.

## Demo data

- Catalog: `demo/shop/data/catalog.json`, 50 products priced from a pinned Open Prices snapshot (Open Food Facts),
  a derivative database under the ODbL 1.0; the notice and source revision are in `demo/shop/data/NOTICE.txt`. It is
  rebuilt with `npm run build:catalog -w demo/shop`, which checks the snapshot's SHA-256.
- Traffic: `demo/shop/src/traffic/` sends buyer and browsing sessions to the shop (90 checkouts and 20 browsers per
  minute by default, 3% of buyers with a declining test card). Every figure on the Lab and Autopsy pages comes from
  the shop's own spans; none is invented.

## Known limits

- The GitHub connection is not built: specs are read from a local directory (`SPECHUNTER_SPECS_DIR`).
- The optional property tests 5 to 8 of the `interface` spec (tasks 2.2, 2.6, 2.7 and 6.2: Site views against the
  Hunt API, measurement series, waterfall geometry, downloaded bugfix spec) are not written.
- The Docker image has only been built on Fly's remote builder, never locally; the Dockerfile's build steps were run
  directly instead.
- Only three check shapes exist (latency, error rate, sequence); every other requirement is listed as unobservable.
- The Recompile hook fires on saves by the Kiro agent only, not on saves by hand in the editor.
- The hosted demo is one machine with one volume and no replica.
- The fault switches are shared: there is one public demo, so a switch any visitor turns on affects everyone. Each
  turns off on its own after 120 s, and the switch says whether this browser or someone else turned it on.
