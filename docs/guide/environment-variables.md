# Environment variables

Every variable SpecHunter, the demo shop and the traffic generator read, by program.

## Hunt server (`npm run hunt`)

| Variable | Meaning | Default |
| --- | --- | --- |
| `SPECHUNTER_BINDINGS_FILE` | JSON file mapping phrases in requirements to span names | required |
| `SPECHUNTER_SPECS_DIR` | directory searched for `requirements.md` files | `.kiro/specs` |
| `SPECHUNTER_PORT` | listen port, 0 to 65535 | `4318` |
| `SPECHUNTER_HOST` | listen address | `127.0.0.1` |
| `SPECHUNTER_DB_PATH` | SQLite database file | `spechunter.db` |
| `SPECHUNTER_INGEST_TOKEN` | bearer token required on `POST /v1/traces`; unset or empty means no token | unset |
| `SPECHUNTER_LOOKBACK_MS` | how far back evaluation windows reach, positive integer ms | `300000` |
| `SPECHUNTER_SETTLE_MS` | delay before a moment is evaluated, integer ms, 0 allowed | `10000` |
| `SPECHUNTER_RETENTION_MS` | how long spans and check results are kept, positive integer ms; the evidence traces of open violations and of the 50 newest violations are kept longer | `86400000` (24 h) |
| `SPECHUNTER_PRUNE_INTERVAL_MS` | time between prunes, integer ms from 1 to 2147483647; each prune also returns freed pages to the file system | `600000` (10 min) |
| `SPECHUNTER_API_TOKEN` | bearer token for the Hunt API; unset or empty disables it (503) | unset |
| `SPECHUNTER_BUGFIX_ON_OPEN` | `1` writes a bugfix spec for each violation as it opens | off |
| `SPECHUNTER_BUGFIX_DIR` | where those specs go, as `<dir>/.kiro/specs/<folder>/` | `var/bugfix-specs` |
| `SPECHUNTER_REPO_DIR` | checkout searched for a bugfix spec's Suspected Area; unset skips the search | unset |
| `SPECHUNTER_SITE` | `1` serves the site pages and site views; anything else answers 404 for them | off |
| `SPECHUNTER_PUBLIC_DEMO` | `1` turns on the fault switches on the site | off |
| `SPECHUNTER_SHOP_URL` | the demo shop the fault switches reach, http or https | `http://127.0.0.1:3000` |
| `SPECHUNTER_SHOP_ADMIN_TOKEN` | the shop's admin token, used on the server side only; required when `SPECHUNTER_PUBLIC_DEMO` is `1` | unset |
| `SPECHUNTER_TRUST_PROXY` | `1` takes the client address from the last `X-Forwarded-For` entry, for the rate limits | off |
| `SPECHUNTER_SITE_GITHUB_URL` | GitHub link shown on the site; must be https | unset, no link |
| `SPECHUNTER_SITE_VIDEO_URL` | video link shown on the site; must be https | unset, no link |

The server exits at start-up with a message naming the variable when a value is invalid.

## MCP server (`npm run mcp`) and bugfix command (`npm run bugfix`)

| Variable | Meaning | Default |
| --- | --- | --- |
| `SPECHUNTER_URL` | hunt server base URL, http or https, with no user name or password | `http://127.0.0.1:4318` |
| `SPECHUNTER_API_TOKEN` | the hunt server's Hunt API token | required |
| `SPECHUNTER_BUGFIX_DIR` | where bugfix specs are written, resolved from the working directory | `var/bugfix-specs` |
| `SPECHUNTER_REPO_DIR` | checkout searched for the Suspected Area; unset skips the search | unset |

## Checks command (`npm run checks`)

| Variable | Meaning | Default |
| --- | --- | --- |
| `INIT_CWD` | set by npm to the directory the command was typed in; a relative path is resolved from it | the working directory |

## Demo launcher (`npm run demo`)

| Variable | Meaning | Default |
| --- | --- | --- |
| `SHOP_ADMIN_TOKEN` | passed to the shop; under `SPECHUNTER_PUBLIC_DEMO=1` also to the hunt server as `SPECHUNTER_SHOP_ADMIN_TOKEN` | unset, switches off |
| `SPECHUNTER_API_TOKEN` | passed to the hunt server only | unset, Hunt API off |
| `SPECHUNTER_PUBLIC_DEMO` | `1` passes the public demo settings to the hunt server | off |

The launcher sets every other hunt server, shop and traffic variable itself.

## Demo shop (`npm start -w demo/shop`)

| Variable | Meaning | Default |
| --- | --- | --- |
| `SHOP_PORT` | listen port, 0 to 65535 | `3000` |
| `SHOP_HOST` | listen address | `127.0.0.1` |
| `SHOP_DB_PATH` | the shop's SQLite database file | `demo/shop/var/shop.db` |
| `SHOP_ADMIN_TOKEN` | bearer token for the fault switches; unset or empty disables them | unset |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | standard OpenTelemetry exporter endpoint, read by the exporter | `http://localhost:4318` |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | standard traces-only endpoint, read by the exporter | unset |
| `OTEL_EXPORTER_OTLP_HEADERS` | standard exporter headers, such as an ingest token | unset |

## Traffic generator (`npm run traffic -w demo/shop`)

| Variable | Meaning | Default |
| --- | --- | --- |
| `SHOP_URL` | shop base URL, http or https | `http://127.0.0.1:3000` |
| `TRAFFIC_CHECKOUTS_PER_MINUTE` | buyer sessions per minute, above 0 and at most 60000 | `90` |
| `TRAFFIC_BROWSERS_PER_MINUTE` | browsing sessions per minute, 0 to 60000 | `20` |
| `TRAFFIC_DECLINE_SHARE` | share of buyers using the declining test card, between 0 and 1 exclusive | `0.03` |
| `TRAFFIC_MAX_IN_FLIGHT` | sessions running at once; a slot past the cap is skipped and logged | `200` |
