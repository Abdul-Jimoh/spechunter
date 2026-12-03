# SpecHunter

SpecHunter checks, in production, the requirements a team wrote in Kiro specs. This README is a placeholder; a full
one comes later.

Live demo, no login: <https://spechunter.fly.dev>

![SpecHunter home page](docs/images/home.png)

The Home page.

![The Lab with the Card payments check broken](docs/images/lab.png)

The Lab, a few seconds after the "Make payments fail" switch went on: Card payments is broken.

![Autopsy page of violation 3, demo-shop criterion 6.2](docs/images/autopsy.png)

The Autopsy of the violation that switch opened, with its evidence traces and the Kiro bugfix spec download.

![For judges page](docs/images/judges.png)

The For judges page, with the fault switches and the three steps to try.

- What it does and what is built so far: [`.kiro/steering/product.md`](.kiro/steering/product.md)
- Stack, commands and environment variables: [`.kiro/steering/tech.md`](.kiro/steering/tech.md)
- Repository layout: [`.kiro/steering/structure.md`](.kiro/steering/structure.md)
- Running the demo shop and toggling its faults: [`demo/shop/README.md`](demo/shop/README.md)

## Kiro automation

The hook in `.kiro/hooks/recompile-on-save.json` runs `npm run checks -- <path>` and then `npm run test:spec` when a
`requirements.md` file is saved.

The hook fires on saves made by the Kiro agent only. A save made by hand in the editor does not fire it. After editing
a requirements file by hand, run:

```sh
npm run checks -- <path to requirements.md>
npm run test:spec   # optional: parser, compiler and dogfood tests
```

Checked by hand on 2026-11-30 with Kiro 1.5.49. The hook was enabled in the Agent Hooks panel (trigger "File Saved")
and Kiro's log showed it loaded. Saving `.kiro/specs/demo-shop/requirements.md` with Cmd-S gave no hook notification,
no output and no hook event in the log, and no `npm run checks` or `npm run test:spec` process started.

## MCP server

`.kiro/settings/mcp.json` registers one MCP server, `spechunter`, which runs `node dist/mcp/main.js`. It gives Kiro
five tools: `list_checks`, `list_violations`, `get_violation` and `get_trace` read from a running hunt server and are
auto-approved; `write_bugfix_spec` writes files, so Kiro asks before each call.

1. Run `npm run build` first. The server runs from `dist/`, so Kiro cannot start it before a build.
2. Start the hunt server with an API token, for example `SPECHUNTER_API_TOKEN=<your token> npm run demo` (the demo
   launcher passes the token on to the hunt server). Without a token the hunt server's API is disabled.
3. Set `SPECHUNTER_URL` and `SPECHUNTER_API_TOKEN` in the environment Kiro starts from, and add both names to the
   Kiro setting "Mcp Approved Env Vars". The config file holds the secrets only as the references
   `${SPECHUNTER_URL}` and `${SPECHUNTER_API_TOKEN}`, so no token is committed, and Kiro expands a `${VAR}` reference only for an approved
   variable. If one is not approved, the server receives the literal `${...}` text and its error says to approve
   the variable in "Mcp Approved Env Vars" and restart the server.

Local hunt server:

```sh
export SPECHUNTER_URL=http://127.0.0.1:4318
export SPECHUNTER_API_TOKEN=<the token the hunt server was started with>
```

Hosted hunt server:

```sh
export SPECHUNTER_URL=https://<host>
export SPECHUNTER_API_TOKEN=<the hosted hunt server's token>
```

`SPECHUNTER_URL` defaults to `http://127.0.0.1:4318`. It must be an http or https URL with no user name or password
in it.

`write_bugfix_spec` writes `bugfix.md` and `.config.kiro` into `<bugfix dir>/.kiro/specs/<folder>`. The bugfix dir is
`SPECHUNTER_BUGFIX_DIR`, by default `var/bugfix-specs` under the repository root. Open that folder in Kiro as a second
workspace to see the spec. Bugfix specs are never written into SpecHunter's own `.kiro/specs`.
`SPECHUNTER_REPO_DIR` is the checkout of the monitored code, searched to fill the spec's Suspected Area; the config
file sets it to `.`, the working directory the server starts in. To change either variable, set it in the server's
`env` block in `.kiro/settings/mcp.json`.

From the command line, `npm run bugfix -- <violation id> [--overwrite]` writes the same spec with the same
variables.

Kiro check of a written bugfix spec, done by hand on 2026-12-01 with Kiro 1.5.49: with `npm run demo` running and the
`payment-failure` fault on, violation 2 opened (criterion 6.2, 20 of 20 payment calls failed in 30 s), and
`npm run bugfix -- 2` wrote `fix-demo-shop-6-2-violation-2`. With `var/bugfix-specs` opened as its own workspace,
Kiro accepted the spec, including the added Evidence and Suspected Area sections and the generated `specId`:

- the spec was listed under Specs as a bugfix spec;
- `bugfix.md` opened with its Evidence and Suspected Area sections;
- `.config.kiro` was unchanged byte for byte after opening (checked by checksum), with no warnings;
- the spec header showed the bugfix workflow steps: Bugfix, Design, Task list.

Kiro showed no messages.

## Deploy

The hosted demo runs in one container on one always-on Fly.io machine. The container starts three processes through
`node demo/shop/dist/scripts/hosted.js`, all as the unprivileged `node` user:

- the hunt server with the Site and the fault switches on, listening on `0.0.0.0:4318`, the only port Fly exposes;
  it keeps 15 minutes of spans (plus the evidence traces of open violations and of the 50 newest) and prunes every
  minute;
- the demo shop on `127.0.0.1:3000`, reachable only inside the machine, exporting its traces to the hunt server
  with the ingest token;
- the traffic generator, sending 60 buyers and 10 browsers a minute to the shop, the lowest rate that keeps at least
  20 payment charges in every 30-second window.

Both SQLite databases live on a 1 GB Fly volume mounted at `/data` (`/data/hunt.db` and `/data/shop.db`), so they
survive a redeploy. The files are `Dockerfile`, `.dockerignore`, `fly.toml` and `deploy/entrypoint.sh`;
`test/deploy-config.test.ts` checks them in `npm test`.

The image has not been built on this machine, because Docker is not installed here. It was checked by running the
Dockerfile's build steps directly (`npm ci`, `npm run build:site`, `npm run build -w demo/shop`,
`npm prune --omit=dev`). `fly deploy` builds the image on Fly's remote builder, so a local
Docker install is not needed to deploy.

### Prerequisites

- `flyctl` installed ([install guide](https://fly.io/docs/flyctl/install/)) and a Fly.io account with a payment card
  on file.
- `openssl`, to generate the tokens.
- A shell in the repository root, where `fly.toml` is.

### Commands

Edit the two placeholders in `fly.toml` first: set `app` to the app name (it becomes `<app>.fly.dev`) and
`primary_region` to a Fly region code, for example `ams` (`fly platform regions` lists them). Then run, in order:

```sh
fly auth login
app=<the app name from fly.toml>
region=<the primary_region from fly.toml>
fly apps create "$app"
fly volumes create spechunter_data --app "$app" --region "$region" --size 1
api_token=$(openssl rand -hex 32)
shop_admin_token=$(openssl rand -hex 32)
ingest_token=$(openssl rand -hex 32)
fly secrets set --app "$app" SPECHUNTER_API_TOKEN="$api_token" SHOP_ADMIN_TOKEN="$shop_admin_token" SPECHUNTER_INGEST_TOKEN="$ingest_token"
fly deploy --app "$app" --ha=false
```

The tokens are generated into shell variables, so the shell history holds only `$(openssl rand -hex 32)` and the
variable names, never a value. Fly does not show a secret's value again after `fly secrets set`, so store
`$api_token` in a password manager before closing the shell: the MCP server and `npm run bugfix` need it to read the
hosted Hunt API. `fly volumes create` asks for confirmation because a single volume has no copy on another machine.
`--ha=false` keeps `fly deploy` to one machine instead of the spare machine it creates by default.

`fly apps create` is used rather than `fly launch` because the repository already has its `fly.toml`:
`fly apps create` creates the app without deploying and leaves `fly.toml` alone, whereas `fly launch` is the command
that generates a configuration ([fly apps create](https://docs.fly.io/flyctl/apps-create)).

Check the deploy:

```sh
fly status --app "$app"
fly logs --app "$app"
curl -fsS "https://$app.fly.dev/site-api/v1/config"
curl -fsS -o /dev/null -w '%{http_code}\n' "https://$app.fly.dev/lab"
curl -fsS -H "Authorization: Bearer $api_token" "https://$app.fly.dev/api/v1/checks"
```

`fly status` shows one machine in the `started` state with its health check passing. `fly logs` shows the hunt
server, shop and traffic generator starting with prefixed output. The health route `/site-api/v1/config` answers
JSON with `publicDemo` set to `true`, `/lab` answers `200`, and the Hunt API lists the three demo-shop checks.

To show the GitHub and video links on the Site, uncomment `SPECHUNTER_SITE_GITHUB_URL` and
`SPECHUNTER_SITE_VIDEO_URL` in the `[env]` block of `fly.toml`, set them to https URLs, and run `fly deploy` again.

### Secrets

The launcher refuses to start, naming the missing variables, unless all three are set. They are set only as Fly
secrets; no file in the repository or the image holds a value.

| Secret | What it protects | Who uses it |
| --- | --- | --- |
| `SPECHUNTER_API_TOKEN` | the Hunt API (`/api/v1/*`); without it the API answers 503 | the hunt server checks it; you send it from the MCP server (`SPECHUNTER_API_TOKEN`) and `npm run bugfix` |
| `SHOP_ADMIN_TOKEN` | the shop's fault switches (`/admin/faults`) | the shop checks it; the launcher also passes it to the hunt server as `SPECHUNTER_SHOP_ADMIN_TOKEN` so the Site's fault proxy can flip the switches. It never leaves the machine, and visitors never see it |
| `SPECHUNTER_INGEST_TOKEN` | the OTLP ingest endpoint (`POST /v1/traces`) | the hunt server checks it; the shop's exporter in the container sends it, and anything sending traces from outside must send it too |

The Hunt API needs `SPECHUNTER_API_TOKEN` as `Authorization: Bearer <token>`, and the ingest endpoint needs
`SPECHUNTER_INGEST_TOKEN` the same way. The Site pages and the Site views under `/site-api/v1/` are public and need
no token. To point the MCP server at the hosted demo, follow the "Hosted hunt server" step above with
`SPECHUNTER_URL=https://<app>.fly.dev`.

### Cost

Fly bills for the resources used, with no platform fee. From [Fly.io's pricing page](https://docs.fly.io/about/pricing),
checked on 2026-12-03, with prices for its cheapest regions (`iad`, `ewr`); other regions cost a little more:

- one `shared-cpu-2x` machine with 512 MB of RAM, running all the time: about $4.39 per 30 days;
- one 1 GB volume: $0.15 per month, billed while it exists, even with the machine stopped;
- outbound data: $0.02 per GB in North America and Europe; inbound data and the shared IPv4 address are free, and so
  is building the image on Fly's builder.

That is about $4.54 a month plus outbound data, a total the maintainer checked against the pricing page. A personal organization on Fly's Free plan gets $5 of usage a month
once a card is added, which covers this setup at these prices. Fly can change its prices; check the pricing page
before deploying.

### Stop it

```sh
fly scale count 0 --app "$app"
fly apps destroy "$app"
```

`fly scale count 0` removes the machine, so compute billing stops and the site goes offline; the volume and its
databases stay (and keep costing $0.15 a month), and `fly deploy --app "$app" --ha=false` brings the demo back.
`fly apps destroy` deletes the app, its volume, its databases and its secrets, and stops all billing for it. It
cannot be undone.
