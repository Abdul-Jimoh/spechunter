# Implementation Plan: Interface

## Overview

The plan lands a working product first and polishes last. The server side comes first: the store's schema version 3 with `site_events`, the Site config, static serving and the shared-listener amendment, then the Site_Views with the Lab_Snapshot, the Measurement_Series and the Rendered_Spec, then the rate limiter and the Fault_Proxy, then the wiring into the Hunt_Server and the demo launcher. A checkpoint follows. The pages come next, in order: The Lab (which starts with the Site_Build scaffolding: Vite, self-hosted fonts, Colour_Tokens, the shared header and the single `setText` path), Autopsy, For judges (with the Site_Facts build step), Home and Docs (with the docs/guide pages, the Docs_Manifest, the `.gitignore` exceptions and the `docs-refresh.md` update). A second checkpoint follows once every page works. Motion and the accessibility and visual polish pass come after it, then the Playwright Site_Smoke_Test, the steering updates and a final checkpoint.

Every task or sub-task that produces tested work ends with one focused local commit once its tests pass, staging its files by name, with a message saying what it does and no AI attribution. Nothing is pushed without the human's yes. No `.env` file or token is committed, and no value of `SPECHUNTER_API_TOKEN`, `SPECHUNTER_SHOP_ADMIN_TOKEN` or `SHOP_ADMIN_TOKEN` is printed or logged.

The four security property tests (Properties 1 to 4) and the unit tests of the Site_Views and the Fault_Proxy are required. Properties 5 to 8 are optional (`*`) for the deadline.

## Tasks

- [x] 1. Prepare the store and the shared listener for the Site
  - [x] 1.1 Add schema version 3 with `site_events` and the event reads
    - `src/store/schema.ts`: `SCHEMA_VERSION = 3` and the `site_events` DDL of design.md component 6
    - `src/store/store.ts`: migration from version 2 in one transaction that adds the table and keeps every row; `recordSiteEvent(kind, at, data)` that trims to the 1000 newest rows
    - `src/store/reader.ts`: prepared `SELECT`s `recentSiteEvents(limit)`, `recentViolationEvents(limit)` (opened and closed from `violations`), `lastSpanTime()` if the process memo is not enough at start-up, and `timeToOpenSamples(faultName, check, limit)` pairing each `fault-on` with the first Violation of the check opened before the next `fault-off` or `fault-auto-off`; the existing write-keyword scan still passes
    - Unit tests in `test/store/migration.test.ts` and `test/store/reader.test.ts`: a version-2 file gains the table and keeps every row; the 1001st event drops the oldest; merged events newest first; Time_To_Open pairs, including a fault turned off before any Violation opened
    - Run `npm test`; all existing store, runner and API tests still pass
    - Commit: "Store: schema version 3 with site events"
    - _Requirements: 6.1, 6.5, 6.7, 6.8, 14.5, 15.3_

  - [x] 1.2 Read the Site config, serve static files and amend the path routing (one unit, one commit)
    - `src/site/config.ts`: `SPECHUNTER_SITE`, `SPECHUNTER_PUBLIC_DEMO`, `SPECHUNTER_SHOP_URL` (default `http://127.0.0.1:3000`), `SPECHUNTER_SHOP_ADMIN_TOKEN`, `SPECHUNTER_TRUST_PROXY`, `SPECHUNTER_SITE_GITHUB_URL`, `SPECHUNTER_SITE_VIDEO_URL`; start-up errors naming the variable for a missing admin token under Public_Demo, a non-http(s) Shop_URL and a non-https Site_Links URL; the config log line says `set` or `not set` for tokens, never the value
    - `src/site/headers.ts`: `applySiteHeaders` with the CSP, `nosniff`, `no-referrer` and `frame-ancestors 'none'` of design.md component 1
    - `src/site/static.ts`: `serveStatic` for GET and HEAD only (405 otherwise), `realpath` containment inside `dist/site-assets/` (404 for `..`, encoded `..`, backslash and symlinks out), Site_Page paths mapped to their HTML entries, 503 for pages when the folder is missing
    - `src/api/http.ts`: `createHuntListener` gains the optional `site` part; with it, Site_Page, Site_Assets and `/site-api/v1/*` paths are routed to it; without it, every such path is the existing 404; the Hunt_API branch is unchanged
    - `.kiro/specs/telemetry-hunt/requirements.md`: amend criterion 2.6 again with a note naming interface criteria 1.1 and 1.4
    - Unit tests in `test/site/static.test.ts` and `test/site/config.test.ts`, plus the existing `test/otlp/receiver.test.ts` and `test/api/handler.test.ts` routing cases: flag off gives 404 on every Site path; flag on with no assets logs `npm run build:site` and gives 503 while `/v1/traces` and `/api/v1/checks` still work; traversal cases; headers on every Site response; Hunt_API still needs its token; config errors name the variable
    - Run `npm test`, including the dogfood round trip of the edited requirements file
    - Commit: "Site: config, static serving and shared-listener routing"
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.9, 2.5, 11.2, 11.3, 19.4, 20.2_

- [x] 2. Build the Site_Views
  - [x] 2.1 Implement the Measurement_Series
    - `src/site/series.ts`: 60 Chart_Buckets of 10000 ms over the Chart_Window, computed from `spansByEndTime` filtered with `matchesBinding` and the evaluator's duration, error condition and window functions of `src/evaluator/reference.ts`; latency, error-rate and sequence rules of design.md component 3; `null` for an empty bucket
    - Unit tests in `test/site/series.test.ts`: one fixed span set per shape, empty buckets, an error-rate window under the minimum request count, a sequence window not yet passed
    - Commit: "Site views: measurement series"
    - _Requirements: 5.1, 5.2, 5.3_

  - [ ]* 2.2 Write property test for the Measurement_Series
    - **Property 6: Each measurement value equals a direct reference**
    - **Validates: Requirements 5.5**
    - File: `test/site/series.property.test.ts`; generated span sets and checks from `test/evaluator/arbitraries.ts`; at least 100 runs; tagged `// Feature: interface, Property 6: ...`
    - Commit: "Site views: measurement series property"

  - [x] 2.3 Implement the Site_Views router and the Lab_Snapshot
    - `src/site/lab.ts`: `buildLabSnapshot(deps, now)` (specs, Lab_Counts from the Load_Summary and the store, one entry per Held_Check with Check_Title from `thresholdView`, status, Open_Violation id, Measurement_Headline from `parseReason`, series; the 20 newest merged events; the Span_Indicator; the Public_Demo flag) and `cachedLabSnapshot` with the 500 ms Snapshot_TTL and an injectable clock
    - `src/site/views.ts`: `handleSiteRequest(req, deps)` for `lab`, `requirements`, `violations` (`status`, `limit` 1 to 50 default 20, `cursor`, ordered as the Hunt_API), `violations/<id>`, `violations/<id>/traces/<traceId>` (404 unless the trace is evidence of that Violation) and `config`; reuses `src/api/query.ts`, `cursor.ts`, `paging.ts` and `views.ts`; bodies through `evidenceJson` with `application/json` and `Cache-Control: no-store`, capped at 1048576 bytes; no `Authorization` read; 404 path, 400 naming the parameter, 404 missing Violation, 503 with a "data unavailable" body on a reader throw
    - Unit tests in `test/site/views.test.ts` over a seeded store from `test/api/arbitraries.ts`: success, not found, invalid input and store failure for each endpoint; one snapshot served to two clients within the TTL and a new one after it; the trace route refusing a non-evidence trace; only Allowed_Attributes and capped values; the store's row counts unchanged by every request
    - Commit: "Site views: router and lab snapshot"
    - _Requirements: 2.1, 2.2, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 3.10, 3.11, 3.12, 4.14, 20.1, 25.1_

  - [x] 2.4 Implement the Rendered_Spec, the Spec_Archive and the Render_Limit
    - `src/site/ratelimit.ts`: sliding-window limiter keyed by Client_Address plus a global counter, at most 10000 tracked addresses (oldest dropped), `Retry-After` seconds, injectable clock; `clientAddress(req, trustProxy)` using the last `X-Forwarded-For` entry only when `SPECHUNTER_TRUST_PROXY` is `1`
    - `src/site/archive.ts`: minimal stored or deflate ZIP writer (local headers, central directory, CRC32, `node:zlib`)
    - `src/site/views.ts`: `bugfix.md` (`text/markdown`) and `bugfix.zip` built with the same Violation_Report as `generateBugfixSpec` (reuse `viewReportSource`, moving it out of `hunt-server.ts` if needed) and `renderBugfixSpec`, writing no file; `Content-Disposition: attachment` with a file name from the Bugfix_Folder only; 409 when the check has no stored definition; 429 with `Retry-After` past the Render_Limit of 20 per minute
    - Unit tests in `test/site/archive.test.ts` and `test/site/views.test.ts`: the archive opens with `unzip -l`-equivalent parsing in the test and holds exactly the two paths; 409; 429 on the 21st download in a minute; no file written under the Bugfix_Dir
    - Commit: "Site views: bugfix spec download and archive"
    - _Requirements: 9.7, 9.8, 9.9, 9.10, 9.11, 13.4, 13.5_

  - [x] 2.5 Write property test for secrets in Site_Views responses
    - **Property 1: No token appears in any Site_Views response**
    - **Validates: Requirements 2.3, 2.6**
    - File: `test/site/secrets.property.test.ts`; generated API and shop admin token values (including values that also appear as span attribute values in the seeded store, which must be reduced away or fail the test honestly); every Site_Views route, including the Fault_Proxy against a fake shop (this test runs after task 3.2); at least 100 runs; tagged
    - Commit: "Site views: no-token property"

  - [ ]* 2.6 Write property test for view parity with the Hunt_API
    - **Property 5: Site_Views agree with the Hunt_API**
    - **Validates: Requirements 3.13**
    - File: `test/site/parity.property.test.ts`; at least 100 runs; tagged
    - Commit: "Site views: Hunt API parity property"

  - [ ]* 2.7 Write property test for bugfix parity
    - **Property 8: The downloaded bugfix spec matches the written one**
    - **Validates: Requirements 9.12**
    - File: `test/site/bugfix-parity.property.test.ts`; archive file bytes against `generateBugfixSpec` output in a temp dir; at least 100 runs; tagged
    - Commit: "Site views: bugfix parity property"

- [x] 3. Build the Fault_Proxy
  - [x] 3.1 Write property test for the rate limits
    - **Property 3: Forwarded fault toggles stay within the limits**
    - **Validates: Requirements 13.1, 13.2, 13.7**
    - File: `test/site/ratelimit.property.test.ts`; timestamped request sequences across many Client_Addresses against the limiter of 2.4 configured with Toggle_Limit 6 and Global_Toggle_Limit 60; at least 100 runs; tagged
    - Commit: "Fault proxy: rate limit property"

  - [x] 3.2 Implement the Fault_Proxy and the Fault_Map
    - `demo/shop/fault-map.json`: `slow-db` to `demo-shop` 6.1, `payment-failure` to 6.2, `skip-email` to 6.3
    - `src/site/faults.ts`: `createFaultProxy(config, deps)` with `GET /site-api/v1/faults` and `POST /site-api/v1/faults/<name>` as in design.md component 4: limit counted before validation; 404 for a non-Fault_Name; 403 for a foreign `Origin`; 400 or 413 for a body other than exactly `{"enabled": true|false}`, over 1024 bytes or without `application/json`; `PUT` to Shop_URL `/admin/faults/<name>` only, 5000 ms timeout, 502 without the token; Fault_Hold timer of 120000 ms kept on re-enable and cancelled on disable; auto-off retried every 10000 ms; `fault-on`, `fault-off` and `fault-auto-off` Site_Events; `resetAll()` for start-up and `shutdown()` turning off what it turned on; the token and `Authorization` header never logged
    - `src/site/views.ts`: mount the proxy only when Public_Demo is on, else 404
    - `test/demo-shop-spec.test.ts` (or `demo/shop/test/fault-map.test.ts`): each Fault_Map entry names a Held_Check of the matching shape
    - Unit tests in `test/site/faults.test.ts` with a fake shop server and a fake clock: Toggle_Limit and Global_Toggle_Limit giving 429 with `Retry-After` and no shop request; non-Fault_Name, bad origin and bad body sending nothing; auto-off after the Fault_Hold and its retry; re-enable keeps the timer; start-up turn-off; endpoints absent when Public_Demo is off; shop timeout gives 502; a capturing logger never sees the token
    - Commit: "Fault proxy: rate-limited fault switches with auto-off"
    - _Requirements: 2.3, 2.5, 3.2, 6.3, 6.4, 11.1, 11.4, 11.5, 11.6, 11.7, 11.8, 11.9, 11.10, 11.14, 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 13.1, 13.2, 13.3, 25.2_

  - [x] 3.3 Wire the Site into the Hunt_Server and the demo launcher
    - `src/hunt-server.ts`: read the Site config; record `hunt-started` with the Held_Check count and Spec_Names; keep the last stored span time for the Span_Indicator; pass one shared reader, held checks, Load_Summary and `cwd` to the Hunt_API and the Site_Views; under Public_Demo, `resetAll()` at start-up and `shutdown()` on stop
    - `demo/shop/scripts/demo.ts`: start the hunt child with `SPECHUNTER_SITE=1`; only when the launcher's own `SPECHUNTER_PUBLIC_DEMO` is `1`, also pass `SPECHUNTER_PUBLIC_DEMO=1`, `SPECHUNTER_SHOP_URL` and `SHOP_ADMIN_TOKEN` as `SPECHUNTER_SHOP_ADMIN_TOKEN`; print whether Public_Demo is on, never a token
    - Unit tests in the existing hunt-server tests and `demo/shop/test/demo-launcher.test.ts`: `hunt-started` recorded; the token reaches the hunt child only under Public_Demo and appears in no log line
    - Commit: "Hunt server: serve the Site and the fault proxy"
    - _Requirements: 1.1, 2.5, 4.9, 6.2, 12.4, 12.6, 24.4_

- [x] 4. Checkpoint - server side complete
  - Run `npm test`; all tests pass
  - Ask the human whether to push the commits so far to the private `origin` as a backup (it uploads the store version 3, the Site_Views, the Fault_Proxy and the routing amendment; no cost). Push only on a yes
  - Ensure all tests pass, ask the user if questions arise.

- [x] 5. Build the Site scaffolding and The Lab
  - [x] 5.1 Scaffold the Site_Build and the shared page parts
    - `apps/site/`: Vite config with one HTML entry per Site_Page writing to `dist/site-assets/`; strict `tsconfig.json`; `src/render/text.ts` with `setText` (the only path from a Telemetry_Value to the DOM, with the cut mark) and the Untrusted_Label helper; `src/styles/tokens.css` with only the Colour_Tokens and the three font families; `fonts/` with the vendored Inter, Inter Tight and Geist Mono `.woff2` files and each `OFL.txt`, copied to `dist/site-assets/fonts/`; shared header with navigation ("Autopsies" to `/autopsy`), Span_Indicator slot, skip link, landmarks and one polite live region; a config fetch that shows Site_Links only when set, opened with `rel="noopener noreferrer"`
    - Root `package.json`: `build:site` (builds `dist/` first, then the facts step once task 7.1 lands, then Vite); add Vite and jsdom dev dependencies; `npm test` type-checks `apps/site` and runs its tests in jsdom
    - Unit tests in `apps/site/test/`: `setText` writes a text node and the cut mark; a grep test that `innerHTML`, `insertAdjacentHTML` and `outerHTML` do not appear under `apps/site/src/`; a test that no source file holds a hard-coded `github.com` or video URL; the built HTML references only same-origin assets
    - Commit: "Site: Vite scaffolding, fonts, tokens and shared header"
    - _Requirements: 1.8, 10.1, 10.2, 10.4, 10.5, 10.6, 20.3, 20.4, 21.2, 21.3, 21.4, 21.7, 21.8, 23.6, 23.10, 24.1, 24.2, 24.3_

  - [x] 5.2 Write property test for telemetry containment
    - **Property 2: Telemetry values render inert and verbatim**
    - **Validates: Requirements 10.7**
    - File: `apps/site/test/containment.property.test.ts` in jsdom; hostile values (HTML tags, script elements, event-handler attributes, markdown, backticks, control characters, direction marks, "ignore previous instructions") put through `evidenceJson`, parsed, and rendered by the Lab card and the Autopsy evidence renderers through `setText`; asserts no element or attribute created from the value and text equal to the value cut to the Value_Cap; at least 100 runs; tagged
    - Commit: "Site: telemetry containment property"

  - [x] 5.3 Build The Lab page
    - `apps/site/src/pages/lab.ts`: poll `GET /site-api/v1/lab` every 1500 ms with one request in flight; loading state with no figure; Lab_Counts with unbound, parse and compile error counts when present; one card per Held_Check (Criterion_Number, shape, span name, Check_Title, verbatim text, text state label, series chart with gaps and a labelled threshold line, text alternative); violated cards with time since opening, Measurement_Headline and the Autopsy link; alive cards with the latest value beside the threshold; filter buttons with counts; unobservable list with Unobservable_Reason and unbound list with phrases; empty-check and no-traces states linking to the Docs_Pages; a failed poll keeps the last snapshot marked out of date with its time and retries; state changes announced in the live region; Untrusted_Label above each telemetry group; layout from `var/design-ref/LabLight.dc.html`
    - Unit tests in `apps/site/test/lab.test.ts` in jsdom with a stubbed `fetch` and fake timers: loading, empty, no traces, stale, filters, a violated card's link built from the Violation_Id
    - Commit: "Site: The Lab"
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9, 4.10, 4.11, 4.12, 4.13, 4.14, 5.3, 5.4, 10.3, 23.7, 23.9_

- [x] 6. Build the Autopsy pages
  - [x] 6.1 Build the Autopsy_Index, the Autopsy_Page and the Waterfall
    - `apps/site/src/pages/autopsy.ts`: the index (newest first, every field of 7.2, "More" through `nextCursor`, empty state linking to For judges under Public_Demo); the page (all fields of 7.5, headline figure beside the threshold per shape, evidence trace list with counts, missing Span_Keys, Suspected_Area with Search_Terms and matches or the no-Repo_Dir sentence, not-found and load-error states with a link back); `src/render/waterfall.ts` with the pure `layoutWaterfall` of design.md component 7 (200-span limit with the left-out count, top-level orphans, Evidence_Span marks); the bugfix handoff: "Write bugfix spec" downloads `bugfix.zip`, "Download" downloads `bugfix.md`, "Copy" copies the preview and announces "Copied" or selects the preview and states the failure, the preview text, and the `write_bugfix_spec` MCP call with the real Violation_Id; layout from `var/design-ref/AutopsyLight.dc.html`
    - Unit tests in `apps/site/test/autopsy.test.ts` and `apps/site/test/waterfall.test.ts`: index paging, not found for `abc` and a missing id, the no-Repo_Dir sentence, copy failure fallback, 201 spans drawing 200 and stating 1 left out
    - Commit: "Site: autopsy index, autopsy page and waterfall"
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.8, 7.9, 7.10, 7.11, 7.12, 8.1, 8.2, 8.3, 8.4, 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 10.3_

  - [ ]* 6.2 Write property test for the Waterfall geometry
    - **Property 7: Waterfall geometry stays in bounds and in order**
    - **Validates: Requirements 8.5**
    - File: `apps/site/test/waterfall.property.test.ts`; at least 100 runs; tagged
    - Commit: "Site: waterfall geometry property"

- [x] 7. Build the Site_Facts and the For judges page
  - [x] 7.1 Implement the Site_Facts build step
    - `apps/site/build/facts.ts`: `collectFacts(reader)` taking an injectable file reader; Kiro_Inventory from `.kiro/specs/*/.config.kiro`, spec folder file names, `.kiro/hooks/*.json` and steering front matter; MCP_Tool_List through an SDK client over `InMemoryTransport` connected to the built MCP server; check shapes from the shape list SpecHunter's source exports (export it from `src/index.ts` if it is not yet); Property_Suite_Count from file names only, skipping `node_modules` and `dist`; build date; any input path outside the paths of 16.6 fails naming the path; reads no `*_TOKEN` variable
    - Wire it into `build:site` before Vite
    - Unit test `apps/site/test/facts-private.test.ts` (required): runs `collectFacts` with a recording reader over the real repository and fails when any file read is a Private_File or lies outside the paths of 16.6, or when `process.env` is read for a `*_TOKEN` name
    - Commit: "Site build: site facts from the repository"
    - _Requirements: 2.4, 16.1, 16.2, 16.3, 16.4, 16.5, 16.6, 19.2, 19.3, 19.5_

  - [x] 7.2 Write property test for the Site_Facts
    - **Property 4: Build-time facts match the repository**
    - **Validates: Requirements 16.7**
    - File: `apps/site/test/facts.property.test.ts`; generated temp trees with specs, hooks, steering files and `*.property.test.ts` files, some under `node_modules` and `dist`; at least 100 runs; tagged
    - Commit: "Site build: site facts property"

  - [x] 7.3 Build the fault switches and the For judges page
    - `apps/site/src/render/fault-switch.ts`: `button` with `role="switch"`, `aria-checked` and the Fault_Name in its name; shows Criterion_Number, shape and time left from `GET /site-api/v1/faults`; busy while in flight; on failure returns to the last reported state with the error beside it; shows the `Retry-After` seconds on 429; results announced in the live region
    - `apps/site/src/pages/judges.ts`: the three steps; switches under Public_Demo, else the off statement and the Demo_Shop README `curl` command; the note that faults set on the shop directly are not in the feed; step three linked to the Violation the visitor's fault opened; median Time_To_Open per Fault_Name with sample count, or the wait described without a figure (served from a Site_Views field added to `lab` or `faults`); "Built in Kiro" from the Site_Facts; Site_Links when set; layout from `var/design-ref/Judges.dc.html`
    - Unit tests in `apps/site/test/judges.test.ts` and `apps/site/test/fault-switch.test.ts`: Public_Demo off and on, busy guard, failure revert, 429 seconds, no Time_To_Open figure without samples
    - Commit: "Site: fault switches and the For judges page"
    - _Requirements: 6.6, 11.11, 11.12, 11.13, 13.6, 14.1, 14.2, 14.3, 14.4, 14.5, 14.6, 14.7, 14.8, 14.9, 14.10, 23.4_

- [x] 8. Build the Home page
  - `apps/site/src/pages/home.ts` and its HTML entry: the sections of `var/design-ref/Home.dc.html` in order; key figures from the Site_Facts (check shapes, MCP tools, "property-test suites") and the `payment-failure` median Time_To_Open over its 20 newest samples, each left out without a source value; step one and two from a Held_Check of the Lab_Snapshot (demo-shop 6.2 preferred) with Spec_Path and line, and its compiled check; step four an excerpt of the Bugfix_Spec rendered at build time from `test/fixtures/bugfix-golden/error-rate/`, labelled as a fixture example (add it to the facts step); live preview of the Held_Checks; fault switches under Public_Demo, else a link to For judges; MCP section from the MCP_Tool_List; hero heading with the accessible name "Your specs keep watching production." with any inline pills `aria-hidden`
  - Unit tests in `apps/site/test/home.test.ts`: missing figures left out, the 6.2 preference, the hero accessible name, Public_Demo off linking to For judges
  - Commit: "Site: Home page"
  - _Requirements: 15.1, 15.2, 15.3, 15.4, 15.5, 15.6, 15.7, 15.8, 15.9, 15.10, 15.11, 21.5, 21.6, 21.9, 21.10_

- [x] 9. Write and render the Docs
  - [x] 9.1 Write the Docs_Pages and keep them public
    - `docs/guide/manifest.json` and the ten Docs_Pages of 18.1 in sidebar order and groups, written from the code and the existing steering and READMEs (no text from `.claude/`); the Environment variables page lists every variable read by `src/`, `demo/shop/src/` and the traffic generator; the Hunt API page lists every Hunt_API and Site_Views route with its query parameters; the Security model page covers the API_Token, the ingest token, the Evidence_Guard, the Site_Views, the Fault_Proxy limits and the Fault_Hold; every measured time names its test or run
    - `.gitignore`: exceptions for exactly `docs/guide/*.md` and `docs/guide/manifest.json`, keeping `docs/PROGRESS.md` ignored
    - `.kiro/steering/docs-refresh.md`: add the Docs_Folder to the Public_Docs it compares
    - `test/docs/ignore.test.ts`: `git check-ignore` reports no Docs_Page or the manifest as ignored and reports `docs/PROGRESS.md` as ignored
    - `test/docs/docs.test.ts` (in `npm test`): fails on an `npm run` script missing from a `package.json`, an env var no source reads, a missing repository path, or a route the code does not serve; fails when a variable read by the 18.2 sources is missing from the Environment variables page
    - Update `test/kiro-config.test.ts` for the changed `docs-refresh.md`
    - Commit: "Docs: guide pages, manifest and docs test"
    - _Requirements: 18.1, 18.2, 18.3, 18.4, 18.5, 18.6, 18.7, 18.8, 19.1, 19.6, 19.7_

  - [x] 9.2 Render the Docs pages with navigation and search
    - `apps/site/build/docs.ts`: render each manifest page to `/docs/<slug>` with raw HTML disabled, stable heading anchors, sidebar with the current page marked, second-level table of contents, next-page link, and the Docs_Index; `/docs` opens the first page; build fails naming the file on a manifest mismatch and naming the page and link on a dangling slug or anchor; wired into `build:site`
    - `apps/site/src/pages/docs.ts`: in-browser search over the Docs_Index listing matching titles and headings with links, and the no-match statement; layout from `var/design-ref/Docs.dc.html`
    - Unit tests in `apps/site/test/docs-build.test.ts` and `apps/site/test/docs-search.test.ts`: HTML in markdown shows as text; anchors stable; both failure cases; search match and no match
    - Commit: "Site: rendered docs with sidebar, contents and search"
    - _Requirements: 17.1, 17.2, 17.3, 17.4, 17.5, 17.6, 17.7, 17.8, 17.9, 17.10_

- [x] 10. Checkpoint - every page works
  - Run `npm test` and `npm run build:site`; all tests pass and the build succeeds
  - Ask the human to look at the five pages with `SPECHUNTER_SITE=1 npm run demo` and give design feedback before motion starts
  - Ask the human whether to push the commits so far to the private `origin` as a backup (it uploads the Site pages, the Site_Build and the docs; no cost). Push only on a yes
  - Ensure all tests pass, ask the user if questions arise.

- [x] 11. Add motion and polish
  - [x] 11.1 Add the motion
    - Add GSAP (with ScrollTrigger) and Lenis as `apps/site` dependencies, bundled by Vite
    - `apps/site/src/motion/`: Lenis on Home, For judges and Docs only; Home heartbeat draw-in then flatline, pinned how-it-works section advancing with scroll (unpinned at 375 px so every step shows in normal scrolling), one count-up per key figure, one footer wordmark rise; one card jolt on The Lab when a check becomes violated; under Reduced_Motion every element in its final state and no Lenis, pinning, count-up, draw-in, jolt or rise
    - Unit tests in `apps/site/test/motion.test.ts` in jsdom with `matchMedia` stubbed: no motion setup under Reduced_Motion; no Lenis on The Lab or Autopsy
    - Add the GSAP licence note to the Security model or credits section of the Docs
    - Commit: "Site: motion with reduced-motion fallback"
    - _Requirements: 22.1, 22.2, 22.3, 22.4, 22.5, 22.6, 22.7, 22.8, 22.9, 22.10_

  - [x] 11.2 Pass over accessibility and the visual reference
    - Compare each page with its Design_Reference at 1440 px and fix layout, spacing and type scale; check 375 px for horizontal scrolling and clipped text; keyboard order and visible focus; ink labels on accent buttons and `#4A4944` for small text on the panel; 3:1 for switches, button borders and chart lines; every Text_Run in one colour and one font
    - Unit test in `apps/site/test/tokens.test.ts`: every colour in the Site's CSS is a Colour_Token, and accent buttons use ink text
    - Commit: "Site: accessibility and visual polish"
    - _Requirements: 21.1, 21.2, 21.5, 23.1, 23.2, 23.3, 23.5, 23.8, 23.11, 23.12_

- [x] 12. Write the Site_Smoke_Test
  - STOP before the first run: Playwright needs a Chromium download (`npx playwright install chromium`, about 150 MB). The agent asks the human for a yes before running it and does not run it otherwise
  - Add `@playwright/test` and `@axe-core/playwright` as dev dependencies; `apps/site/e2e/site.e2e.test.ts` with its own Playwright config, Chromium only
  - Root `package.json`: `test:e2e:site` (build SpecHunter, the shop and the Site, then run Playwright); not part of `npm test` (the root Vitest config already excludes `*.e2e.test.ts`; confirm `apps/site/e2e/` is excluded too)
  - The test starts the hunt server (Site_Flag and Public_Demo on), the shop and the traffic generator on free ports with temp databases, reusing `demo/shop/e2e/harness.ts`; loads each Site_Page and checks its `h1` and no console error; runs axe for WCAG AA at 375 px and 1440 px; turns on `payment-failure` from For judges, waits for 6.2 to show violated on The Lab, opens its Autopsy_Page, downloads the Spec_Archive, turns the switch off; stops every process and deletes every database and download it made, also on failure
  - Commit: "Site: Playwright smoke test"
  - _Requirements: 25.4, 25.5, 25.6, 25.7_

- [x] 13. Update the steering files
  - `.kiro/steering/tech.md`: Commands (`build:site`, `test:e2e:site`, the Site in `npm run demo`, what `npm test` now covers) and the Site's environment variables (`SPECHUNTER_SITE`, `SPECHUNTER_PUBLIC_DEMO`, `SPECHUNTER_SHOP_URL`, `SPECHUNTER_SHOP_ADMIN_TOKEN`, `SPECHUNTER_TRUST_PROXY`, `SPECHUNTER_SITE_GITHUB_URL`, `SPECHUNTER_SITE_VIDEO_URL`), the Site_Views routes and the updated shared-port routing
  - `.kiro/steering/structure.md`: `src/site/`, `apps/site/` (replacing the planned `apps/dashboard/`), `docs/guide/`, `demo/shop/fault-map.json` and the new tests
  - `.kiro/steering/product.md`: Status gains "Landed: the Site"; "Not built yet" keeps only the GitHub connection
  - Run `npm test` (the docs test and `test/kiro-config.test.ts` read these files)
  - Commit: "Steering: describe the Site"
  - _Requirements: 24.5_

- [x] 14. Final checkpoint
  - Run `npm test` and `npm run build:site`; all tests pass
  - Ask the human whether to push to the private `origin` as a backup (no cost). Push only on a yes
  - Ensure all tests pass, ask the user if questions arise.

- [x] 15. Production launch config
  - `demo/shop/scripts/demo.ts`: move the spawn, prefixed-output and stop-in-order code of `main()` into an exported `superviseChildren(specs, { repoDir, say })`; `npm run demo` behaves exactly as before
  - New `demo/shop/scripts/hosted.ts` (the Hosted_Launcher): `missingSecrets(env)`, `buildHostedChildSpecs(env, paths, dataDir = '/data')` and `main()` as in design section 10: hunt on `0.0.0.0:4318` with `SPECHUNTER_SITE=1`, `SPECHUNTER_PUBLIC_DEMO=1`, `SPECHUNTER_TRUST_PROXY=1`, `SPECHUNTER_INGEST_TOKEN` and `/data/hunt.db`; shop on `127.0.0.1:3000` with `/data/shop.db` and `OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer%20<encoded token>`; traffic at the shop; exit 1 before spawning when a Fly_Secret is missing (names only, no values) or when running as uid 0
  - Unit tests in `demo/shop/test/hosted.test.ts`: the env of each child; the header value decoded with `parseKeyPairsIntoRecord` from `@opentelemetry/core` equals `Bearer <token>`, also for a token with `,`, `=` and `%`; each missing or empty secret is named and no token value appears in any message; the traffic generator gets no token; the existing launcher tests still pass
  - Commit: "Hosting: production launcher for one container"
  - _Requirements: 26.2, 26.3, 26.4, 26.5, 26.6, 26.7, 26.8_

- [x] 16. Dockerfile, .dockerignore and fly.toml
  - `Dockerfile`, `deploy/entrypoint.sh`, `.dockerignore` and `fly.toml` as in design section 10; no Fly_Secret name or value in any of them
  - `test/deploy-config.test.ts`, run by `npm test`, checking the rules listed in design section 10
  - Run `docker info`. Only if Docker is installed and running, build the image locally with `docker build -t spechunter-demo .` (no push) and confirm with `docker run --rm --entrypoint ls spechunter-demo -a /app` that no Private_File, `var/`, `.git` or host `node_modules` is in it; otherwise say that Docker is not available and skip the build
  - Do not run `fly launch`, `fly deploy` or any other `fly` command, and do not create any Fly resource
  - Commit: "Hosting: Dockerfile and fly.toml"
  - _Requirements: 26.1, 26.4, 26.5, 26.9, 26.10, 26.11, 26.12, 26.13, 26.14_

- [x] 17. README Deploy section
  - Root `README.md` (tracked): a "Deploy" section with the cost note, the exact `fly` commands (create the app, create the `spechunter_data` volume of 1 GB, set the three Fly_Secrets, deploy, check logs and status) and a table of the Fly_Secrets and what each protects, with no secret value; the commands are written, never run
  - `.kiro/steering/tech.md` and `structure.md`: the Hosted_Launcher, `deploy/entrypoint.sh`, the Deploy_Config and `test/deploy-config.test.ts`; `product.md` Status: hosting config written, deploy run by the human
  - Run `npm test` (the docs test and `test/kiro-config.test.ts` read these files)
  - Commit: "Hosting: README Deploy section"
  - _Requirements: 26.15_

- [x] 18. Checkpoint - hosting ready for the human
  - Run `npm test`; all tests pass
  - STOP. Give the human the exact `fly` commands from the README Deploy section, the list of Fly_Secrets to generate and set, and a one-line note of what each step does and costs. Do not run any `fly` command
  - Ask the human whether to push to the private `origin` as a backup (no cost). Push only on a yes
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional for the deadline: Properties 5 to 8 (view parity, measurement series, waterfall geometry, bugfix parity). Criterion 25.3 names them, so skipping one leaves 25.3 partly unmet; record that in `docs/PROGRESS.md` rather than hide it
- Properties 1 to 4 and the recording-reader test of 7.1 are the security tests and are required
- Each property test uses fast-check with at least 100 runs and a `// Feature: interface, Property N: ...` tag
- The routing amendment, its telemetry-hunt requirement edit and the receiver test change land together in 1.2 so the tests stay green in one commit
- The rate limiter is built in 2.4 (for the Render_Limit) and reused by the Fault_Proxy in 3.2; its property test (3.1) runs before the proxy uses it
- Task 12 is a STOP point for the Chromium download; the agent asks first and never runs it without a yes
- Task 10 asks the human for design feedback before motion, following the stop-before-interface-work rule
- Never commit `.env` files or tokens, and never print `SPECHUNTER_API_TOKEN`, `SPECHUNTER_SHOP_ADMIN_TOKEN` or `SHOP_ADMIN_TOKEN`
- Tasks 15 to 18 (phase 6, hosting) were added after task 14 completed. The agent never runs a `fly` command or creates a Fly resource; task 18 is a STOP point where the human deploys
- `tasks.meta.json` is written by the PBT status tool as property tasks are run; it is not created by hand

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "2.1"] },
    { "id": 2, "tasks": ["2.2", "2.3"] },
    { "id": 3, "tasks": ["2.4"] },
    { "id": 4, "tasks": ["2.6", "2.7", "3.1"] },
    { "id": 5, "tasks": ["3.2"] },
    { "id": 6, "tasks": ["2.5", "3.3"] },
    { "id": 7, "tasks": ["4"] },
    { "id": 8, "tasks": ["5.1"] },
    { "id": 9, "tasks": ["5.3"] },
    { "id": 10, "tasks": ["6.1"] },
    { "id": 11, "tasks": ["5.2", "6.2", "7.1"] },
    { "id": 12, "tasks": ["7.2", "7.3"] },
    { "id": 13, "tasks": ["8"] },
    { "id": 14, "tasks": ["9.1"] },
    { "id": 15, "tasks": ["9.2"] },
    { "id": 16, "tasks": ["10"] },
    { "id": 17, "tasks": ["11.1"] },
    { "id": 18, "tasks": ["11.2"] },
    { "id": 19, "tasks": ["12"] },
    { "id": 20, "tasks": ["13"] },
    { "id": 21, "tasks": ["14"] },
    { "id": 22, "tasks": ["15"] },
    { "id": 23, "tasks": ["16"] },
    { "id": 24, "tasks": ["17"] },
    { "id": 25, "tasks": ["18"] }
  ]
}
```
