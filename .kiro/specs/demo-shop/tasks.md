# Implementation Plan: Demo Shop

## Overview

The plan sets up `demo/shop` as an npm workspace first, then builds the catalog from the Pinned_Snapshot and stops for the human to approve the 50 products. Next it locks the hunted spec with the Bindings_File and the spec test, before any shop code exists. The shop follows from the inside out: database, Fault_State, catalog repository, simulators, telemetry, admin endpoint, pages, router and checkout, then the binding contract test and the shop entry point. After that come the Traffic_Generator, the demo launcher and README, the E2E_Test, and the steering updates. Every task or sub-task that produces tested work ends with one focused local commit once its tests pass, staging its files by name, with a message saying what it does and no AI attribution. Nothing is pushed without the human's yes. No `.env` file or token is committed, and `SHOP_ADMIN_TOKEN` is never printed.

## Tasks

- [x] 1. Set up the demo/shop workspace
  - Root `package.json`: add `"workspaces": ["demo/shop"]`; extend `npm test` so it also type-checks the shop (`tsc -p demo/shop/tsconfig.json --noEmit`) and runs the shop's unit and property tests in `demo/shop/test/`; make sure the root Vitest run excludes `demo/shop/e2e/`
  - `demo/shop/package.json` (`"type": "module"`, `build`, `start`, `traffic` and `build:catalog` scripts) and `demo/shop/tsconfig.json` (strict, output to `demo/shop/dist/`)
  - Shop dependencies at the versions in design.md "Dependencies": `@opentelemetry/api` 1.10.0, `@opentelemetry/sdk-trace` 3.1.1, `@opentelemetry/resources` 3.1.1, `@opentelemetry/context-async-hooks` 3.1.1, `@opentelemetry/exporter-trace-otlp-proto` 0.301.2; dev dependencies `hyparquet` 1.33.2 and `hyparquet-compressors` 1.1.3; none of them in SpecHunter's own `dependencies`
  - `.gitignore`: add `!demo/shop/README.md` and `demo/shop/var/`; confirm with `git check-ignore -v` that `demo/shop/README.md` is not ignored and `demo/shop/var/shop.db` is
  - Add a trivial test in `demo/shop/test/` so the new wiring is exercised; confirm `npm test` passes
  - Commit: "Demo shop: workspace and dependencies"
  - _Requirements: 5.1_

- [x] 2. Build the catalog from the Pinned_Snapshot
  - [x] 2.1 Implement `buildCatalog` in `demo/shop/src/catalog-build.ts`
    - `PriceRecord` and `CatalogProduct` types and the seven rules of design.md component 1, in order: keep unbranded `en:` EUR records with a positive price and `KILOGRAM` or `UNIT`; drop every record whose `categoryTag` is on the `exclude` option, before grouping and ranking, so the next-ranked category fills the freed place; most common unit per category, ties to `KILOGRAM`; per-record price is `priceWithoutDiscount` when finite and above 0, else `price`; median in cents with `Math.round(median * 100)`; record count and date range over the records behind the median; drop categories under `minRecords`, sort by `recordCount` descending then `id`, keep `size`; name from the slug
    - Export `EXCLUDED_CATEGORIES = [{ tag: 'en:allium-neapolitanum', reason: 'likely mis-tagged garlic' }] as const` from this module
    - Pure: no `node:*` imports, no clock
    - _Requirements: 2.2, 2.3, 2.4, 2.5, 2.13_

  - [x] 2.2 Write property test for the catalog median
    - **Property 1: The catalog is exactly the median of the right records**
    - **Validates: Requirements 2.2, 2.3, 2.4, 2.5**
    - File: `demo/shop/test/catalog-build.property.test.ts`; records mixing barcodes, non-`en:` tags, other currencies, zero and negative prices, discounts, and both units with ties; at least 100 runs; tag `// Feature: demo-shop, Property 1: ...`
    - Commit with 2.1 once green: "Demo shop: catalog builder core"

  - [x] 2.3 Write property test for record order
    - **Property 2: The catalog does not depend on record order**
    - **Validates: Requirements 2.4, 2.5**
    - File: `demo/shop/test/catalog-build.property.test.ts`; at least 100 runs; tagged
    - Commit: "Demo shop: catalog order property"

  - [x] 2.4 Write property test for excluded categories
    - **Property 10: Excluded categories never appear**
    - **Validates: Requirements 2.13**
    - File: `demo/shop/test/catalog-build.property.test.ts`; the generator sometimes puts excluded tags among the records, including categories that would rank in the top positions by record count, and generates exclusion lists both with and without tags present in the records; assert no product id comes from an excluded tag and the result equals `buildCatalog` on the records with excluded categories removed beforehand and an empty `exclude`; at least 100 runs; tagged
    - Commit: "Demo shop: catalog exclusion property"

  - [x] 2.5 Implement the builder script and NOTICE
    - `demo/shop/scripts/build-catalog.ts`: download `prices.parquet` by the pinned revision URL into `demo/shop/var/cache/` (reuse a cached file), check its SHA-256 against `7090383c19fb274a99de160d5d2cbf65777fc84705407cd6fb78d5113fb9a8cc` before parsing, and on a mismatch exit non-zero and write no seed file
    - Read only the seven columns named in design.md with `hyparquet`, call `buildCatalog` with `size` 50, `minRecords` 20 and `exclude: EXCLUDED_CATEGORIES`, and write `demo/shop/data/catalog.json` with the `source` block from design.md, including `source.excludedCategories` written from `EXCLUDED_CATEGORIES` with each tag and reason
    - Split the digest check into a small exported function and unit-test it in `demo/shop/test/build-catalog.test.ts`: a matching file passes, a changed byte stops the build and leaves no seed file
    - `demo/shop/data/NOTICE.txt`: the seed file is a derivative database of Open Prices made available under ODbL 1.0, the Attribution_Text, and a link to the licence
    - Commit: "Demo shop: catalog builder script and ODbL notice"
    - _Requirements: 2.2, 2.6, 2.7, 2.14_

  - [x] 2.6 Run the builder and get the catalog approved
    - Run `npm run build:catalog -w demo/shop` to write `demo/shop/data/catalog.json`
    - A throwaway preview on 2026-11-27 listed 50 product names. Compare the builder's output with that list and report every difference (added, missing or reordered names) together with the reason where it is known, such as the switch to `price_without_discount`
    - The comparison must show that "Allium neapolitanum" is gone, that categories 1-44 and 46-50 of the preview are unchanged, and name the category that took the freed place with its price in EUR, unit, record count and date range; report any other difference separately
    - STOP: show the human all 50 products with name, price in EUR, unit, record count and date range, and wait for their explicit approval
    - Only after the approval, commit `catalog.json`: "Demo shop: catalog seed from Open Prices"
    - _Requirements: 2.2, 2.3, 2.4, 2.5, 2.13_

- [x] 3. Lock the hunted spec
  - [x] 3.1 Write the Bindings_File and the spec test
    - `demo/shop/bindings.json` exactly as in design.md component 10
    - `test/demo-shop-spec.test.ts`: compile `.kiro/specs/demo-shop/requirements.md` with the Bindings_File and assert exactly three checks (latency on criterion `6.1`, error rate on `6.2`, sequence on `6.3`, found by `metadata.criterionNumber`), every other criterion unobservable, 0 unbound, 0 parse errors and 0 compile errors
    - Confirm `test/dogfood.test.ts` still parses the file with no parse errors
    - Commit: "Demo shop: bindings and hunted spec test"
    - _Requirements: 9.1, 9.2, 9.3_

- [x] 4. Checkpoint - Catalog and hunted spec locked
  - Run `npm test`; all tests pass
  - Ask the human whether to push the commits so far to the private `origin` as a backup (it uploads the workspace setup, catalog builder, approved seed file and bindings; no cost). Push only on a yes
  - Ensure all tests pass, ask the user if questions arise.

- [x] 5. Implement the shop's data and fault layers
  - [x] 5.1 Implement the Shop_Database in `demo/shop/src/db.ts`
    - `openShopDatabase(path, seedPath)`: WAL mode, the three tables from design.md component 2, seed `products` from the seed file in one transaction only when the table is empty, `INSERT OR IGNORE` the three `fault_state` rows as off; prepared `?` statements only; a missing or invalid seed file on an empty database throws an error naming the file
    - Unit tests in `demo/shop/test/db.test.ts`: empty database is seeded; a database that already holds products keeps its rows; orders table has no card column
    - Commit: "Demo shop: SQLite database and seed"
    - _Requirements: 2.1, 2.9, 2.11, 3.8_

  - [x] 5.2 Implement the Fault_State store in `demo/shop/src/faults.ts`
    - `FaultName`, `FaultState`, `FaultReader`, `FaultStore`; `openFaultStore(db)` loads the stored rows; `set` writes the row and only then replaces the in-memory state
    - _Requirements: 7.10, 7.11, 7.12_

  - [x] 5.3 Implement the catalog repository in `demo/shop/src/catalog.ts`
    - `createCatalog(db, faults, sleep)` with `get`, `list` and `search`, each in a `catalog.query` span with `db.system.name = sqlite` and `db.operation.name = SELECT`; while `slow-db` is on, `await sleep(2500)` inside the span before querying; search with `instr(lower(name), lower(?))`; reads the database on every call
    - Unit tests in `demo/shop/test/catalog.test.ts` with an injected `sleep`: search ignores case and treats `%` and `_` literally; `slow-db` calls `sleep(2500)` on each query and not when off
    - Commit with 5.2: "Demo shop: fault state and catalog repository"
    - _Requirements: 1.3, 2.10, 2.11, 7.1_

  - [x] 5.4 Implement the Payment_Simulator and Email_Simulator
    - `demo/shop/src/payment.ts`: `DECLINING_TEST_CARDS`, `authorize` declines exactly those numbers after removing spaces, `charge` fails every charge while `payment-failure` is on; `payment.authorize` and `payment.charge` spans with the attributes in design.md component 4; 20-60 ms delay; no card number in any span, log or row
    - `demo/shop/src/email.ts`: `sendOrderConfirmation` in an `email.send` span with `order.id` and `email.template`, logging the order id; `scheduleConfirmation(orderId, parentContext)` waits 200-2000 ms, skips and logs while `skip-email` is on, and catches and logs errors
    - Unit tests in `demo/shop/test/payment.test.ts` and `demo/shop/test/email.test.ts` with an `InMemorySpanExporter`: decline list, failing charge has status ERROR, skip-email records no span, a throwing sender is logged
    - Commit: "Demo shop: payment and email simulators"
    - _Requirements: 3.7, 3.8, 4.2, 4.3, 5.4, 5.5, 7.2, 7.3_

  - [x] 5.5 Write property test for fault state persistence
    - **Property 5: Fault state survives restarts**
    - **Validates: Requirements 7.9, 7.10, 7.11**
    - File: `demo/shop/test/faults.property.test.ts`; drive the admin handler from task 6.1 with valid and invalid requests over a temp-file database, reopen it, and compare with the last successful response; at least 100 runs; tagged
    - Commit: "Demo shop: fault state persistence property"

- [x] 6. Implement the HTTP side of the shop
  - [x] 6.1 Implement telemetry and the admin endpoint
    - `demo/shop/src/telemetry.ts`: `startTelemetry()` as in design.md component 9; `new OTLPTraceExporter()` with no options; accept an injected span processor so tests can use an `InMemorySpanExporter`
    - `demo/shop/src/admin.ts`: the table in design.md component 7; `isAuthorized(header, token)` compares SHA-256 digests with `crypto.timingSafeEqual`; authorization before reading the body; 1 KiB body limit; the token is never logged
    - _Requirements: 5.1, 5.8, 7.5, 7.6, 7.7, 7.8, 7.9, 7.13_

  - [x] 6.2 Write property test for admin authorization
    - **Property 4: The admin endpoint accepts exactly the bearer token**
    - **Validates: Requirements 7.5, 7.7, 7.8**
    - File: `demo/shop/test/admin.property.test.ts`; headers near the token (prefix, suffix, case, extra spaces, other schemes); at least 100 runs; tagged
    - Commit with 6.1: "Demo shop: telemetry and admin endpoint"

  - [x] 6.3 Implement the pages in `demo/shop/src/pages.ts`
    - `escapeHtml` for `& < > " '`; home, product, search, order, declined, payment-failed, error pages as plain HTML5 with no CSS; product price as `1.99 EUR for 1 kg` or `for 1 item` with the record count and date range line; order page with id, product, Sold_Quantity and amount; Attribution_Text footer with both links on every page
    - _Requirements: 1.1, 1.4, 1.5, 1.7, 1.8, 2.8_

  - [x] 6.4 Write property test for escaping
    - **Property 3: Pages escape every value**
    - **Validates: Requirements 1.7**
    - File: `demo/shop/test/pages.property.test.ts`; values full of `<`, `>`, `&`, quotes and attribute fragments; parse the page text and check the value appears verbatim and no tag or attribute came from it; at least 100 runs; tagged
    - Commit with 6.3: "Demo shop: HTML pages"

  - [x] 6.5 Implement the router and checkout in `demo/shop/src/server.ts`
    - `createShopServer(deps)`: SERVER span per request named `<METHOD> <route template>` with `http.request.method`, `http.route` and `http.response.status_code`, ending on the response's `finish` event, ERROR on 5xx; 404 for unknown paths, 405 for a wrong method
    - `POST /checkout`: form body up to 4 KiB, 400 for a missing product or a card number that is not 12-19 digits; authorize `priceCents` (the Sold_Quantity price), 402 on decline with no charge span; charge, 502 on failure; place the order with `crypto.randomUUID()`, quantity label `1 kg` or `1 item` and the amount charged in an `order.place` span with `order.id`; 303 to `/orders/{id}`; `scheduleConfirmation` from the response's `finish` event
    - Unit tests in `demo/shop/test/server.test.ts` on port 0 with an in-memory database, `InMemorySpanExporter` and injected `sleep`: every route's status and content (1.1-1.6); 402, 502 and 400 place no order (3.4-3.6); no card number in spans or the database (3.8); the email span starts after the checkout response (4.1); each fault's effect, with the other two paths untouched (7.1-7.4, 7.14); a fault change applies to the next request (7.12)
    - Commit: "Demo shop: router and checkout"
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.8, 4.1, 5.2, 5.3, 5.4, 5.6, 5.7, 7.1, 7.2, 7.3, 7.4, 7.12, 7.14_

  - [x] 6.6 Write the binding contract property test
    - **Property 6: Every binding has a span (binding contract)**
    - **Validates: Requirements 5.2, 5.4, 5.6, 5.11**
    - File: `demo/shop/test/bindings.property.test.ts`; for one product page view, one search and one completed checkout against the shop on port 0, every binding in `demo/shop/bindings.json` matches at least one recorded span using SpecHunter's `matchesBinding` from `src/evaluator/reference.ts` (tests may import SpecHunter; the shop may not); vary the product and card number with fast-check; at least 100 runs; tagged
    - Commit: "Demo shop: binding contract test"

  - [x] 6.7 Implement the shop entry point in `demo/shop/src/main.ts` and `demo/shop/src/config.ts`
    - `readShopConfig(env)` (pure): `SHOP_PORT`, `SHOP_HOST`, `SHOP_DB_PATH` (default `demo/shop/var/shop.db`), `SHOP_ADMIN_TOKEN`; an invalid value is an error naming the variable
    - `main`: start telemetry, open the database and fault store, listen, log `shop listening on <host>:<port>` and `admin token: set` or `admin token: not set`, never the value; on SIGTERM or SIGINT stop listening, flush spans, close the database
    - Unit tests in `demo/shop/test/config.test.ts`: defaults, `SHOP_DB_PATH` override, bad port; a shop started with an unreachable `OTEL_EXPORTER_OTLP_ENDPOINT` still serves a product page; a capturing logger never sees the admin token
    - Commit: "Demo shop: entry point and config"
    - _Requirements: 2.12, 5.8, 5.10, 7.13_

- [x] 7. Checkpoint - Shop complete
  - Run `npm test`; all tests pass, including `test/demo-shop-spec.test.ts` and `test/dogfood.test.ts`
  - Ask the human whether to push the shop commits to the private `origin` as a backup (it uploads the shop source and tests; no cost). Push only on a yes
  - Ensure all tests pass, ask the user if questions arise.

- [x] 8. Implement the Traffic_Generator
  - [x] 8.1 Implement the schedule and declines in `demo/shop/src/traffic/schedule.ts`
    - Seeded `Rng`; `slotStarts(rng, intervalMs, fromMs, toMs)` with ±30% jitter; the decline rule `floor((k + phase) × share) > floor((k − 1 + phase) × share)` with `phase` drawn once in `[0, 1/share)`
    - _Requirements: 8.3, 8.4_

  - [x] 8.2 Write property test for evenly spread declines
    - **Property 9: Declines are evenly spread**
    - **Validates: Requirements 8.3**
    - File: `demo/shop/test/traffic/schedule.property.test.ts`; at least 100 runs; tagged
    - Commit with 8.1: "Traffic generator: schedule and declines"

  - [x] 8.3 Implement session plans in `demo/shop/src/traffic/session.ts`
    - `planSession(rng, kind, products, config)`: buyers open 1-3 product pages, search with probability 0.3 and check out; browsers open 1-4 product pages and search with probability 0.6; pauses uniform in 300-1500 ms; search terms are words from product names; only the five shop routes
    - _Requirements: 8.2, 8.6_

  - [x] 8.4 Write property test for session plans
    - **Property 8: Session plans stay on the shop's public routes**
    - **Validates: Requirements 8.2, 8.6**
    - File: `demo/shop/test/traffic/session.property.test.ts`; at least 100 runs; tagged
    - Commit with 8.3: "Traffic generator: session plans"

  - [x] 8.5 Implement `chargeTimes` in `demo/shop/src/traffic/schedule.ts`
    - For each non-declined buyer: slot start with jitter, plus the planned pauses before checkout, plus 250 ms per request before the charge, using the same RNG draws as `planSession`
    - _Requirements: 8.4, 8.5_

  - [x] 8.6 Write property test for charges per window
    - **Property 7: Every 30 seconds holds enough charges**
    - **Validates: Requirements 8.3, 8.4, 8.5**
    - File: `demo/shop/test/traffic/schedule.property.test.ts`; default settings, any seed, any 30-second window inside the schedule holds at least 20 charges; at least 100 runs; tagged
    - Commit with 8.5: "Traffic generator: charge times"

  - [x] 8.7 Implement the generator entry point in `demo/shop/src/traffic/main.ts`
    - Config `SHOP_URL`, `TRAFFIC_CHECKOUTS_PER_MINUTE`, `TRAFFIC_BROWSERS_PER_MINUTE`, `TRAFFIC_DECLINE_SHARE`, `TRAFFIC_MAX_IN_FLIGHT`, each validated with a message naming the variable
    - Read products from `GET /`, retrying every 2 seconds; start each session on its slot without waiting; skip and log a slot when the in-flight cap is reached; 10-second request timeout; log failures and continue; never call `/admin`; on SIGINT or SIGTERM stop new slots and exit when running requests finish or after 5 seconds
    - Unit tests in `demo/shop/test/traffic/main.test.ts` against a stub HTTP server on port 0 with a fast schedule: sessions overlap, the cap skips a slot, a failing request is logged and the next session runs, no request goes to `/admin`, a bad variable is rejected by name
    - Commit: "Traffic generator: entry point"
    - _Requirements: 8.1, 8.5, 8.6, 8.7, 8.8_

- [x] 9. Add the demo launcher and README
  - [x] 9.1 Implement `npm run demo`
    - Root script that builds SpecHunter and the shop, then runs `demo/shop/scripts/demo.ts`, which spawns the Hunt_Server with the Demo_Hunt_Config (`SPECHUNTER_SPECS_DIR=.kiro/specs/demo-shop`, `SPECHUNTER_BINDINGS_FILE=demo/shop/bindings.json`, `SPECHUNTER_SETTLE_MS=10000`, `SPECHUNTER_LOOKBACK_MS=10000`, `SPECHUNTER_DB_PATH=demo/shop/var/hunt.db`), the shop with `OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318`, and the Traffic_Generator, with prefixed output
    - Pass `SHOP_ADMIN_TOKEN` through from the caller; if unset, say the fault switches are disabled and how to enable them; never print the token; Ctrl-C stops all three
    - Unit test in `demo/shop/test/demo-launcher.test.ts` for the pure part that builds the three child environments: Demo_Hunt_Config values present, token passed only to the shop, token absent from every log line
    - Commit: "Demo shop: one-command demo launcher"
    - _Requirements: 9.4_

  - [x] 9.2 Write `demo/shop/README.md`
    - The Exporter_Config line, with and without `OTEL_EXPORTER_OTLP_HEADERS`, and how to point any Node.js app at a Hunt_Server the same way, as in design.md component 9
    - The Attribution_Text, how the prices were derived (Pinned_Snapshot revision and digest, unbranded EUR records, most common unit, median of `price_without_discount` or `price`), and how to rebuild the seed file
    - Every Excluded_Category with its reason, written from `EXCLUDED_CATEGORIES` (currently `en:allium-neapolitanum`, likely mis-tagged garlic)
    - The declining test card `4000000000000002`
    - How to run `npm run demo` and toggle each Fault_Switch with `curl` and `Authorization: Bearer $SHOP_ADMIN_TOKEN`, without showing a real token
    - Confirm `git check-ignore -v demo/shop/README.md` reports nothing
    - Commit: "Demo shop: README"
    - _Requirements: 2.8, 2.14, 3.7, 5.9_

- [x] 10. Prove each fault end to end
  - [x] 10.1 Implement the E2E_Test
    - `demo/shop/e2e/faults.e2e.test.ts` and `demo/shop/e2e/vitest.e2e.config.ts` with a 20-minute timeout; root script `npm run test:e2e:demo` that builds first; not part of `npm test`
    - The four steps of design.md component 13: temp dir; Hunt_Server from `dist/hunt-server.js` with the Demo_Hunt_Config on port 0 and a temp database, port read from `hunt listening on <host>:<port>`; shop on port 0 with a random admin token and the hunt URL; Traffic_Generator with defaults; warm up until all three checks pass with no violation
    - For each Fault_Switch: turn it on; poll the hunt database read-only every second until an open violation appears on the expected criterion (timeout 90 s); keep it on 15 more seconds; assert exactly one violation opened, on the expected check, and none open on the other two; assert an evidence trace id is among the hunt's stored spans; turn it off and assert the violation closes within 60 s of the off response; wait until all three pass again
    - `afterAll`: SIGTERM every child, SIGKILL after 5 s, delete the temp dir
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7_

  - [x] 10.2 Run the E2E_Test and record clear times
    - Run `npm run test:e2e:demo`; it passes
    - Log each fault's measured time to open and Clear_Time from the test, and record them in `docs/PROGRESS.md` next to the expected values in design.md (latency about 20 s, error rate about 40 s, email about 50 s); report any value close to the 60-second limit
    - Commit with 10.1: "Demo shop: end-to-end fault test"
    - _Requirements: 10.3_

- [x] 11. Update steering
  - `.kiro/steering/tech.md` `## Commands`: add `npm run demo`, `npm run test:e2e:demo`, `npm run build:catalog -w demo/shop`, `npm start -w demo/shop` and the traffic script, note that `npm test` now covers the shop, and add tables for `SHOP_PORT`, `SHOP_HOST`, `SHOP_DB_PATH`, `SHOP_ADMIN_TOKEN`, the standard `OTEL_EXPORTER_OTLP_*` variables, `SHOP_URL` and the `TRAFFIC_*` variables
  - `.kiro/steering/structure.md`: mark `demo/shop/` as built and describe its layout; add `test/demo-shop-spec.test.ts`; keep the other planned entries marked planned
  - `.kiro/steering/product.md` `## Status`: the demo shop has landed, with its three fault switches, traffic generator and the E2E_Test; the bugfix-spec writer, MCP server, GitHub connection and dashboard are not built yet
  - Run `npm test`; all tests pass
  - Commit: "Update steering for the demo shop"

- [x] 12. Final checkpoint - Demo shop complete
  - Run `npm test`; all tests pass
  - Run `npm run test:e2e:demo`; it passes
  - Update the `## Snapshot` section of `docs/PROGRESS.md`
  - Ask the human whether to push to the private `origin` as a backup (it uploads all demo-shop commits, including the seed file and README; no cost). Do not push without a yes
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- No task is optional, matching the telemetry-hunt plan; Properties 1-10 each have their own sub-task
- Each property test uses fast-check with at least 100 runs and a `// Feature: demo-shop, Property N: ...` tag
- The shop under `demo/shop/src/` imports nothing from SpecHunter's `src/`; only tests do
- `catalog-build.ts`, `pages.ts`, `isAuthorized`, `schedule.ts`, `session.ts` and `readShopConfig` stay free of I/O
- Task 2.6 waits for the human's approval of the 50 products before `catalog.json` is committed
- Checkpoints only ask about the backup push; each commit happens in the task that produced the tested work
- Never commit `.env` files or tokens, and never print `SHOP_ADMIN_TOKEN`
- `tasks.meta.json` is written by the PBT status tool as property tasks are run; it is not created by hand

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1"] },
    { "id": 1, "tasks": ["2.1", "3.1"] },
    { "id": 2, "tasks": ["2.2"] },
    { "id": 3, "tasks": ["2.3", "2.5"] },
    { "id": 4, "tasks": ["2.4"] },
    { "id": 5, "tasks": ["2.6"] },
    { "id": 6, "tasks": ["4"] },
    { "id": 7, "tasks": ["5.1"] },
    { "id": 8, "tasks": ["5.2"] },
    { "id": 9, "tasks": ["5.3", "5.4"] },
    { "id": 10, "tasks": ["6.1", "6.3"] },
    { "id": 11, "tasks": ["6.2", "6.4", "5.5"] },
    { "id": 12, "tasks": ["6.5"] },
    { "id": 13, "tasks": ["6.6", "6.7"] },
    { "id": 14, "tasks": ["7"] },
    { "id": 15, "tasks": ["8.1", "8.3"] },
    { "id": 16, "tasks": ["8.2", "8.4"] },
    { "id": 17, "tasks": ["8.5"] },
    { "id": 18, "tasks": ["8.6", "8.7"] },
    { "id": 19, "tasks": ["9.1", "9.2"] },
    { "id": 20, "tasks": ["10.1"] },
    { "id": 21, "tasks": ["10.2"] },
    { "id": 22, "tasks": ["11"] },
    { "id": 23, "tasks": ["12"] }
  ]
}
```
