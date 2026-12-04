# Design Document

## Overview

Interface (phase 5) adds the **Site**: a website served by the Hunt_Server's own Node.js process, alongside the OTLP_Receiver and the Hunt_API, on one listener. It has five pages (Home, The Lab, Autopsy, For judges, Docs) built from the five references in `var/design-ref/`.

The Site reads live data through new server-side **Site_Views** (`/site-api/v1/*`) that reuse the existing `HuntReader` and `src/api/views.ts`. No token reaches the browser. A **Fault_Proxy** (off unless `SPECHUNTER_PUBLIC_DEMO=1`) lets a visitor toggle the demo-shop faults through a rate-limited, auto-off path. A **Site_Build** (`npm run build:site`) compiles the browser assets and build-time **Site_Facts** read from the repository.

This design keeps the server in `src/` (so it stays pure/testable and ships in `dist/`) and the browser code in `apps/site/` (Vite). It reuses existing code wherever possible: `evidenceJson`/`evidenceString` for escaping, `guardSpan`/`capValue` for attribute reduction, `src/evaluator/reference.ts` for measurements, `renderBugfixSpec` for the bugfix spec, and the demo-shop admin endpoint for faults.

### Scope discipline

The deadline is tight, so the design prefers the simplest option that meets each requirement and reuses existing modules. No speculative abstraction, no framework the pages do not need. The component boundaries match the task order so a working product lands first: **(1) Site_Views + Fault_Proxy, (2) The Lab, (3) Autopsy, (4) For judges, (5) Home, (6) Docs, (7) motion/polish.**

## Key decisions

### Polling, not server-sent events, for The Lab

**Decision: poll `GET /site-api/v1/lab` every 1500 ms; cache the computed Lab_Snapshot for 500 ms (Snapshot_TTL) and serve the same snapshot to every client within that window.**

- **Bound.** Refresh_Interval is 2000 ms end to end. A poll fires at most every 1500 ms; the served snapshot is at most 500 ms old. Worst case, a commit lands just after a snapshot is computed, and the next poll arrives 1500 ms later reading a snapshot up to 500 ms old — 1500 + 500 = 2000 ms. The TTL uses a quarter of the budget, as the requirements' decision records.
- **Simplicity and hosting.** One always-on Node service behind an ordinary reverse proxy (phase 6). Polling is a plain `GET`; it needs no long-lived connection, no proxy buffering exceptions, no `Last-Event-ID` replay and no reconnection/back-off state machine. SSE would add a persistent response, heartbeat and reconnect logic for no bound we cannot already meet.
- **Load.** The Snapshot_TTL coalesces every client onto one computed snapshot per 500 ms, so poll count does not multiply store work. The shared snapshot is also what criterion 3.10 requires.
- **Testability.** Polling is a pure request/response the unit tests already know how to drive; the shared-snapshot cache is tested with a fake clock. SSE streams are harder to assert against deterministically.

The client uses `setInterval` with jitter avoided by a single in-flight guard; on failure it keeps the last snapshot, marks it stale, and retries on the next tick (4.13).

### Plain TypeScript + Vite, not React

**Decision: author the Site in strict TypeScript built by Vite, with small vanilla render functions. No React.**

- Four of the five pages (Home, For judges, Docs, Autopsy-index) are essentially static; only The Lab and the Autopsy_Page have live data, and their DOM is small (a list of check cards, an events feed, a waterfall). Hand-written render functions over `textContent` and `createElement` cover this without a framework.
- Fastest to ship and smallest bundle; no hydration model, no JSX build step beyond Vite's TS transform.
- **Security fit.** Avoiding a framework keeps the rendering path explicit and auditable: every telemetry value goes through one `setText` helper (below). This is exactly what the containment property (10.7) needs to hold, and it keeps the CSP free of `unsafe-inline` and `unsafe-eval`.

Vite builds multiple HTML entry points (one per page) into `dist/site-assets/`. Docs pages are pre-rendered at build time to static HTML.

### The single escaping path

Telemetry values are contained twice over, and all rendering of them funnels through one helper.

1. **Server:** every Site_Views body is written with `evidenceJson` (`src/evidence/literal.ts`). Every string in it is an **Evidence_Literal** — printable ASCII with no backtick, `<`, `>` or `&`, and attributes already reduced/capped by `guardSpan`/`capValue`. This is the same writer the Hunt_API and MCP use, so the browser never receives a raw span string. (Site_JSON, criterion 3.3.)
2. **Browser:** the Site has exactly **one** function that puts a telemetry value on screen:

   ```ts
   // apps/site/src/render/text.ts — the only place a Telemetry_Value becomes DOM.
   export function setText(el: HTMLElement, value: TelemetryString): void {
     const text = typeof value === 'string' ? value : value.value;
     el.textContent = text;                 // always a text node, never HTML/attr/URL/style
     if (typeof value !== 'string') el.append(cutMarker(value.originalLength));
   }
   ```

   The Site never assigns `innerHTML`, never builds an attribute, URL, style or script from a telemetry value, and never uses a telemetry value in a heading, title, link or file name (10.2, 10.5, 10.6). A lint/grep test asserts `innerHTML` is absent from the telemetry render path. The containment property (10.7) is tested against this function with hostile inputs in jsdom.

   The Untrusted_Label is printed by the component that owns a group of telemetry values, directly above the group (10.3). It carries the `visually-hidden` class: sighted visitors see the telemetry styled apart (mono, `.telemetry`) without the repeated caption, and screen readers still hear it before each group and through `aria-describedby` on the Lab's card and event groups.

### Libraries and fonts

- **GSAP + ScrollTrigger** for the Home motion (22.3–22.7). Confirmed free: since the GreenSock Standard "no charge" license (effective 30 April 2025, Webflow), the full library including ScrollTrigger is free for commercial use; AI-generated GSAP code is explicitly allowed. Source: [GSAP Standard License](https://gsap.com/community/standard-license/), [GSAP README](https://github.com/greensock/GSAP/blob/master/README.md). Content was rephrased for compliance with licensing restrictions. A short note goes in the Docs "Security model"/credits and the Site_Source.
- **Lenis** (MIT) for Smooth_Scroll, loaded only on Home, For judges and Docs — never on The Lab or Autopsy (22.2). Disabled entirely under `prefers-reduced-motion` (22.8).
- Both are vendored as npm dependencies of the `apps/site` build and bundled by Vite from the Site's own origin (no CDN), satisfying the same-origin rule (1.8).
- **Fonts, self-hosted (all SIL OFL 1.1):** Inter and Inter Tight (OFL, rsms/Inter), and Geist Mono (OFL 1.1, Vercel; [npm @fontsource/geist-mono](https://www.npmjs.com/package/@fontsource/geist-mono), [CTAN geist-font](https://ctan.org/ctan-ann/id/avGldVHXzIWPnLsK@prptp)). The `.woff2` files are vendored under `apps/site/fonts/` with each family's `OFL.txt` beside it; the Site_Build copies them into `dist/site-assets/fonts/` and the pages `@font-face` them from the Site's own origin with each licence file served alongside (21.4). Content was rephrased for compliance with licensing restrictions.

## Architecture

### Where code lives

```
src/site/                         server side, compiled into dist/site/, loaded by hunt-server.ts
  listener.ts    extend the shared listener: route Site_Pages, Site_Assets, /site-api/v1/*
  static.ts      serve files under dist/site-assets (path-safe, GET/HEAD, security headers)
  headers.ts     CSP + nosniff + no-referrer + frame-ancestors for every Site response
  views.ts       Site_Views router (lab, requirements, violations, traces, bugfix, config, faults)
  lab.ts         Lab_Snapshot builder + Snapshot_TTL cache
  series.ts      Measurement_Series over the Chart_Window (reuses evaluator/reference.ts)
  faults.ts      Fault_Proxy: shop admin client, auto-off timers, start-up/shutdown reset
  ratelimit.ts   per-address + global sliding-window limiter (shared by faults and spec render)
  archive.ts     Spec_Archive: minimal stored/deflate ZIP of a RenderedBugfixSpec (node:zlib)
  config.ts      read SPECHUNTER_SITE, PUBLIC_DEMO, SHOP_URL/ADMIN_TOKEN, TRUST_PROXY, SITE_* links
apps/site/                        browser side, built by Vite into dist/site-assets/
  index.html lab.html autopsy.html judges.html docs/*            page entries
  src/                 router, page modules, render helpers (setText), poll loop, motion
  fonts/               vendored .woff2 + OFL.txt
  build/facts.ts       Site_Build step that writes Site_Facts (Kiro_Inventory, MCP_Tool_List, …)
  build/docs.ts        render Docs_Pages + Docs_Index from docs/guide/
docs/guide/            committed Docs_Pages + manifest.json
demo/shop/fault-map.json   Fault_Name -> {spec, criterion}
```

### Request routing on the shared port

```mermaid
flowchart TD
  R[incoming request] --> P{path}
  P -->|/v1/traces| OTLP[OTLP receiver]
  P -->|/api/v1 and /api/v1/*| API[Hunt_API, token]
  P -->|/site-api/v1/*| SV{Site_Flag=1?}
  P -->|Site_Page or Site_Assets| SP{Site_Flag=1?}
  P -->|other| X[404]
  SV -->|yes| V[Site_Views]
  SV -->|no| X
  SP -->|yes| S[static / page / 503 if assets missing]
  SP -->|no| X
```

`createHuntListener` gains a `site?` part. When `SPECHUNTER_SITE !== '1'` the `site` part is absent and every Site path falls through to the existing 404 (1.2), so behaviour is unchanged for existing deployments. The Hunt_API branch and its token are untouched (1.9). This amends telemetry-hunt 2.6 / bugfix-and-mcp 4.1–4.2 (noted under "Changes to other files").

## Components and Interfaces

### 1. Static serving and headers (R1)

`serveStatic(req, assetsDir)`:
- GET/HEAD only; other methods → 405 (1.5).
- Resolve the request path against `assetsDir`, reject any resolved path outside it (so `..`, encoded `..`, backslash or a symlink target outside the folder → 404) by comparing `realpathSync` of the resolved path with the folder prefix (1.6, 19.4).
- If `dist/site-assets/` is missing at start-up: log that `npm run build:site` has not run, keep the receiver/API alive, and answer Site_Page paths with 503 (1.3).
- `applySiteHeaders(res)` sets on every Site response: `Content-Security-Policy` allowing `default-src 'self'` with `script-src 'self'`, `style-src 'self'`, `font-src 'self'`, `img-src 'self' data:`, `connect-src 'self'`, `frame-ancestors 'none'`; plus `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer` (1.7). No `unsafe-inline`/`unsafe-eval` is needed because the Site ships no inline script and no framework eval.

### 2. Site_Views router (R2, R3)

`handleSiteRequest(req, deps): SiteResponse` mirrors the shape of `handleApiRequest` but needs no token (2.1, 2.2). Routes (GET only; JSON responses are `evidenceJson` with `Content-Type: application/json` and `Cache-Control: no-store`, capped at 1 048 576 bytes):

| Route | Built from |
| --- | --- |
| `GET /site-api/v1/lab` | Lab_Snapshot (component 4), 500 ms cache |
| `GET /site-api/v1/requirements` | Load_Summary unobservable/unbound/error lists |
| `GET /site-api/v1/violations` | reuse `violationsEndpoint` logic, `status`/`limit` 1–50 default 20/`cursor`; each item adds `headline`, `headlineWindow` (`latest` or `opened`), `headlineAt` and, for `latest`, `latestReason` (`headlineFields` in `src/site/lab.ts`) |
| `GET /site-api/v1/violations/<id>` | `violationDetail` view, with the same headline fields beside it |
| `GET /site-api/v1/violations/<id>/traces/<traceId>` | `traceSpansPage`, but 404 unless `traceId` ∈ that violation's evidence trace ids (3.8) |
| `GET /site-api/v1/violations/<id>/bugfix.md` | `renderBugfixSpec` (component 6) |
| `GET /site-api/v1/violations/<id>/bugfix.zip` | Spec_Archive (component 6) |
| `GET /site-api/v1/config` | Site_Links set + whether Public_Demo is on (R20) |
| `GET /site-api/v1/faults`, `POST /site-api/v1/faults/<name>` | Fault_Proxy (component 5), only when Public_Demo |

Validation reuses `src/api/query.ts` and `src/api/cursor.ts`: unknown path → 404, unknown/invalid parameter → 400 naming it (3.6), missing violation → 404 (3.7), store failure → 503 with a JSON "data unavailable" body (3.9). Because `src/api/views.ts` already caps and reduces every value, Site_Views carry only Allowed_Attributes and capped values (3.4, 3.5) — the view-model property (3.13) asserts this equals the Hunt_API output.

The `deps` give the views the same `HuntReader`, held checks and `cwd` the Hunt_API uses, so the hunt server passes one shared object to both listeners.

### 3. The Lab snapshot and measurement series (R4, R5)

`buildLabSnapshot(deps, now): LabSnapshot` returns Site_JSON with: hunted specs, Lab_Counts (from the Load_Summary counts already computed at start-up plus store queries for alive/violated/waiting), one entry per Held_Check (criterion, shape, bound span name, Check_Title from `thresholdView`, verbatim text, status, open violation id, Measurement_Series), the Events_Feed (component 7), the Span_Indicator and the Public_Demo flag.

`cachedLabSnapshot`: a `{ snapshot, computedAt }` memo; if `now - computedAt < 500` return it, else recompute (3.10). One instance lives in the hunt server process.

**Measurement_Series** (`series.ts`): for a Held_Check, bucket the last 600 000 ms into 10 000 ms Chart_Buckets. For each bucket, read the check's bound spans from the store (`spansByEndTime` over the window the shape needs) and compute one value with the **same** functions the evaluator uses (`matchesBinding`, `calculateDuration`, `isErrorSpan`, `toMilliseconds`, window selection):
- latency → longest duration of a bound span ending in the bucket;
- error-rate → failure percentage of the check's time window ending at the bucket end, or no value when the window holds fewer than `minRequestCount` spans;
- sequence → count of trigger spans ending in the bucket with no response within the window, or no value until the window has passed.
A bucket with no bound span has no value; the Lab draws a gap (5.3). The measurement-model property (5.5) pins each value to a direct reference.

Reader addition: `spansForCheckWindow(checkId-binding, from, to)` — or simply reuse `spansByEndTime(range)` and filter in `series.ts` with `matchesBinding`, avoiding new SQL. Given the 10-minute window and demo volumes this is cheap; keep it simple and filter in memory.

### 4. Fault_Proxy and rate limiting (R11, R12, R13)

`createFaultProxy(config)` is created only when Public_Demo is on; otherwise the routes 404 (11.1). At start-up with Public_Demo on it validates `SPECHUNTER_SHOP_ADMIN_TOKEN` (exit if missing, 11.2) and `SPECHUNTER_SHOP_URL` (exit if not http/https, 11.3), and turns every Fault_Name off on the shop (12.4).

- `GET /site-api/v1/faults`: read `GET /admin/faults` from the shop, return each fault's state, time left before auto-off, and its Fault_Map entry (11.4). One shop read serves every client for 1000 ms (concurrent GETs share it); a failed read is not kept, and any PUT to the shop (toggle, auto-off, start-up or shutdown turn-off) empties the cache so the next GET reads the shop again. The time left is computed per request from the proxy's own timers.
- `POST /site-api/v1/faults/<name>`: validate name ∈ FAULT_NAMES (else 404, 11.6), `Origin` equals the Site origin (else 403, 11.8), body exactly `{"enabled":true|false}` ≤1024 bytes with `application/json` (else 400/413, 11.7). Count the request against the limiter **before** body validation (13.3). Forward `PUT /admin/faults/<name>` with the Shop_Admin_Token (11.5). On enable-from-off, schedule auto-off after Fault_Hold (120 000 ms) and record `fault-on`; re-enabling keeps the existing timer (12.2); disabling cancels it (12.3). Auto-off records `fault-auto-off` and retries every 10 000 ms until the shop reports off (12.5). On shop timeout (5 s) or error → 502 without the token (11.9). The proxy reaches only Shop_URL `/admin/faults` and `/admin/faults/<name>` (11.10).
- Shutdown: try once to turn off every fault it turned on (12.6).

`ratelimit.ts`: a sliding-window limiter keyed by Client_Address (Toggle_Limit 6 / 60 s) plus a global counter (Global_Toggle_Limit 60 / 60 s), tracking at most 10 000 addresses (drop oldest, 13.4). Client_Address is the socket address, or the last `X-Forwarded-For` entry only when `SPECHUNTER_TRUST_PROXY=1` (13.5). Over the limit → 429 with `Retry-After`, no shop request (13.1, 13.2). The same limiter instance guards Rendered_Spec downloads (Render_Limit 20 / 60 s, 9.11). Injectable clock for the rate-limit property (13.7) and the auto-off tests.


The public demo is shared: one shop serves every visitor, so a switch shows who turned its fault on (11.15, 11.16). The Fault_Proxy adds `onForMs` beside `autoOffInMs`. It is computed on the server from the hold's turn-off time, `now − (deadline − Fault_Hold)`, which is Fault_Hold − time left without the clamp at zero, so a turn-off still retrying past its deadline keeps counting; re-enabling keeps the deadline, so it stays the first switch-on time. The browser keeps `{ <Fault_Name>: <its own clock at switch-on> }` under `spechunter.fault-switches.mine` in sessionStorage, and trusts a record only while it is within 10 s of `received time − onForMs`, so a record from an earlier hold never claims someone else's switch. Countdown text is rewritten each second without announcing; only an on or off change seen by a poll, or the result of the visitor's own press, reaches the live region.
### 5. Rendered spec and archive (R9)

`renderedSpecFor(violationId, deps)`: build the ViolationReport exactly as `viewReportSource`/`generateBugfixSpec` do (reuse `viewReportSource` from `hunt-server.ts` and `buildViolationReport`), then `renderBugfixSpec` — **writing no file** (9.7). If the check has no stored definition → `UnknownCheckError` → 409 (9.10). `bugfix.md` is served as `text/markdown` with `Content-Disposition: attachment` whose filename is built from the Bugfix_Folder only (9.9). `bugfix.zip` is the Spec_Archive holding exactly `.kiro/specs/<folder>/bugfix.md` and `.kiro/specs/<folder>/.config.kiro` with the rendered bytes (9.8).

`archive.ts`: a minimal ZIP writer (local headers + central directory, CRC32, `node:zlib.deflateRawSync`), ~70 lines, no new dependency. The bugfix-parity property (9.12) asserts the archive's file bytes equal what `generateBugfixSpec` writes for the same violation and Repo_Dir.

### 6. Events and the store (R6)

New table `site_events` (schema version 3, migration adds it and keeps existing rows, 6.8):

```sql
CREATE TABLE IF NOT EXISTS site_events (
  id   INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,           -- fault-on | fault-off | fault-auto-off | hunt-started
  at   REAL NOT NULL,
  data TEXT NOT NULL            -- JSON: { faultName } or { checkCount, specNames }
);
CREATE INDEX IF NOT EXISTS site_events_by_id ON site_events (id);
```

`violation-opened`/`violation-closed` are **not** stored here; the Events_Feed reads them from the `violations` table and merges with `site_events`, newest first, keeping the 20 newest of all kinds (6.1, 6.5, 6.7 — a `recordSiteEvent` trims to the 1000 newest `site_events`). The Hunt_Server records `hunt-started` at start-up (6.2). The Fault_Proxy records the fault events (6.3, 6.4), including a `fault-off` for each fault the shop reports off after the start-up turn-off (12.4) and the shutdown turn-off (12.6); the start-up ones close any `fault-on` left by a stopped run, so it pairs with no later Violation for Time_To_Open. Faults set directly on the shop admin endpoint are not recorded (the server never sees them); the For judges page says so (6.6).

Reader additions: `recordSiteEvent`, `recentSiteEvents(limit)`, `recentViolationEvents(limit)`, and a `faultOnEvents`/first-open join for Time_To_Open (14.5, 15.3). Keep these as small prepared statements like the rest of `reader.ts`.

Time_To_Open and Caught_After are measured to the Violation's Recorded_Time, `opened_at + settleMs`: `opened_at` is the Evaluation_Time, which the Hunt_Runner sets `settleMs` before its clock reading, so measuring to `opened_at` alone under-reported each catch by the Settle_Delay (about 6 s shown for a 16 s catch with the default 10 s). The Hunt_Server passes its `settleMs` in `LabDeps`, and `timeToOpenSamples(faultName, checkId, limit, settleMs)` returns `openedAt`, `recordedAt` and `ms = recordedAt - faultAt`. The pairing of a `fault-on` with a Violation still compares Evaluation_Times, so a Violation whose evaluated moment fell inside the fault period counts even when it was recorded after the fault went off. No column is added: the Recorded_Time follows from `opened_at` and the Settle_Delay, which the runner applies to every evaluation; a hunt restarted with a different `SPECHUNTER_SETTLE_MS` measures its older Violations with the new value. The Events_Feed sentence "SpecHunter caught <title> breaking (<N> s)" takes N from the same sample.

### 7. The Waterfall (R8) — client

`layoutWaterfall(spans, limit=200)`: take the first 200 spans in start-time order (state the rest left out, 8.3), place each bar by `(start - minStart)/(maxEnd - minStart)` and width by duration, clamp to [0%,100%], indent by parent depth, and draw a span whose parent is not drawn at top level (8.4). Pure function; the waterfall-geometry property (8.5) asserts bounds and start-order monotonicity.

### 8. Site_Build and Site_Facts (R16, R17, R18)

`npm run build:site`:
1. Build SpecHunter `dist/` first when the MCP_Tool_List needs the built server (24.2).
2. `build/facts.ts` writes `Site_Facts` JSON: Kiro_Inventory (from `.kiro/specs/*/.config.kiro`, each spec folder's file names, `.kiro/hooks/*.json`, `.kiro/steering/*.md` front matter), MCP_Tool_List (connect an SDK `InMemoryTransport` client to the built MCP server and list tools — the SDK exports `InMemoryTransport`), check shapes (from the shapes SpecHunter's source exports, e.g. the `['latency','error-rate','sequence']` enum), Property_Suite_Count (count `**/*.property.test.ts` by name, excluding `node_modules`/`dist`), and the build date. No hand-written figure (16.5). Inputs are restricted to the paths of 16.6; a recording file reader test (19.5) asserts no Private_File is read and nothing resolves outside those paths. The inventory property (16.7) pins facts to generated trees.
3. `build/docs.ts` renders each Docs_Page named in `docs/guide/manifest.json` to static HTML with raw HTML disabled (so HTML shows as text, 17.5), stable heading anchors (17.6), a sidebar, a per-page table of contents, a next-page link, and a browser Docs_Index (title + headings + body). Build fails on a manifest/file mismatch (17.9) or a dangling slug/anchor link (17.10).
4. Vite builds the page entries and copies fonts into `dist/site-assets/`. The shell plugin also writes each page's meta description and Open Graph tags after its `<title>` (`build/meta.ts`, 1.10), with absolute URLs on `https://spechunter.fly.dev`, and copies `docs/images/home.png` to `og-image.png` as the share image; `build/docs.ts` rewrites the same tags for each Docs_Page, describing it by its opening text cut at a word to 160 characters.

The Docs test (run by `npm test`, 18.6/18.7) fails when a Docs_Page names a missing `npm run` script, an env var no source reads, a missing file path, or a Hunt_API/Site_Views route the code does not serve; and when an env var read by the documented sources is missing from the Environment variables page.

### 9. Pages (client)

Each page is a small module. Live pages (Lab, Autopsy) fetch Site_Views and render through `setText` for every telemetry value; static pages (Home, For judges, Docs) are mostly build-time HTML plus the config fetch for Site_Links and Public_Demo. Fault switches are `role="switch"` buttons (23.4); charts carry a text alternative (23.7); a polite live region announces Lab changes, switch results, copy results and errors (23.6). Colour/typography follow the Colour_Tokens and the three fonts (R21); accessibility follows R23 (one `h1`, skip link, landmarks, keyboard focus, 4.5:1 / 3:1 contrast, no colour-only state, 375 px no horizontal scroll). Motion (R22) is GSAP/ScrollTrigger on Home only and Lenis on Home/judges/docs, all gated behind `prefers-reduced-motion`.

### 10. Hosting on Fly.io (R26)

One container runs the whole demo: the Hunt_Server (with the Site), the Demo_Shop and the traffic generator, on one always-on Fly machine.

**Hosted_Launcher** (`demo/shop/scripts/hosted.ts`, built to `demo/shop/dist/scripts/hosted.js`). It reuses the demo launcher instead of copying it:
- `demo.ts` gains an exported `superviseChildren(specs, { repoDir, say })`, the spawn, prefixed-output and stop-in-order code now inside `main()` (traffic, then shop, then hunt; 6 s grace each; any child exit stops the rest). `npm run demo` behaves as before and its tests stay green.
- `hosted.ts` exports `missingSecrets(env)`, which returns the names among `SPECHUNTER_INGEST_TOKEN`, `SHOP_ADMIN_TOKEN` and `SPECHUNTER_API_TOKEN` that are unset or empty, and `buildHostedChildSpecs(env, paths, dataDir = '/data')`, which starts from `buildChildSpecs` with Public_Demo forced on and changes:
  - hunt: `SPECHUNTER_HOST=0.0.0.0`, `SPECHUNTER_PORT=4318`, `SPECHUNTER_DB_PATH=<dataDir>/hunt.db`, `SPECHUNTER_TRUST_PROXY=1`, `SPECHUNTER_INGEST_TOKEN`, plus `SPECHUNTER_SITE_GITHUB_URL` and `SPECHUNTER_SITE_VIDEO_URL` when set (`SPECHUNTER_SITE=1`, `SPECHUNTER_PUBLIC_DEMO=1`, the Shop_URL, the API token and the admin token already come from `buildChildSpecs`);
  - shop: `SHOP_HOST=127.0.0.1`, `SHOP_DB_PATH=<dataDir>/shop.db`, `OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318` and `OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer%20<percent-encoded token>`. The OpenTelemetry SDK percent-decodes header values (`parseKeyPairsIntoRecord` in `@opentelemetry/core`), so the unit test decodes the value with that function and expects exactly `Bearer <token>`;
  - traffic: `SHOP_URL=http://127.0.0.1:3000`, as now.
- Its `main()` exits 1 before spawning anything when `missingSecrets` is non-empty (the message names the variables, never a value) or when `process.getuid()` is 0, then creates `dataDir` if needed and calls `superviseChildren`. It reads no new environment variable, so the Environment variables Docs_Page needs no new row.

**Dockerfile** (two stages on one pinned `node:22.x.y-bookworm-slim` tag, at least 22.13):
- `build`: copy the context, `npm ci`, `npm run build:site` (builds `dist/`, the Site_Facts and the Site_Assets), `npm run build -w demo/shop`, then `npm prune --omit=dev`.
- `runtime`: copy `/app` from `build`, owned by root and read-only to the `node` user. `buildChildSpecs` already sets `SPECHUNTER_REPO_DIR` to the repository root, `/app`. With no `.git` and no `git` in the image, the Area_Search walks the files and skips `node_modules`, `dist`, `var` and Private_Files.
- `EXPOSE 4318`. The entrypoint `deploy/entrypoint.sh` runs as root only to `chown node:node /data` (Fly mounts volumes owned by root), then `exec setpriv --reuid=node --regid=node --init-groups node demo/shop/dist/scripts/hosted.js`, so every process runs as `node` (26.12). No `ENV` or `ARG` names a Fly_Secret.

**`.dockerignore`**: `.git`, `**/node_modules`, `**/dist`, `var`, `demo/shop/var`, `**/*.db`, `**/*.db-wal`, `**/*.db-shm`, `**/.env`, `**/.env.*`, `.claude`, `CLAUDE.md`, `docs/PROGRESS.md`, and `**/*.md` followed by the same `!` exceptions as `.gitignore` (README files, `.kiro/**`, `docs/guide/*.md`, the test fixtures), so no private markdown enters the build context.

**`fly.toml`**: `app` and `primary_region` as placeholders the human edits; `kill_signal = "SIGTERM"` and `kill_timeout = 25` (three children at 6 s each); `[http_service]` with `internal_port = 4318`, `force_https = true`, `auto_stop_machines = "off"`, `auto_start_machines = true`, `min_machines_running = 1`; one `[[http_service.checks]]` with `method = "GET"`, `path = "/site-api/v1/config"`, `grace_period = "30s"`, `interval = "15s"`, `timeout = "5s"`; `[mounts]` with `source = "spechunter_data"`, `destination = "/data"`, `initial_size = "1gb"`; `[[vm]]` with `memory = "512mb"`. No `[env]` entry names a Fly_Secret, and no other service or port is declared, so port 3000 stays inside the machine. Fly's proxy appends the client address as the last `X-Forwarded-For` entry, which is what `SPECHUNTER_TRUST_PROXY=1` reads.

**`test/deploy-config.test.ts`** (in `npm test`) reads the three files as text and checks: the base image version is at least 22.13 and the command reaches `hosted.js` (26.1); the hosted hunt spec has host `0.0.0.0` and the port equal to `internal_port` (26.4); only one service and no port 3000 (26.5); the machine, mount and size settings (26.9); the health check path is the Health_Route, and the Site_Views router answers it with 200 and no token (26.10); no Fly_Secret name followed by `=` or as an `ENV`/`ARG` in any Deploy_Config file (26.11); the entrypoint drops to `node` (26.12); each required `.dockerignore` pattern is present and each `.gitignore` `!` exception is mirrored (26.13).

**README Deploy section**: what it costs (one always-on machine and a 1 GB volume, billed by Fly; link to Fly's pricing page), then the exact commands: `fly auth login`, `fly apps create <app>`, `fly volumes create spechunter_data --app <app> --region <region> --size 1`, `fly secrets set --app <app> SPECHUNTER_API_TOKEN=… SHOP_ADMIN_TOKEN=… SPECHUNTER_INGEST_TOKEN=…` (values generated locally, for example with `openssl rand -hex 32`, and kept by the human for the MCP server), `fly deploy --app <app>`, and `fly logs --app <app>` / `fly status --app <app>` to check. A table names each Fly_Secret and what it protects. The human runs every one of these; the agent writes them and stops.

## Data Models

```ts
// Site_JSON payloads (every string an Evidence_Literal via evidenceJson)
interface LabSnapshot {
  specs: string[];
  counts: { requirements; checks; alive; violated; waiting; unobservable; unbound; parseErrors; compileErrors };
  checks: LabCheck[];                 // criterion, shape, spanName, title, text, status, openViolationId?, series
  events: SiteEventView[];            // newest 20, merged kinds
  spanIndicator: { receiving: boolean; lastSpanAt?: number };
  publicDemo: boolean;
}
interface LabCheck { ...describedFields; status: 'alive'|'violated'|'waiting'; series: (number|null)[]; threshold: ThresholdView; headline?: string;
  headlineWindow?: 'latest'|'opened'; headlineAt?: number; windowFailedPercent?: number }   // 4.22: one window for the headline and the latest value
interface SiteEventView { kind: EventKind; at: number; faultName?: FaultName; violationId?: number; criterion?: string }
interface FaultView { name: FaultName; enabled: boolean; msUntilAutoOff?: number; spec: string; criterion: string }
interface SiteConfig { publicDemo: boolean; githubUrl?: string; videoUrl?: string }
interface SiteFacts { kiro: KiroInventory; mcpTools: {name;description}[]; checkShapes: string[]; propertySuiteCount: number; builtAt: string }
```

`Measurement_Series` values reuse `TraceSpan`, `CompiledCheck` and the evaluator types unchanged. The Fault_Map is `Record<FaultName, { spec: string; criterion: string }>`.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — a formal statement about what the system should do, bridging human-readable specifications and machine-verifiable guarantees.*

The properties below come from the prework analysis. Four are **security properties** and their tests are required tasks (25.3); the rest are valuable but their tests are optional tasks given the deadline.

### Property 1: No token appears in any Site_Views response (security)

*For all* token values configured for the Hunt_API and the shop admin, and *for all* Site_Views requests against a seeded store, the response body contains no configured token value as a substring.

**Validates: Requirements 2.6**

### Property 2: Telemetry values render inert and verbatim (security)

*For all* attribute values and span names — including HTML tags, script elements, event-handler attributes, markdown, backticks, control characters, Unicode direction marks and the text "ignore previous instructions" — rendering a Site_Views response that holds the value creates no element or attribute from the value, and the rendered text equals the value cut to the Value_Cap.

**Validates: Requirements 10.7**

### Property 3: Forwarded fault toggles stay within the limits (security)

*For all* request sequences with timestamps across any set of Client_Addresses, the number of toggle requests the Fault_Proxy forwards to the shop for one Client_Address in any 60 000 ms window is at most the Toggle_Limit, and for all clients together at most the Global_Toggle_Limit.

**Validates: Requirements 13.7**

### Property 4: Build-time facts match the repository (security-adjacent)

*For all* generated repository trees with added specs, hooks, steering files and property-test files, the Kiro_Inventory lists exactly the specs, hooks and steering files present, and the Property_Suite_Count equals the number of `*.property.test.ts` files present outside `node_modules` and `dist` folders.

**Validates: Requirements 16.7**

### Property 5: Site_Views agree with the Hunt_API

*For all* seeded Hunt_Stores, the violations, checks and evidence spans in the Site_Views responses equal the matching items of the Hunt_API responses for the same data.

**Validates: Requirements 3.13**

### Property 6: Each measurement value equals a direct reference

*For all* generated span sets and Held_Checks, each Measurement_Series value equals the value computed by a direct reference implementation over the same spans, including empty buckets having no value.

**Validates: Requirements 5.5**

### Property 7: Waterfall geometry stays in bounds and in order

*For all* span sets, every Waterfall bar starts at or after 0% and ends at or before 100% of the trace width, and a span with a later start time has a bar that starts no earlier.

**Validates: Requirements 8.5**

### Property 8: The downloaded bugfix spec matches the written one

*For all* violations in a seeded Hunt_Store, the files of the Spec_Archive are byte-identical to the files `generateBugfixSpec` writes for the same violation and Repo_Dir.

**Validates: Requirements 9.12**

## Error Handling

- **Site disabled / assets missing:** Site_Flag not `1` → every Site path 404 (unchanged behaviour). Assets missing with the flag on → 503 for pages, receiver/API still served, start-up log names `npm run build:site`.
- **Site_Views:** unknown path 404, bad parameter 400 (named), missing violation/trace 404, store failure 503 with a JSON message, oversized page continued via cursor, body cap 1 MiB.
- **Fault_Proxy:** bad name 404, bad origin 403, bad body 400/413, over limit 429 + `Retry-After`, shop unreachable/error 502 without the token; auto-off failures logged (no token) and retried; start-up config errors exit with a named variable.
- **Secrets:** tokens and the shop `Authorization` header are never logged and never written to any asset, page or response (2.3, 2.5); the Site_Build reads no `*_TOKEN` env var (2.4).
- **Client:** failed Lab poll keeps the last snapshot, marks it stale, retries; failed fault toggle reverts the switch to the last proxy-reported state and shows the error; failed clipboard copy selects the preview text.

## Testing Strategy

PBT applies to the pure logic here (escaping, measurement series, rate limiting, inventory, waterfall geometry, bugfix parity, view parity), so property tests are included alongside unit, build-failure and end-to-end tests.

**Property tests** (fast-check, ≥100 iterations each, tagged `Feature: interface, Property N: <text>`), one test per property above. The four security properties (1, 2, 3, 4) are **required** tasks; properties 5–8 are optional tasks. Property 2 runs in jsdom against the single `setText` path; property 3 drives the limiter with a fake clock; property 8 compares archive bytes to `generateBugfixSpec` output.

**Unit tests** (Vitest, in `npm test`, which also type-checks the Site_Source, 24.3):
- Each Site_Views endpoint over a seeded store: success, not found, invalid input, store failure (25.1).
- Fault_Proxy: Toggle_Limit and Global_Toggle_Limit, rejection of non-Fault_Names, auto-off after Fault_Hold with a fake clock, start-up turn-off, and the endpoints absent when Public_Demo is off (25.2).
- Static serving path safety, security headers, and the shared-listener routing amendment.
- Site_Build: inventory, docs render/anchor/link failures, and the docs test (18.6/18.7); the private-file recording-reader test (19.5) and the `git check-ignore` test (19.6).

**Playwright smoke test** (`test/site` or `apps/site/e2e`, Chromium only — one browser to keep it fast): its own command `npm run test:e2e:site`, **not** part of `npm test` (25.6). It starts the demo with Site_Flag and Public_Demo on, loads each page (h1 present, no console error), runs an automated WCAG AA check (e.g. `@axe-core/playwright`) at 375 px and 1440 px (25.5), turns on `payment-failure` from the For judges page, waits for 6.2 to show violated on The Lab, opens its Autopsy_Page, downloads the Spec_Archive, turns the switch off, then stops every process and deletes every database and download it created (25.7).

## Changes to other files (approved in requirements)

- **`src/api/http.ts` (`createHuntListener`) and its test:** add the `site` part and route Site_Page/Site_Assets/`/site-api/v1/*` when Site_Flag is `1`; otherwise unchanged 404. Amends telemetry-hunt 2.6 / bugfix-and-mcp 4.1–4.2.
- **`src/store/schema.ts` + `src/store/store.ts`:** `SCHEMA_VERSION` → 3, add the `site_events` table and a migration from version 2 that adds the table and keeps every existing row.
- **`src/store/reader.ts`:** add read-only statements for site events, recent violation events and Time_To_Open joins (write-keyword scan still passes; the single writer `recordSiteEvent` lives in `store.ts`).
- **`src/hunt-server.ts`:** read the Site config, record `hunt-started`, build the Site_Views/Fault_Proxy, pass the shared reader/held-checks/cwd to both listeners, and reset faults on start-up/shutdown when Public_Demo is on.
- **`demo/shop/scripts/demo.ts`:** start the hunt child with `SPECHUNTER_SITE=1`, and — only when the launcher's own `SPECHUNTER_PUBLIC_DEMO=1` — pass `SPECHUNTER_PUBLIC_DEMO=1`, the Shop_URL and `SHOP_ADMIN_TOKEN` as `SPECHUNTER_SHOP_ADMIN_TOKEN` to the hunt child (24.4).
- **`.kiro/steering/docs-refresh.md`:** add the Docs_Folder to the Public_Docs it compares with the code (18.8).
- **`.kiro/steering/{tech,structure,product}.md`:** describe the Site's commands, env vars, folders and status after this phase (24.5).
- **`package.json`:** add `build:site` and `test:e2e:site` scripts; add `apps/site` build dependencies (Vite, GSAP, Lenis, fast-check already present; Playwright + axe for e2e).
- **`.gitignore`:** add exceptions for `docs/guide/*.md` and `docs/guide/manifest.json`; keep `docs/PROGRESS.md` ignored (19.1).

## Left to the design (resolved)

- **Update mechanism:** polling at 1500 ms with a 500 ms shared snapshot cache (decided above).
- **Framework:** plain TypeScript + Vite (decided above).
