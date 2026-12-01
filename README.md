# SpecHunter

SpecHunter checks, in production, the requirements a team wrote in Kiro specs. This README is a placeholder; a full
one comes later.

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
   Kiro setting "Mcp Approved Env Vars". The config file holds only the references `${SPECHUNTER_URL}` and
   `${SPECHUNTER_API_TOKEN}`, so no token is committed, and Kiro expands a `${VAR}` reference only for an approved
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
workspace to see the spec. Bugfix specs are never written into SpecHunter's own `.kiro/specs`. Set
`SPECHUNTER_REPO_DIR` to the checkout of the monitored code to fill the spec's Suspected Area from a search of that
code. To change either variable, add it to the server's `env` block in `.kiro/settings/mcp.json`.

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
