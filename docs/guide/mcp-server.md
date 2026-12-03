# MCP server for Kiro

SpecHunter ships an MCP server so Kiro can read checks, violations and traces, and write a bugfix spec. The server
runs on stdio and reads a running hunt server through the Hunt API.

## Set it up

1. Run `npm run build`. The server runs from `dist/mcp/main.js`, so Kiro cannot start it before a build.
2. Start the hunt server with a Hunt API token, for example `SPECHUNTER_API_TOKEN=<token> npm run demo`.
3. Set `SPECHUNTER_URL` and `SPECHUNTER_API_TOKEN` in the environment Kiro starts from.
4. Add both names to the Kiro setting "Mcp Approved Env Vars".

`.kiro/settings/mcp.json` registers the server as `spechunter`. It holds the secrets only as the references
`${SPECHUNTER_URL}` and `${SPECHUNTER_API_TOKEN}`, so no token is committed, and sets `SPECHUNTER_REPO_DIR` to `.`. Kiro expands a reference only for an approved variable. An
unapproved one reaches the server as literal `${...}` text, and every tool call answers with an error that says so.

## Tools

| Tool | Input | Approval |
| --- | --- | --- |
| `list_checks` | `spec`, `criterion`, `limit` (1 to 200), `cursor` | auto-approved |
| `list_violations` | `status` (`open`, `closed`, `all`), `since` (Unix ms), `spec`, `criterion`, `limit` (1 to 200), `cursor` | auto-approved |
| `get_violation` | `id` | auto-approved |
| `get_trace` | `traceId` (32 hex digits), `limit` (1 to 500), `cursor` | auto-approved |
| `write_bugfix_spec` | `violationId`, `overwrite` | Kiro asks first |

`write_bugfix_spec` writes `bugfix.md` and `.config.kiro` under `SPECHUNTER_BUGFIX_DIR` (default `var/bugfix-specs`).
It never writes into SpecHunter's own `.kiro/specs`. `SPECHUNTER_REPO_DIR` is the checkout of the monitored code
searched to fill the spec's Suspected Area; `mcp.json` sets it to `.`, the server's working directory.

## From the command line

`npm run bugfix -- <id> [--overwrite]` writes the same spec with the same variables. An existing spec is left
unchanged unless `--overwrite` is given.
