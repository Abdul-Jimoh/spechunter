---
inclusion: manual
---

# Refresh the public docs

Compare these files with the current code and update only what differs:
`.kiro/steering/product.md`, `.kiro/steering/tech.md`, `.kiro/steering/structure.md`, every committed `README.md`
(list them with `git ls-files README.md '**/README.md'`) and the docs pages in `docs/guide/` with their
`docs/guide/manifest.json` (list them with `git ls-files docs/guide`).

## 1. Gather the facts from the code

- **Source tree.** Run `git ls-files src test demo .kiro` so that only tracked files are listed.
- **Scripts.** Read the `scripts` of the root `package.json` and of each workspace named in its `workspaces` field,
  such as `demo/shop/package.json`.
- **Environment variables.** Find every environment variable read in `src/`, `demo/shop/src/` and
  `demo/shop/scripts/`, whether it is read as `process.env.X`, as `process.env['X']` or through an `env` object filled
  from `process.env`. For each one, note from the code which program reads it, its default and the values it accepts.

## 2. Compare the docs with those facts

- **Status** section of `.kiro/steering/product.md`: every part listed as landed exists in the code, every part that
  now exists is listed as landed, and "Not built yet" names only parts that do not exist.
- **Commands** section of `.kiro/steering/tech.md`: one entry per script, saying what the script runs now.
- **Environment variable tables** of `.kiro/steering/tech.md`: one row per variable each program reads, with its
  meaning and default as the code has them, and no row for a variable the code no longer reads.
- **Layout** block of `.kiro/steering/structure.md`: every listed directory and file exists, entries marked
  `(planned)` that now exist lose the mark, and new directories are added with a one-line description.
- Each committed `README.md`: every command, variable and path it mentions still exists and behaves as described.
- Each page in `docs/guide/`: every command, variable, path and route it mentions still exists and behaves as
  described; the Environment variables page has one row per variable the programs read; the Hunt API page lists
  every Hunt API and Site views route with its query parameters; every page is named once in
  `docs/guide/manifest.json`. Run `npm test`, whose docs test checks the names and routes.

## 3. Edit

- Change only the files listed at the top. Change no code, test, spec, hook or other file. If the code looks wrong,
  say so in the report instead of editing it.
- Describe what the code does now. Never mark planned work as landed; keep `(planned)` for what does not exist yet.
- Keep each file's existing structure, wording style and line width. Change only the lines that differ.
- The "Kiro automation" note in the root `README.md` records the result of a check made by hand: the recompile hook
  fires on saves made by the Kiro agent, not on saves made by hand in the editor. Keep that result. If
  `.kiro/hooks/recompile-on-save.json` has changed, say in the report that the note needs a new hand check.
- Name no file or directory that git ignores. Check any new path with `git check-ignore -v <path>`.

## 4. Report

Finish with a list of each change made: the file, the section, what changed, and the fact from step 1 behind it.
If nothing differs, say that no change was needed.
