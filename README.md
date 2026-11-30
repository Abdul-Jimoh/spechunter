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
