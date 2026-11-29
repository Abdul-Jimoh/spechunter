# Implementation Plan: Bugfix and MCP

## Overview

The plan builds from the inside out. It starts with the Evidence_Guard, which every later output passes through, then the store's schema version 2 and the read-only HuntReader, then the Hunt_API: its pure parts (views, query parsing, cursors, page fitting, auth and the handler), and then the dispatcher that mounts it on the OTLP port together with the telemetry-hunt 2.6 amendment, as one unit. A checkpoint follows. Next come the Kiro automation: the Checks_CLI with `spec-bindings.json`, the Recompile_Hook and the Docs_Refresh_Command. The Bugfix_Writer follows: the pure core (Bugfix_Spec_Id, reason parsing, search terms, report, template and renderer) with its properties, then the Area_Search, file writing and Auto_Bugfix. The HuntApiClient is built before the Bugfix_CLI, because the CLI reads through it. The fixture comparison against the Kiro_Bugfix_Sample is the last writer task. A second checkpoint follows, then the MCP_Server and its tools, a third checkpoint, the MCP_Config and README section, the Bugfix_E2E_Test, the Manual_Kiro_Check (a human step), the steering updates, and a final checkpoint.

Every task or sub-task that produces tested work ends with one focused local commit once its tests pass, staging its files by name, with a message saying what it does and no AI attribution. Nothing is pushed without the human's yes. No `.env` file or token is committed, and `SPECHUNTER_API_TOKEN` is never printed or logged.

## Tasks

- [ ] 1. Build the Evidence_Guard
  - [ ] 1.1 Implement the shared telemetry types and the Evidence_Literal
    - `src/api/types.ts`: `TelemetryString`, `TelemetryValue` and the response types of design.md section 7 (`CheckItem`, `ViolationItem`, `BindingView`, `CheckDetail`, `SpanView`, `ViolationDetail`, `Page<T>`, `TracePage`)
    - `src/evidence/literal.ts`: `evidenceString` (printable ASCII as itself except `"` and `\`; backtick, `<`, `>`, `&` and every other code unit as lowercase `\uXXXX`) and `evidenceJson(value, indent 0 | 2)` with keys in insertion order, finite numbers via `String(n)` and `-0` as `0`
    - Pure: no `node:*` imports
    - Commit: "Evidence guard: shared telemetry types and evidence literal"
    - _Requirements: 9.3_

  - [ ] 1.2 Write property test for the Evidence_Literal
    - **Property 11: An Evidence_Literal round-trips and is inert**
    - **Validates: Requirements 9.3**
    - File: `test/evidence/literal.property.test.ts`; strings including lone surrogates, surrogate pairs, U+2028, U+2029, direction marks, control characters and backticks; at least 100 runs; tag `// Feature: bugfix-and-mcp, Property 11: ...`
    - Commit: "Evidence guard: evidence literal property"

  - [ ] 1.3 Implement the allow-list and Value_Cap
    - `src/evidence/guard.ts`: `VALUE_CAP = 256`, `capValue` counting code points (never splitting a surrogate pair), `allowedAttributesOf(check)` (attribute filter keys, error condition attribute, correlation attribute, plus `http.route` and `http.response.status_code`), `reduceAttributes` returning a key/value list sorted by key, `guardSpan`
    - Unit tests in `test/evidence/literal.test.ts`: `capValue` at 255, 256 and 257 code points and across a surrogate pair; a table of adversarial strings through `evidenceString` read back with `JSON.parse`; a `__proto__` key stays an ordinary entry
    - Commit: "Evidence guard: allow-list and value cap"
    - _Requirements: 9.1, 9.2, 9.5, 9.8_

- [ ] 2. Prepare the store for reading
  - [ ] 2.1 Add schema version 2 with `closed_seq`
    - `src/store/schema.ts`: `SCHEMA_VERSION = 2`, `closed_seq INTEGER` in the `violations` DDL
    - `src/store/store.ts`: migration from version 1 in one transaction (add the column when `PRAGMA table_info` lacks it, backfill `closed_seq = id` for closed rows, write version 2); the close statement sets `closed_seq = COALESCE(MAX(closed_seq), 0) + 1`; `applyEvaluation` returns `{ openedViolationId?: number }`
    - Unit tests in `test/store/migration.test.ts`: a version-1 file with open and closed Violations is backfilled, set to version 2 and keeps every row; a fresh database has the column; close sequence numbers strictly increase
    - Run `npm test`; all tests pass, including the existing store and runner tests
    - Commit: "Store: schema version 2 with close sequence"
    - _Requirements: 4.18_

  - [ ] 2.2 Implement the HuntReader
    - `src/store/reader.ts`: the `HuntReader` interface of design.md "HuntReader", prepared `SELECT` statements only, row-value keyset comparisons with bound parameters, `json_each(?)` for check-id filters, the snapshot filter for violations, `evidenceSpans` returning spans, total and missing keys
    - `openHuntStore` gains a `reader` on the same `DatabaseSync` handle
    - Unit tests in `test/store/reader.test.ts`: each method against a seeded `:memory:` store; a source scan finds no `INSERT`, `UPDATE`, `DELETE` or DDL in `reader.ts`
    - Commit: "Store: read-only hunt reader"
    - _Requirements: 4.4, 7.8, 8.3, 8.6_

  - [ ] 2.3 Write the shared test generators
    - `test/api/arbitraries.ts`: seeded stores (spans, checks, Check_Results, open and closed Violations through the normal write path), Adversarial Telemetry strings and attribute maps with an embedded `INJ-<n>` marker, query strings with known and unknown parameters, `CursorBody` values, small requirement sets; reuse `test/evaluator/arbitraries.ts` and `test/otlp/arbitraries.ts`
    - A smoke test in `test/api/arbitraries.test.ts` that a sample seeded store opens and holds Violations
    - Commit: "Tests: seeded store and adversarial telemetry generators"

- [ ] 3. Build the Hunt_API core
  - [ ] 3.1 Implement Spec_Name and the response views
    - `src/spec-name.ts`: `specNameOf` and `displaySpecPath` as in design.md section 1
    - `src/api/views.ts`: `checkItem`, `violationItem`, `violationDetail`, `spanView`, the exported check comparator (Spec_Name, criterion number by number, Check_Id; absent last); every Telemetry_Value through the Evidence_Guard; non-held checks described from `storedCheck`; evidence spans cut to 100
    - Unit tests in `test/api/views.test.ts`: `specNameOf` for relative, absolute, nested and no-`.kiro/specs` paths; `displaySpecPath` inside and outside `cwd`; comparator puts `6.10` after `6.9`; a Violation whose check is no longer held is still described
    - Commit: "Hunt API: spec names and response views"
    - _Requirements: 6.1, 6.4, 7.1, 7.8, 8.1, 8.2, 8.3, 8.6_

  - [ ] 3.2 Implement query parsing and cursors
    - `src/api/query.ts`: `parseQuery` (unknown or repeated parameter is a `ParamError` naming it), `parseLimit` with `/^[0-9]+$/` and the range, and the `since`, `criterion`, `spec`, `status`, `id` and `traceId` rules of design.md section 6
    - `src/api/cursor.ts`: `encodeCursor`, `decodeCursor` with the strict shape check and the 2048-character limit, `cursorMatches` with defaults applied (`status` unset counts as `all`)
    - Commit: "Hunt API: query parsing and cursors"
    - _Requirements: 4.6, 4.12, 4.15, 8.5_

  - [ ] 3.3 Write property test for cursors
    - **Property 6: A cursor round-trips and is accepted only for its own endpoint and filters**
    - **Validates: Requirements 4.15**
    - File: `test/api/cursor.property.test.ts`; arbitrary strings, truncated and edited base64url, and well-formed cursors for other endpoints, filters and traceIds; at least 100 runs; tagged
    - Commit: "Hunt API: cursor property"

  - [ ] 3.4 Implement page fitting under the Response_Cap
    - `src/api/paging.ts`: `fitPage` as in design.md section 9, with the exact running size, the single-oversized-item rule and `nextCursor` whenever a candidate follows the page
    - Unit tests in `test/api/paging.test.ts`: cut by limit, cut by cap, one item over the cap, last page without `nextCursor`
    - Commit: "Hunt API: page fitting under the response cap"
    - _Requirements: 4.13, 4.14, 4.16, 4.17_

  - [ ] 3.5 Implement authentication and the request handler
    - `src/api/auth.ts`: `tokenMatches` comparing SHA-256 digests of the header and `Bearer <token>` with `crypto.timingSafeEqual`; a missing header hashed as the empty string
    - `src/api/handler.ts`: `handleApiRequest(req, deps)` with the check order of design.md section 6 (503 without a token, 401, 405 with `Allow: GET`, 404 route, 400 naming the parameter, 404 missing id, 503 on a reader throw, 200); the four routes; Page_Limit 50 / Max 200, Trace_Page_Limit 200 / Max 500; asks the reader for `limit + 1`; bodies built with `evidenceJson`; `Content-Type: application/json`; one log line per 4xx or 5xx with status, method and path only
    - _Requirements: 4.3, 4.5, 4.6, 4.7, 4.8, 4.9, 4.10, 4.11, 4.12, 5.1, 5.2, 5.4, 5.6, 6.1, 6.2, 6.3, 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 8.1, 8.4, 8.5_

  - [ ] 3.6 Write property test for authentication
    - **Property 4: The API reads nothing and answers only 401 or 503 without the token**
    - **Validates: Requirements 4.4, 5.1, 5.2, 5.7**
    - File: `test/api/auth.property.test.ts`; a reader proxy that records calls; headers near the token (prefix, suffix, case, spaces, other schemes) and no token configured; at least 100 runs; tagged
    - Commit with 3.5 once green: "Hunt API: authentication and request handler"

  - [ ] 3.7 Write property test for parameter validation
    - **Property 5: Query and path parameters are validated and named**
    - **Validates: Requirements 4.6, 4.12, 8.5**
    - File: `test/api/params.property.test.ts`; at least 100 runs; tagged
    - Commit: "Hunt API: parameter validation property"

  - [ ] 3.8 Write property test for paging
    - **Property 7: Pages cover exactly the matching items once, in order, under every filter**
    - **Validates: Requirements 4.11, 4.13, 4.14, 4.18, 6.2, 6.3, 6.4, 6.5, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.9, 8.4**
    - File: `test/api/paging.property.test.ts`; all three Paged_Endpoints, every filter combination, varying `limit` per page, new spans, checks and Violations (including closes) inserted between page requests; at least 100 runs; tagged
    - Commit: "Hunt API: paging property"

  - [ ] 3.9 Write property test for the Response_Cap
    - **Property 8: Every response fits the Response_Cap**
    - **Validates: Requirements 4.16, 4.17, 4.19**
    - File: `test/api/cap.property.test.ts`; Adversarial Telemetry and small generated caps; at least 100 runs; tagged
    - Commit: "Hunt API: response cap property"

  - [ ] 3.10 Write property test for evidence spans
    - **Property 9: Evidence spans are the first hundred present, with the total and the missing keys**
    - **Validates: Requirements 8.3, 8.6**
    - File: `test/api/evidence-spans.property.test.ts`; Violations with more than 100 evidence keys and keys whose spans were pruned; at least 100 runs; tagged
    - Commit: "Hunt API: evidence spans property"

- [ ] 4. Serve the Hunt_API on the shared port
  - [ ] 4.1 Read the API token in the Hunt_Server config
    - `src/hunt-server.ts`: `apiToken` from `SPECHUNTER_API_TOKEN`, empty counted as unset; the config log line gains `api token: set` or `api token: not set`, never the value
    - Unit tests in the existing hunt-server config tests: unset, empty and set; a capturing logger never sees the token value
    - Commit: "Hunt server: read the API token"
    - _Requirements: 5.3, 5.6_

  - [ ] 4.2 Mount the API behind a path dispatcher and amend telemetry-hunt 2.6 (one unit, one commit)
    - `src/api/http.ts`: `createApiListener(deps)` (node adapter copying method, url and `authorization` into an `ApiRequest`) and `createHuntListener({ receiver, api })` sending `/v1/traces` to the receiver, `/api/v1` and `/api/v1/*` to the API, and every other path to a 404 JSON answer
    - `src/hunt-server.ts`: `startHuntServer` builds the server as `createServer(createHuntListener({ receiver: createReceiver(...), api: createApiListener(...) }))` with `heldChecks: () => loaded.checks` and `cwd: process.cwd()`
    - `.kiro/specs/telemetry-hunt/requirements.md`: change criterion 2.6 to "IF a request targets a path other than `/v1/traces` or a Hunt_API path under `/api/v1/`, THEN THE OTLP_Receiver SHALL respond with status 404" and add a note naming bugfix-and-mcp criterion 4.2
    - `test/otlp/receiver.test.ts`: run "answers 404 for another path" against `createHuntListener`, and add the case that `GET /api/v1/checks` is not 404
    - Run `npm test`; all tests pass, including the dogfood round trip of the edited requirements file
    - Commit: "Serve the Hunt API on the OTLP port and amend telemetry-hunt 2.6"
    - _Requirements: 4.1, 4.2, 5.5_

  - [ ] 4.3 Write property test for path routing
    - **Property 3: Path routing sends only API and traces paths off the 404 branch**
    - **Validates: Requirements 4.1, 4.2**
    - File: `test/api/routing.property.test.ts`; paths near `/v1/traces` and `/api/v1` (trailing slashes, case, query strings, encoded characters); at least 100 runs; tagged
    - Commit: "Hunt API: routing property"

  - [ ] 4.4 Write the Hunt_API HTTP tests
    - `test/api/handler.test.ts`: one `http.Server` on port 0 behind `createHuntListener`, driven with `fetch`: receiver and API on one port (4.1); 405 with `Allow: GET` (4.3); JSON content type on every answer (4.5); a throwing reader gives 503 and the log line holds no header (4.8); the Ingest_Token accepted only on `/v1/traces` and the API_Token only under `/api/v1/` (5.5); empty token as unset (5.3); `tokenMatches` with unequal lengths (5.4); a capturing logger across 401, 503 and 200 (5.6); item fields of each endpoint (6.1, 7.1, 8.1); a Violation whose check is no longer held (7.8)
    - Commit: "Hunt API: HTTP tests"
    - _Requirements: 4.1, 4.3, 4.5, 4.8, 5.3, 5.4, 5.5, 5.6, 6.1, 7.1, 7.8, 8.1_

  - [ ] 4.5 Forward the API token in the demo launcher
    - `demo/shop/scripts/demo.ts`: pass `SPECHUNTER_API_TOKEN` to the hunt child only, and print whether the Hunt_API is enabled, never the value
    - `demo/shop/test/demo-launcher.test.ts`: the token reaches only the hunt environment and appears in no log line
    - Commit: "Demo launcher: forward the API token to the hunt"
    - _Requirements: 5.6_

- [ ] 5. Checkpoint - Hunt_API complete
  - Run `npm test`; all tests pass
  - Ask the human whether to push the commits so far to the private `origin` as a backup (it uploads the evidence guard, store version 2, reader, Hunt_API and the telemetry-hunt amendment; no cost). Push only on a yes
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 6. Compile one requirements file from the command line
  - [ ] 6.1 Implement the Checks_CLI and the Bindings_Map
    - `spec-bindings.json` at the repository root: `{ "demo-shop": "demo/shop/bindings.json" }`
    - `src/cli/checks.ts`: `runChecksCli(argv, io)` and the pure `formatCompileSummary` as in design.md section 2, resolving a relative argument against `INIT_CWD`; usage and exit 2 (1.7); load failures naming the file and exit 2 (1.8); the no-mapping line with an empty binding file (1.4); exit 1 on parse or compile errors, else 0; `main()` wiring real I/O
    - Root `package.json` scripts: `"checks": "tsc && node dist/cli/checks.js"` and `"test:spec": "vitest --run test/ears test/checks test/dogfood.test.ts"`
    - Unit tests in `test/cli/checks.test.ts` with an in-memory `ChecksIo`: usage cases, load errors, no-mapping note, the mapped binding file chosen, only the three files read and nothing written; the demo-shop file gives the summary of design.md section 2
    - Commit: "Checks CLI: compile one requirements file"
    - _Requirements: 1.1, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 1.10_

  - [ ] 6.2 Write property test for the Compile_Summary
    - **Property 1: Compile summary reflects the compile result**
    - **Validates: Requirements 1.2, 1.5, 1.6**
    - File: `test/bugfix/summary.property.test.ts`; generated requirement sets and binding files with unbound phrases, parse errors and compile errors; at least 100 runs; tagged
    - Commit: "Checks CLI: compile summary property"

- [ ] 7. Recompile checks on save
  - [ ] 7.1 Write the Recompile_Hook
    - `.kiro/hooks/recompile-on-save.json` exactly as in design.md section 3: `v1`, one `PostFileSave` command hook, the single-quote-rejecting matcher, `npm run --silent checks -- '{{filePath}}' && npm run --silent test:spec`, `timeout` 120
    - `test/kiro-config.test.ts`: the hook is valid `v1` JSON with one `PostFileSave` command hook, a timeout and no agent action; the command run in `sh` with a fake `npm` on `PATH` that records its arguments, for a `{{filePath}}` holding spaces and `$` (one argument), for a failing CLI that stops before the tests, and for failing tests giving a non-zero exit; no hook in `.kiro/hooks` has an agent action
    - Commit: "Kiro hook: recompile checks when a requirements file is saved"
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 3.5_

  - [ ] 7.2 Write property test for the hook matcher
    - **Property 2: The recompile matcher matches exactly the requirements paths**
    - **Validates: Requirements 2.1**
    - File: `test/kiro-hook.property.test.ts`; paths from random segments, with and without single quotes, nested folders, `requirements.md.bak` and other names; at least 100 runs; tagged
    - Commit: "Kiro hook: matcher property"

  - [ ] 7.3 Check whether a hand save fires the hook (manual, STOP for the human)
    - STOP. The executing agent does not perform, simulate or skip this check, and does not mark this task done itself. It sends the human these steps and waits for the reply:
      1. Open this repository (`/Users/abdulqadir/Developer/spechunter`) in Kiro and note the Kiro version (Help, About).
      2. Open `.kiro/specs/demo-shop/requirements.md` in the editor, add one trailing space to any line, and save with Cmd-S.
      3. Look for the Recompile_Hook run: a hook notification or the hook output showing the Checks_CLI compile summary for `demo-shop`, followed by the `npm run test:spec` result.
      4. Remove the space and save again, so the file is unchanged.
      5. Reply with the Kiro version, whether the hook ran (yes or no), and any output or error shown.
    - Only after the human replies: record the date, the Kiro version and the result as the human reported it in a "Kiro automation" note in the root `README.md` (create it with a short pointer list if absent; phase 6 rewrites the rest)
    - Confirm `git check-ignore -v README.md` reports nothing
    - The human's reply decides completion; a "no" is recorded as a result, not hidden
    - Commit: "README: record whether hand saves fire the recompile hook"
    - _Requirements: 2.1_

- [ ] 8. Write the Docs_Refresh_Command
  - `.kiro/steering/docs-refresh.md` with `inclusion: manual` front matter and the body of design.md section 4: list the source tree, the `package.json` scripts of the root and each workspace, and every `process.env.X` read in `src/` and `demo/shop/src/`; compare with the Status of `product.md`, the Commands and environment variable tables of `tech.md` and the layout of `structure.md`; change only the Public_Docs; end with a list of each change made
  - `test/kiro-config.test.ts`: `inclusion: manual`; the Public_Docs and the comparison topics are named; no path ignored by `.gitignore` and none of `CLAUDE.md`, `.claude` or `docs/` is named
  - Commit: "Kiro steering: manual docs refresh command"
  - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5_

- [ ] 9. Build the Bugfix_Writer core
  - [ ] 9.1 Implement the Bugfix_Spec_Id
    - `src/bugfix/spec-id.ts`: `SPEC_ID_NAMESPACE = '1523e4e2-49ef-474d-ae76-ec5a4001adf7'`, `specIdName`, `specIdFor` as a version 5 UUID over `node:crypto` SHA-1 (version and variant bits as in design.md section 13); no I/O
    - Unit test in `test/bugfix/spec-id.test.ts`: `specIdFor(7, 'req-96')` is `9786b170-0a66-5390-b66c-bdbad164cfaf`
    - _Requirements: 10.3, 10.13_

  - [ ] 9.2 Write property test for the Bugfix_Spec_Id
    - **Property 14: The Bugfix_Spec_Id is a stable v5 UUID under the SpecHunter_Namespace**
    - **Validates: Requirements 10.3, 10.13**
    - File: `test/bugfix/spec-id.property.test.ts`; at least 100 runs; tagged
    - Commit with 9.1 once green: "Bugfix writer: deterministic spec id"

  - [ ] 9.3 Implement reason parsing
    - `src/bugfix/reason.ts`: `parseReason(reason, shape)` with anchored regular expressions for the three `reason` formats of `src/evaluator/reference.ts`, capturing digit groups and the `formatDuration` forms; any mismatch gives `unknown`
    - Unit test in `test/bugfix/reason.test.ts` pinning the regexes to real `evaluate()` output for each shape, and an edited reason giving `unknown`
    - _Requirements: 11.2, 11.7_

  - [ ] 9.4 Write property test for reason parsing
    - **Property 17: The reason parses back to the evaluator's numbers**
    - **Validates: Requirements 11.2, 11.7**
    - File: `test/bugfix/reason.property.test.ts`; generated checks and violating span sets through `evaluate()`; at least 100 runs; tagged
    - Commit with 9.3 once green: "Bugfix writer: reason parsing"

  - [ ] 9.5 Implement the search terms
    - `src/bugfix/terms.ts`: `routeBinding` (an `http.route` filter value, else the path of a `<METHOD> /path` span name), `routeSegment` (last non-empty segment not starting with `:`, `{`, `[` or `*`), `searchTerms` (span names, then routes, then segments, deduplicated)
    - Unit tests in `test/bugfix/terms.test.ts`: `GET /products/:id` gives `["GET /products/:id", "/products/:id", "products"]`; `/` and `/:id` give no segment; a sequence check lists trigger then response
    - _Requirements: 12.1, 12.7_

  - [ ] 9.6 Write property test for the search terms
    - **Property 21: Search terms are the bound names, routes and segments**
    - **Validates: Requirements 12.1, 12.7**
    - File: `test/bugfix/terms.property.test.ts`; at least 100 runs; tagged
    - Commit with 9.5 once green: "Bugfix writer: suspected-area search terms"

  - [ ] 9.7 Implement the Violation_Report
    - `src/bugfix/report.ts`: `ViolationReport`, `AreaResult`, `AreaFile` and `buildViolationReport(detail, specChecks, area)`, re-applying the allow-list (from `detail.check.bindings`) and the Value_Cap to everything it copies; `otherChecks` sorted by criterion number by number
    - Unit tests in `test/bugfix/report.test.ts`: an attribute outside the allow-list in `detail` is dropped; an over-long value is capped; the violated check is not among `otherChecks`
    - Commit: "Bugfix writer: violation report"
    - _Requirements: 9.1, 9.2, 9.5, 11.4_

  - [ ] 9.8 Implement the template and the renderer
    - `src/bugfix/template.ts`: every fixed string of design.md section 13 (headings, `Bug condition:` prefix, both block labels, the three Criterion_Line forms, `.config.kiro` values, the fixed sentences); the 20-span listing limit
    - `src/bugfix/folder.ts`: `bugfixFolderName(specName, criterion, violationId)`
    - `src/bugfix/writer.ts`: `renderBugfixSpec(report)` producing `bugfix.md` and `.config.kiro`: Introduction with the verbatim requirement on a `> ` line and the `Bug condition:` paragraph; Criterion_Lines from `parseRequirementStatement` clauses and the threshold; Unchanged lines per other check or the single fallback line; the Evidence section with Evidence_Labels, `measured`, `reason`, `traces`, `spans` (with `thresholdMs`, `windowMs` and `correlation` by shape) and `missingSpanKeys` in one Evidence_Block; the Suspected Area block; times from `toISOString()`; `\n` endings and one final newline
    - `src/index.ts`: export `renderBugfixSpec`, `buildViolationReport`, `evidenceJson` and their types
    - Unit tests in `test/bugfix/writer.test.ts`: golden `bugfix.md` and `.config.kiro` for one latency, one error-rate and one sequence report; open and closed state lines; the area-unknown messages with and without a Repo_Dir; folder name examples including an empty Spec_Name and a missing criterion; an import-graph check that the renderer's modules import no `node:*` module except `node:crypto` from `src/bugfix/spec-id.ts`, and no `design.md` or `tasks.md` is produced
    - Commit: "Bugfix writer: template and renderer"
    - _Requirements: 9.3, 9.6, 10.1, 10.2, 10.3, 10.4, 10.6, 10.8, 10.9, 10.10, 10.11, 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 11.8, 11.9, 11.10, 12.1, 12.2, 12.3, 12.4, 12.7_

  - [ ] 9.9 Write property test for the Kiro_Bugfix_Format
    - **Property 13: The written spec is in the Kiro_Bugfix_Format with the Extra_Sections**
    - **Validates: Requirements 10.1, 10.2, 10.3, 10.4, 10.8, 10.9**
    - File: `test/bugfix/format.property.test.ts`; at least 100 runs; tagged
    - Commit: "Bugfix writer: format property"

  - [ ] 9.10 Write property test for determinism
    - **Property 15: Rendering is deterministic**
    - **Validates: Requirements 10.7**
    - File: `test/bugfix/determinism.property.test.ts`; at least 100 runs; tagged
    - Commit: "Bugfix writer: determinism property"

  - [ ] 9.11 Write property test for the verbatim requirement
    - **Property 16: The requirement text is written verbatim**
    - **Validates: Requirements 11.1, 11.11**
    - File: `test/bugfix/verbatim.property.test.ts`; at least 100 runs; tagged
    - Commit: "Bugfix writer: verbatim requirement property"

  - [ ] 9.12 Write property test for the restated clauses
    - **Property 18: Expected and Unchanged lines restate the parsed clauses**
    - **Validates: Requirements 11.3, 11.4**
    - File: `test/bugfix/clauses.property.test.ts`; at least 100 runs; tagged
    - Commit: "Bugfix writer: restated clauses property"

  - [ ] 9.13 Write property test for the Evidence_Block
    - **Property 19: The evidence block carries each listed span's fields and shape extras**
    - **Validates: Requirements 10.11, 11.2, 11.5, 11.6, 11.8, 11.9**
    - File: `test/bugfix/evidence-block.property.test.ts`; reports with fewer and more than 20 evidence spans for each shape; at least 100 runs; tagged
    - Commit: "Bugfix writer: evidence block property"

  - [ ] 9.14 Write property test for containment
    - **Property 12: Telemetry does not change the structure or prose of a Bugfix_Spec**
    - **Validates: Requirements 9.3, 9.6, 9.7, 10.10, 10.12**
    - File: `test/evidence/containment.property.test.ts`; Adversarial Telemetry with `INJ-<n>` markers against the same report with plain values; at least 100 runs; tagged
    - Commit: "Evidence guard: containment property"

  - [ ] 9.15 Write property test for the allow-list
    - **Property 10: Only allow-listed attributes leave SpecHunter, capped**
    - **Validates: Requirements 8.2, 9.1, 9.2, 9.5, 9.8**
    - File: `test/api/allowlist.property.test.ts`; violation detail, trace page, Violation_Report and rendered Bugfix_Spec over the same adversarial spans; at least 100 runs; tagged
    - Commit: "Evidence guard: allow-list property"

  - [ ] 9.16 Write property test for evidence identifiers
    - **Property 20: Every evidence identifier written belongs to the Violation**
    - **Validates: Requirements 11.12**
    - File: `test/bugfix/evidence-ids.property.test.ts`; seeded stores through the API views, `buildViolationReport` and `renderBugfixSpec`; at least 100 runs; tagged
    - Commit: "Bugfix writer: evidence identifier property"

- [ ] 10. Search the suspected area and write the files
  - [ ] 10.1 Implement the Area_Search
    - `src/bugfix/area-search.ts`: `walkRepo` (sorted `readdir` with file types, depth first; skip `node_modules`, `dist`, `.git`, `var`; skip every symbolic link; skip files over 1 MiB by `lstat`; skip a file with a NUL byte in its first 8 KiB or invalid UTF-8; skip unreadable entries), the pure `searchText`, and `searchArea` stopping after the 20th matching file
    - Unit tests in `test/bugfix/area-search.test.ts` on a temp directory: skipped folders, size and binary cut, a symlink, the 20-file stop, no Repo_Dir giving `no-repo-dir`; the same tree created in two entry orders gives the same list
    - _Requirements: 12.2, 12.5, 12.6, 12.8_

  - [ ] 10.2 Write property test for literal search
    - **Property 22: File search is literal, case-sensitive, line-by-line**
    - **Validates: Requirements 12.2, 12.8**
    - File: `test/bugfix/search.property.test.ts`; terms with regex metacharacters and mixed case; at least 100 runs; tagged
    - Commit with 10.1 once green: "Bugfix writer: suspected-area search"

  - [ ] 10.3 Implement file writing and generation
    - `src/bugfix/write-files.ts`: `writeBugfixFiles` refusing a Bugfix_Dir whose `realpath` equals SpecHunter's own root (found by walking up to the `package.json` named `spechunter`); `exists` without overwrite; temp file `.<name>.<pid>.<n>.tmp` then rename for each of the two files; only those two names replaced
    - `src/bugfix/generate.ts`: `ReportSource` and `generateBugfixSpec` (violation detail, checks of the spec, `searchTerms`, `searchArea`, `buildViolationReport`, `renderBugfixSpec`, `writeBugfixFiles`)
    - Unit tests in `test/bugfix/write-files.test.ts` on temp dirs: refusal of SpecHunter's own root with nothing written; an existing folder unchanged without overwrite; overwrite replacing only the two files and keeping a third; layout `<dir>/.kiro/specs/<folder>`; no `.tmp` file left behind
    - Commit: "Bugfix writer: file writing and generation"
    - _Requirements: 10.1, 13.7, 13.8, 13.9, 13.11_

  - [ ] 10.4 Implement Auto_Bugfix
    - `src/evaluator/runner.ts`: `onViolationOpened(violationId)` called after the transaction that opened the Violation
    - `src/hunt-server.ts`: `bugfixOnOpen` (exactly `1`), `bugfixDir` (`SPECHUNTER_BUGFIX_DIR`, default `var/bugfix-specs`) and `repoDir` (`SPECHUNTER_REPO_DIR`); a one-at-a-time job queue started with `setImmediate`, a `ReportSource` over the API views, `overwrite: false`; failures logged as `auto bugfix for violation <id>: <message>`
    - Unit tests in `test/evaluator/auto-bugfix.test.ts` with a fixed clock and a temp Bugfix_Dir: writes a spec when a Violation opens and the switch is `1`; writes nothing when unset or another value; a failing write is logged and evaluation goes on
    - Commit: "Hunt server: optional bugfix spec when a violation opens"
    - _Requirements: 13.4, 13.5, 13.6, 13.7, 13.9, 13.11_

- [ ] 11. Build the HuntApiClient
  - `src/api/schemas.ts`: zod schemas matching the types in `src/api/types.ts`, with a type-level test that each inferred type equals its interface
  - `src/api/client.ts`: `createHuntApiClient({ baseUrl, token, fetch, timeoutMs })` sending `Authorization: Bearer <token>` and `AbortSignal.timeout(10_000)`; refusing bodies over 2 MiB; validating with the schemas; `status`, `unreachable` and `timeout` failures whose messages name the base URL and never the token
  - This task needs `zod`; if task 14.1 has not run yet, install `zod@^4.2.0` here as a runtime dependency (it changes `package.json` and `package-lock.json`) and leave only the MCP packages to 14.1
  - Unit tests in `test/api/client.test.ts`: a fake `fetch` recording the bearer header; a never-resolving `fetch` aborted after the timeout; an oversized and a malformed body; a refused connection; no message holds the token
  - Commit: "Hunt API client over fetch"
  - _Requirements: 13.3, 14.2, 14.5, 14.7, 14.9_

- [ ] 12. Run the Bugfix_Writer from the command line
  - [ ] 12.1 Implement the Bugfix_CLI
    - `src/cli/bugfix.ts`: `npm run bugfix -- <violation-id> [--overwrite]`; usage and exit 2 without a positive integer id; a `HuntApiClient` from `SPECHUNTER_URL` and `SPECHUNTER_API_TOKEN`; prints each path; `exists` prints the existing paths with the `--overwrite` note; any `ApiFailure` prints the status or error without the token and exits 1
    - Root `package.json` script: `"bugfix": "tsc && node dist/cli/bugfix.js"`
    - Unit tests in `test/cli/bugfix.test.ts` against an in-process API on port 0 over a seeded store, writing to a temp dir: paths printed (13.1); bad ids (13.2); an error status and an unreachable URL without the token, exit 1 (13.3); `--overwrite` (13.8)
    - Commit: "Bugfix CLI"
    - _Requirements: 13.1, 13.2, 13.3, 13.7, 13.8, 13.9, 13.11_

  - [ ] 12.2 Compare the rendered spec with the Kiro_Bugfix_Sample (last Bugfix_Writer task)
    - `test/bugfix/kiro-sample.test.ts`: read `test/fixtures/kiro-bugfix-sample/bugfix.md` and `.config.kiro`; a rendered Bugfix_Spec's heading lines equal the sample's in order followed by `## Evidence` and `## Suspected Area`; both Introductions end with a paragraph starting `Bug condition:`; every criterion line of both matches the same `1.N`, `2.N` and `3.N` line-form regexes for its section as blank-line-separated paragraphs; both `.config.kiro` files have `specId`, `workflowType` and `specType`, with the sample's `workflowType` and `specType` values; the rendered `specId` is a valid version 5 UUID
    - If the comparison shows a format difference, change only `src/bugfix/template.ts` and say so in the task report
    - Commit: "Bugfix writer: compare with the Kiro bugfix sample"
    - _Requirements: 10.5_

- [ ] 13. Checkpoint - Bugfix_Writer complete
  - Run `npm test`; all tests pass
  - Ask the human whether to push to the private `origin` as a backup (it uploads the Checks_CLI, the hook, the docs-refresh steering file, the Bugfix_Writer, the client and the Bugfix_CLI; no cost). Push only on a yes
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 14. Build the MCP_Server
  - [ ] 14.1 Add the MCP SDK packages
    - `npm install --save-exact @modelcontextprotocol/server@2.4.0`, `npm install zod@^4.2.0` (skip if task 11 added it) and `npm install --save-dev --save-exact @modelcontextprotocol/client@2.4.0`; this changes `package.json` and `package-lock.json`
    - Confirm the imports used in design.md "Research Findings" resolve under the strict `tsc` config (`McpServer`, `InMemoryTransport`, `StdioServerTransport`, `Client`, `StdioClientTransport`, `getDefaultEnvironment`, `zod/v4`)
    - Run `npm test`; all tests pass
    - Commit: "Add the MCP TypeScript SDK packages"

  - [ ] 14.2 Implement the MCP tools
    - `src/mcp/tools.ts`: `createSpecHunterMcpServer(deps)` registering `list_checks`, `list_violations`, `get_violation`, `get_trace` and `write_bugfix_spec` with the zod v4 schemas, descriptions and annotations of design.md section 17; each handler runs `schema.safeParse(args)` before any request; read results as the fixed untrusted-data line followed by `evidenceJson` with telemetry fields moved under `untrustedTelemetry`; `write_bugfix_spec` through `generateBugfixSpec` returning absolute paths, Bugfix_Folder, Spec_Name, Criterion_Number and `written`, `overwritten` or `exists`; `refused` and `ApiFailure` as error results naming the Hunt_URL; a missing client gives the `SPECHUNTER_API_TOKEN is not set` error, with the approval hint for an unexpanded `${...}`
    - First test: how SDK 2.4.0 reports a schema failure; if it is a JSON-RPC protocol error rather than an `isError` result, relax the registered schemas as design.md section 17 describes so the handler check answers
    - Unit tests in `test/mcp/tools.test.ts`, part of `npm test` as requirement 17.6 requires: a real `Client` over `InMemoryTransport.createLinkedPair()` against the real server, with a `HuntApiClient` whose `fetch` calls `handleApiRequest` over a seeded `:memory:` store: five tools listed with schemas, descriptions and read-only annotations (15.1, 15.9); each read tool's request (15.2–15.5); `write_bugfix_spec` writing under a temp dir (15.6) and overwriting (15.7); the token-unset error (14.6); API errors and timeouts naming the Hunt_URL (14.7, 14.9)
    - Commit: "MCP server: tools"
    - _Requirements: 9.4, 13.7, 13.8, 13.9, 14.2, 14.6, 14.7, 14.9, 15.1, 15.2, 15.3, 15.4, 15.5, 15.6, 15.7, 15.8, 15.9_

  - [ ] 14.3 Implement the stdio entry point
    - `src/mcp/main.ts`: read `SPECHUNTER_URL` (default `http://127.0.0.1:4318`, empty as unset; exit 1 naming `SPECHUNTER_URL` for a non-http(s) URL, userinfo or an unexpanded `${...}`), `SPECHUNTER_API_TOKEN`, `SPECHUNTER_BUGFIX_DIR` and `SPECHUNTER_REPO_DIR`; connect `new StdioServerTransport()`; logs to `process.stderr` only
    - Root `package.json` script: `"mcp": "node dist/mcp/main.js"`
    - Tests in `test/mcp/main.e2e.test.ts`, not part of `npm test`: they spawn the built `dist/mcp/main.js` and rely on the command that runs them to build first (no `tsc` inside the test): `initialize` answered with only JSON-RPC on stdout and logs on stderr (14.4); a bad `SPECHUNTER_URL` exits non-zero naming it (14.8); the token never appears on either stream (14.5)
    - Root `vitest.config.ts` (the config `npm test` uses through `vitest --run`): add `'**/*.e2e.test.ts'` to `exclude`, next to `demo/shop/e2e/**`
    - New root `vitest.e2e.config.ts`: `environment: 'node'`, `include: ['test/**/*.e2e.test.ts']`, a test and hook timeout of 2 minutes, `fileParallelism: false`
    - Run `npm test`; all tests pass and `test/mcp/main.e2e.test.ts` is not among the files run
    - Run `npm run build && npx vitest run --config vitest.e2e.config.ts test/mcp/main.e2e.test.ts`; it passes (task 17.1 wires the same run into `npm run test:e2e:bugfix`)
    - Import-graph test in `test/mcp/imports.test.ts` (part of `npm test`): nothing under `src/mcp/` reaches `src/store/` (14.3)
    - Commit: "MCP server: stdio entry point"
    - _Requirements: 14.1, 14.3, 14.4, 14.5, 14.6, 14.8_

  - [ ] 14.4 Write property test for the tool model
    - **Property 23: Read tool results mirror the API inside untrustedTelemetry**
    - **Validates: Requirements 15.2, 15.3, 15.4, 15.5, 15.10, 9.4**
    - File: `test/mcp/tools.property.test.ts`; seeded stores with Adversarial Telemetry over `InMemoryTransport`; at least 100 runs; tagged
    - Commit: "MCP server: tool model property"

  - [ ] 14.5 Write property test for invalid tool inputs
    - **Property 24: Invalid tool inputs are rejected before any request**
    - **Validates: Requirements 15.8**
    - File: `test/mcp/inputs.property.test.ts`; a recording client; at least 100 runs; tagged
    - Commit: "MCP server: invalid input property"

- [ ] 15. Checkpoint - MCP_Server complete
  - Run `npm test`; all tests pass
  - Ask the human whether to push to the private `origin` as a backup (it uploads the SDK dependencies and the MCP_Server; no cost). Push only on a yes
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 16. Register the MCP_Server in Kiro
  - [ ] 16.1 Write the MCP_Config
    - `.kiro/settings/mcp.json` exactly as in design.md section 18: one `spechunter` server started with `node dist/mcp/main.js`, `${SPECHUNTER_URL}` and `${SPECHUNTER_API_TOKEN}` in `env`, the four read tools in `autoApprove`
    - `test/kiro-config.test.ts`: the one server, `${...}` references, no token value, `write_bugfix_spec` not auto-approved; `spec-bindings.json` maps `demo-shop` to `demo/shop/bindings.json` (1.10); `.gitignore` ignores `var/` and keeps `!test/fixtures/kiro-bugfix-sample/*.md` (13.10)
    - Commit: "Kiro MCP config for SpecHunter"
    - _Requirements: 1.10, 13.10, 16.1, 16.2, 16.3_

  - [ ] 16.2 Write the README MCP section
    - Root `README.md`: run `npm run build` first; approve `SPECHUNTER_URL` and `SPECHUNTER_API_TOKEN` in "Mcp Approved Env Vars" and why; a local setup (`http://127.0.0.1:4318`, the token the hunt was started with) and a hosted one (`https://<host>`, the hosted token), without a real token; where `write_bugfix_spec` writes (`SPECHUNTER_BUGFIX_DIR`, default `var/bugfix-specs`, opened as a second Kiro workspace); a placeholder line for the Manual_Kiro_Check result filled in by task 18
    - Commit: "README: MCP server setup"
    - _Requirements: 16.4, 16.5_

- [ ] 17. Prove the demo flow end to end
  - [ ] 17.1 Extract the end-to-end harness
    - Move `startChild`, `waitForLine`, `stopChild`, `pollUntil` and the read-only `HuntDb` from `demo/shop/e2e/faults.e2e.test.ts` into `demo/shop/e2e/harness.ts`, unchanged in behaviour
    - Root `package.json` scripts: `test:e2e:demo` gains the `faults` filter; new `"test:e2e:bugfix": "npm run build && npm run build -w demo/shop && vitest --run --config vitest.e2e.config.ts test/mcp/main.e2e.test.ts && vitest --run --config demo/shop/e2e/vitest.e2e.config.ts bugfix"`, which runs the built MCP stdio test of task 14.3 and then the bugfix file
    - Run `npm run test:e2e:demo`; it still passes
    - Commit: "Demo e2e: shared harness"
    - _Requirements: 17.5_

  - [ ] 17.2 Implement and run the Bugfix_E2E_Test
    - `demo/shop/e2e/bugfix.e2e.test.ts`: the five steps of design.md section 20: temp dir; hunt with a random `SPECHUNTER_API_TOKEN`, shop and traffic on port 0 via `buildChildSpecs`; warm up until the three checks pass; turn on `payment-failure` and poll until the 6.2 check has an Open_Violation; start the MCP_Server through `StdioClientTransport` and call `write_bugfix_spec`; assert `bugfix.md` names `6.2` and `.kiro/specs/demo-shop/requirements.md`, holds criterion 6.2's `sourceText` verbatim, holds a trace id from the Violation's `violation_traces` with spans in the hunt database, and has the heading sequence of design.md section 13; in `finally` and `afterAll` turn the fault off, close the client, stop the children and delete the temp dir
    - Run `npm run test:e2e:bugfix`; both `test/mcp/main.e2e.test.ts` and `bugfix.e2e.test.ts` pass. Neither is part of `npm test`
    - Commit: "Demo e2e: bugfix spec through MCP"
    - _Requirements: 17.1, 17.2, 17.3, 17.4, 17.5_

- [ ] 18. Manual_Kiro_Check (manual, STOP for the human)
  - STOP. The executing agent does not perform, simulate or skip this check, and does not mark this task done itself. It sends the human these steps and waits for the reply:
    1. In a terminal at the repository root, set `SHOP_ADMIN_TOKEN` and `SPECHUNTER_API_TOKEN` to values of your choice and run `npm run demo`. Leave it running.
    2. In a second terminal, turn on the fault: `curl -X PUT -H "Authorization: Bearer $SHOP_ADMIN_TOKEN" -H 'Content-Type: application/json' -d '{"enabled": true}' http://127.0.0.1:3000/admin/faults/payment-failure`.
    3. Wait until the 6.2 Violation opens, then find its id: `curl -H "Authorization: Bearer $SPECHUNTER_API_TOKEN" 'http://127.0.0.1:4318/api/v1/violations?status=open'`.
    4. Run `npm run bugfix -- <id>` with `SPECHUNTER_API_TOKEN` set; it prints the paths it wrote under `var/bugfix-specs/.kiro/specs/`.
    5. Open `var/bugfix-specs` as a separate Kiro workspace and note the Kiro version. In the Specs panel, check: (a) the spec is listed as a bugfix spec; (b) `bugfix.md` opens and shows `## Evidence` and `## Suspected Area`; (c) Kiro keeps the `specId` from `.config.kiro` and does not replace or reject it; (d) the Bug Fix workflow offers to continue to `design.md`.
    6. Turn the fault off (`-d '{"enabled": false}'` in step 2's command) and stop the demo with Ctrl-C.
    7. Reply with the Kiro version and yes or no for each of (a) to (d), with any message Kiro showed.
  - Only after the human replies: record the date, the Kiro version and the result as the human reported it in the README MCP section; if Kiro does not accept it, state that and name the part it did not accept (the Extra_Sections, the Bugfix_Spec_Id or another part)
  - The human's reply decides completion
  - If Kiro rejects it: STOP and report to the human. The `evidence.md` fallback or the random-UUID fallback of design.md section 20 is applied only on their explicit yes, and needs a spec change first
  - Commit: "README: record the manual Kiro check"
  - _Requirements: 17.7, 17.8_

- [ ] 19. Update steering and docs
  - `.kiro/steering/tech.md` `## Commands`: `npm run checks -- <path>`, `npm run test:spec`, `npm run bugfix -- <id> [--overwrite]`, `npm run mcp`, `npm run test:e2e:bugfix` (builds, then runs `test/mcp/main.e2e.test.ts` with `vitest.e2e.config.ts` and the demo bugfix end-to-end test), the note that `npm test` excludes every `*.e2e.test.ts` file, the `faults` filter on `npm run test:e2e:demo`, the demo launcher forwarding `SPECHUNTER_API_TOKEN`; add `SPECHUNTER_API_TOKEN`, `SPECHUNTER_BUGFIX_ON_OPEN`, `SPECHUNTER_BUGFIX_DIR` and `SPECHUNTER_REPO_DIR` to the hunt table, and a table for the MCP_Server (`SPECHUNTER_URL`, `SPECHUNTER_API_TOKEN`, `SPECHUNTER_BUGFIX_DIR`, `SPECHUNTER_REPO_DIR`) and the Bugfix_CLI; the Hunt_API routes on the OTLP port; the MCP SDK packages and `zod` in the stack
  - `.kiro/steering/structure.md`: `.kiro/hooks/` no longer planned; add `.kiro/settings/` (`mcp.json`), `spec-bindings.json`, `src/spec-name.ts`, `src/api/`, `src/evidence/`, `src/cli/`, `src/store/reader.ts`; mark `src/bugfix/` and `src/mcp/` as built; add `test/fixtures/kiro-bugfix-sample/` and `demo/shop/e2e/harness.ts` and `bugfix.e2e.test.ts`; keep the dashboard planned
  - `.kiro/steering/product.md` `## Status`: the Hunt_API, the Bugfix_Writer (CLI, MCP tool and Auto_Bugfix), the MCP_Server, the Recompile_Hook and the Docs_Refresh_Command have landed, with the Manual_Kiro_Check result; the GitHub connection and the dashboard are not built yet
  - Run `npm test`; all tests pass
  - Commit: "Update steering for bugfix and MCP"

- [ ] 20. Final checkpoint - Bugfix and MCP complete
  - Run `npm test`; all tests pass
  - Run `npm run test:e2e:demo` and `npm run test:e2e:bugfix` (the latter includes the built MCP stdio test `test/mcp/main.e2e.test.ts`); both pass
  - Update the `## Snapshot` section of `docs/PROGRESS.md` (phase, percentage done, phases left, open questions)
  - Ask the human whether to push to the private `origin` as a backup (it uploads every bugfix-and-mcp commit, including the MCP config, README and steering; no cost). Do not push without a yes
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- No task is optional, matching the earlier plans; Properties 1-24 each have their own sub-task
- Each property test uses fast-check with at least 100 runs and a `// Feature: bugfix-and-mcp, Property N: ...` tag
- The HuntApiClient (task 11) comes before the Bugfix_CLI (task 12.1) because the CLI reads through it; the fixture comparison (12.2) is still the last Bugfix_Writer task
- Tasks 7.3 and 18 are STOP points: the agent sends the human the numbered steps, waits, and records only what the human reports; it never simulates, skips or marks them done itself
- `npm test` excludes every `*.e2e.test.ts` file through the root `vitest.config.ts`; the built MCP stdio test runs under `npm run test:e2e:bugfix` with the root `vitest.e2e.config.ts`, while the in-memory MCP tool tests stay in `npm test` (17.6)
- The telemetry-hunt 2.6 amendment, its receiver test and the dispatcher land together in task 4.2, so the tests stay green in one commit
- The pure modules (`query`, `cursor`, `paging`, `views`, `evidence/*`, `report`, `reason`, `writer`, `template`, `folder`, `terms`) import no `node:*`; `spec-id.ts` imports only `node:crypto`
- Never commit `.env` files or tokens, and never print `SPECHUNTER_API_TOKEN`, `SPECHUNTER_INGEST_TOKEN` or `SHOP_ADMIN_TOKEN`
- `tasks.meta.json` is written by the PBT status tool as property tasks are run; it is not created by hand

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "1.3"] },
    { "id": 2, "tasks": ["2.1"] },
    { "id": 3, "tasks": ["2.2"] },
    { "id": 4, "tasks": ["2.3", "3.1"] },
    { "id": 5, "tasks": ["3.2"] },
    { "id": 6, "tasks": ["3.3", "3.4"] },
    { "id": 7, "tasks": ["3.5"] },
    { "id": 8, "tasks": ["3.6", "3.7", "3.8", "3.9", "3.10"] },
    { "id": 9, "tasks": ["4.1"] },
    { "id": 10, "tasks": ["4.2"] },
    { "id": 11, "tasks": ["4.3", "4.4", "4.5"] },
    { "id": 12, "tasks": ["5"] },
    { "id": 13, "tasks": ["6.1"] },
    { "id": 14, "tasks": ["6.2", "7.1"] },
    { "id": 15, "tasks": ["7.2", "7.3"] },
    { "id": 16, "tasks": ["8"] },
    { "id": 17, "tasks": ["9.1", "9.3", "9.5"] },
    { "id": 18, "tasks": ["9.2", "9.4", "9.6", "9.7"] },
    { "id": 19, "tasks": ["9.8"] },
    { "id": 20, "tasks": ["9.9", "9.10", "9.11", "9.12", "9.13", "9.14", "9.15", "9.16"] },
    { "id": 21, "tasks": ["10.1"] },
    { "id": 22, "tasks": ["10.2", "10.3"] },
    { "id": 23, "tasks": ["10.4"] },
    { "id": 24, "tasks": ["11"] },
    { "id": 25, "tasks": ["12.1"] },
    { "id": 26, "tasks": ["12.2"] },
    { "id": 27, "tasks": ["13"] },
    { "id": 28, "tasks": ["14.1"] },
    { "id": 29, "tasks": ["14.2"] },
    { "id": 30, "tasks": ["14.3"] },
    { "id": 31, "tasks": ["14.4", "14.5"] },
    { "id": 32, "tasks": ["15"] },
    { "id": 33, "tasks": ["16.1"] },
    { "id": 34, "tasks": ["16.2"] },
    { "id": 35, "tasks": ["17.1"] },
    { "id": 36, "tasks": ["17.2"] },
    { "id": 37, "tasks": ["18"] },
    { "id": 38, "tasks": ["19"] },
    { "id": 39, "tasks": ["20"] }
  ]
}
```
