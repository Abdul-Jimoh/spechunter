# Design Document: Demo Shop

## Overview

The Demo_Shop is a small Node.js shop that SpecHunter watches. It sells 50 unbranded grocery products built from a
pinned Open Prices snapshot, records every request and checkout step as OpenTelemetry spans, and exports them over
OTLP/HTTP to the existing Hunt_Server. Three Fault_Switches break exactly one Hunted_Requirement each. A
Traffic_Generator keeps buyers and browsers arriving on a fixed cadence, and an E2E_Test runs all three processes
and proves each fault opens one violation on the right requirement and clears within 60 seconds.

The shop is written the way a SpecHunter user would write their own app: it imports nothing from `src/`, uses the
standard OpenTelemetry SDK, and is pointed at SpecHunter only through the standard `OTEL_EXPORTER_OTLP_*`
environment variables.

### Design Principles

- **The shop is an ordinary app.** No SpecHunter code runs inside it. Only tests import SpecHunter modules.
- **One fault, one requirement.** Each Fault_Switch touches one code path, and the other two paths are checked to
  stay untouched (Requirement 7.14, 10.2).
- **Real data, honestly derived.** Products and prices come only from the Pinned_Snapshot. The derivation is a pure
  function, so it is property-tested and anyone can rebuild the seed file.
- **Pure where possible.** Catalog building, HTML rendering, admin authorization, request routing and traffic
  scheduling are pure functions; I/O sits at the edges (SQLite, HTTP, timers, the exporter).
- **Small.** Plain `node:http`, `node:sqlite`, no web framework, no auto-instrumentation packages in the shop.

### Verified Facts (checked on 2026-11-27)

- The Pinned_Snapshot is `prices.parquet` at revision `b243714295718f14e339e347734459650cdef0e3` of the Hugging
  Face dataset `openfoodfacts/open-prices`, published 2026-11-23 ("Database updated"). Its SHA-256 is
  `7090383c19fb274a99de160d5d2cbf65777fc84705407cd6fb78d5113fb9a8cc`, which matches the dataset's own LFS record.
  It holds 349,024 price records; the latest record date is 2026-11-22.
- The dataset card states the data is under ODbL 1.0 and the proof images under CC BY-SA 4.0. No images are used.
- In that snapshot: 9,511 EUR records have no barcode and a category tag (unbranded); 9,326 of them have an `en:`
  tag. Units are `KILOGRAM` (7,126), `UNIT` (2,384) and `LITER` (1). Taking each category's most common unit, the
  top 50 categories each have at least 41 records (bananas per kilogram: 398 records, median 1.99 EUR).
- 436 of the unbranded EUR records are discounted; `price` holds the price paid, discount included, and
  `price_without_discount` holds the undiscounted price. The builder uses `price_without_discount` where present
  (Requirement 2.4). The bananas median above (1.99 EUR) was computed from `price`; the builder recomputes it.
- `@opentelemetry/sdk-trace` 3.1.1 exports `TracerProvider`, `BatchSpanProcessor`, `SimpleSpanProcessor` and
  `InMemorySpanExporter`. `@opentelemetry/sdk-trace-node` is deprecated in its favour. In 3.x the span processors
  take an options object (`new SimpleSpanProcessor({ exporter })`); passing the exporter directly fails at export
  time. A span ended through `TracerProvider` and `SimpleSpanProcessor({ exporter: new InMemorySpanExporter() })`
  was checked to arrive.
- `@opentelemetry/exporter-trace-otlp-proto` 0.301.2 reads `OTEL_EXPORTER_OTLP_ENDPOINT`,
  `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS` and `OTEL_EXPORTER_OTLP_TRACES_HEADERS`.
- The Hunt_Server logs `hunt listening on <host>:<port>`, so tests can start it on port 0 and read the port.
- The existing compiler gives every error-rate check `minRequestCount: 20`. A compiled check's
  `metadata.criterionNumber` holds the criterion number (`6.1`); `metadata.requirementNumber` holds the parent (`6`).
- Compiling the approved requirements.md with the bindings below gives exactly three checks (latency 6.1, error rate
  6.2, sequence 6.3), 74 unobservable, 0 unbound, 0 parse errors and 0 compile errors; one `FOR ALL` line is skipped.

## Architecture

```mermaid
flowchart LR
  TG[Traffic_Generator<br/>process] -- HTTP --> SHOP
  ADMIN[presenter / E2E_Test] -- "PUT /admin/faults/:name<br/>Bearer token" --> SHOP
  subgraph SHOP[Demo_Shop process]
    R[router + request spans] --> CAT[catalog repo<br/>slow-db]
    R --> PAY[Payment_Simulator<br/>payment-failure]
    R --> ORD[orders repo]
    R --> EM[Email_Simulator<br/>skip-email]
    CAT --> DB[(Shop_Database<br/>SQLite)]
    ORD --> DB
    FS[Fault_State] --> DB
    OT[OTel TracerProvider<br/>BatchSpanProcessor]
  end
  OT -- "OTLP/HTTP protobuf<br/>OTEL_EXPORTER_OTLP_ENDPOINT" --> HUNT[Hunt_Server<br/>npm run hunt]
  SPEC[.kiro/specs/demo-shop/requirements.md] --> HUNT
  BIND[demo/shop/bindings.json] --> HUNT
  HUNT --> HDB[(hunt SQLite)]
  E2E[E2E_Test] -. reads violations .-> HDB
```

### Checkout Flow and Spans

```
POST /checkout                      server span, kind SERVER
├─ catalog.query                    product lookup; +2500 ms while slow-db is on
├─ payment.authorize                priceCents of the Sold_Quantity; payment.result = approved | declined
├─ payment.charge                   only when approved; status ERROR when it fails
└─ order.place                      order.id; inserts the order row
   (response 303 sent, server span ends)
email.send                          child of the checkout span, started 200-2000 ms after the response;
                                    order.id, email.template = order-confirmation; absent while skip-email is on
```

## Components and Interfaces

### Library Choices

| Need | Choice | Why |
| --- | --- | --- |
| HTTP | `node:http` | Requested; the shop has five routes |
| Database | `node:sqlite` (`DatabaseSync`) | Already used by the Hunt_Store; no new dependency |
| Tracing SDK | `@opentelemetry/api` 1.10, `@opentelemetry/sdk-trace` 3.1, `@opentelemetry/resources` 3.1, `@opentelemetry/context-async-hooks` 3.1 | The current Node trace SDK; manual spans give exact names for the Bindings_File |
| Exporter | `@opentelemetry/exporter-trace-otlp-proto` 0.301 | http/protobuf is the OTLP default protocol, so this exercises the Hunt_Server's protobuf path |
| Parquet (builder only) | `hyparquet` 1.33 + `hyparquet-compressors` 1.1, dev dependencies | Pure JavaScript, MIT; reads the snapshot without Python or native modules |

`@opentelemetry/sdk-node` is not used: it pulls in gRPC, metrics and logs exporters the shop does not need.

### Packaging

`demo/shop` is an npm workspace of the root package (`"workspaces": ["demo/shop"]`), with its own `package.json`,
`tsconfig.json` and `dist/`. Its OpenTelemetry dependencies stay out of SpecHunter's own `dependencies`. Root scripts
build and type-check it.

### 1. Catalog_Builder (`demo/shop/scripts/build-catalog.ts`, pure core in `src/catalog-build.ts`)

```ts
interface PriceRecord {            // the Parquet columns the builder reads
  productCode: string | null; categoryTag: string | null; price: number | null;
  priceWithoutDiscount: number | null; pricePer: string | null; currency: string | null; date: string; // ISO date, UTC
}
interface CatalogProduct {
  id: string;            // tag without "en:", e.g. "yellow-onions"
  name: string;          // "Yellow onions"
  priceCents: number;    // median, rounded to the cent
  currency: 'EUR';
  unit: 'kg' | 'item';
  recordCount: number;
  firstDate: string;     // ISO date
  lastDate: string;
}
function buildCatalog(
  records: readonly PriceRecord[],
  options: { size: number; minRecords: number; exclude: readonly { tag: string; reason: string }[] },
): CatalogProduct[];

const EXCLUDED_CATEGORIES = [{ tag: 'en:allium-neapolitanum', reason: 'likely mis-tagged garlic' }] as const;
```

The script passes `EXCLUDED_CATEGORIES`, defined in `src/catalog-build.ts`, as `exclude`.

Rules, in order:

1. Keep records with `productCode` null, `categoryTag` starting `en:`, `currency` `EUR`, a finite `price` above 0,
   and `pricePer` `KILOGRAM` or `UNIT` (Requirement 2.2). The one `LITER` record is dropped.
2. Drop every record whose `categoryTag` is on the `exclude` list, before grouping and ranking, so the next-ranked
   category fills the place an Excluded_Category would have taken (2.13).
3. Group by `categoryTag`. A category's unit is its most common `pricePer`; ties go to `KILOGRAM` (2.3).
4. Each record's price is `priceWithoutDiscount` when that is a finite number above 0, and `price` otherwise. The
   product's price is the median of those values over the group's records in that unit (mean of the two middle
   values for an even count), computed in cents: `Math.round(median * 100)` (2.4).
5. `recordCount`, `firstDate`, `lastDate` cover exactly the records behind the median (2.5).
6. Drop categories with fewer than `minRecords` (20) records, sort by `recordCount` descending then `id`, keep the
   first `size` (50).
7. `name` is the tag slug with hyphens as spaces and the first letter capitalised. No other text is added, so every
   word shown comes from the dataset.

The builder reads the `product_code`, `category_tag`, `price`, `price_without_discount`, `price_per`, `currency`
and `date` columns. The script downloads the snapshot by its pinned revision URL into `demo/shop/var/cache/` (git-ignored), checks the
SHA-256 before parsing and exits non-zero without writing on a mismatch (2.6), then writes
`demo/shop/data/catalog.json`:

```json
{
  "source": {
    "dataset": "Open Prices (openfoodfacts/open-prices)",
    "url": "https://huggingface.co/datasets/openfoodfacts/open-prices",
    "revision": "b243714295718f14e339e347734459650cdef0e3",
    "snapshotDate": "2026-11-23",
    "sha256": "7090383c19fb274a99de160d5d2cbf65777fc84705407cd6fb78d5113fb9a8cc",
    "licence": "ODbL-1.0",
    "excludedCategories": [{ "tag": "en:allium-neapolitanum", "reason": "likely mis-tagged garlic" }]
  },
  "products": [{ "id": "bananas", "name": "Bananas", "priceCents": 199, "currency": "EUR", "unit": "kg",
                 "recordCount": 398, "firstDate": "2023-11-07", "lastDate": "2026-11-22" }]
}
```

The seed file is committed so the shop runs without the 83 MB download. `demo/shop/data/NOTICE.txt` says the seed
file is a derivative database of Open Prices, made available under ODbL 1.0, and carries the Attribution_Text and
a link to the licence (2.7). The seed file's `source.excludedCategories` and `demo/shop/README.md` both list every
Excluded_Category with its reason, written from `EXCLUDED_CATEGORIES` (2.14). Contributor hashes, store locations and proof images are never read.

### 2. Shop_Database (`src/db.ts`)

```sql
CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, name TEXT NOT NULL, price_cents INTEGER NOT NULL,
  currency TEXT NOT NULL, unit TEXT NOT NULL, record_count INTEGER NOT NULL, first_date TEXT NOT NULL,
  last_date TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, product_id TEXT NOT NULL REFERENCES products (id),
  quantity_label TEXT NOT NULL, amount_cents INTEGER NOT NULL, currency TEXT NOT NULL,
  placed_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS fault_state (name TEXT PRIMARY KEY, enabled INTEGER NOT NULL);
```

`openShopDatabase(path)` sets WAL mode, creates the tables, and seeds `products` from the seed file in one
transaction only when the table is empty (2.1, 2.9). It inserts the three `fault_state` rows with `INSERT OR IGNORE`
as off. `quantity_label` holds the Sold_Quantity as shown, `1 kg` or `1 item`. The path comes from `SHOP_DB_PATH`, default `demo/shop/var/shop.db` (2.12). Every statement is prepared with
`?` parameters (2.11). Orders store no card data (3.8).

### 3. Catalog Repository (`src/catalog.ts`)

```ts
interface Catalog {
  get(id: string): Promise<CatalogProduct | undefined>;
  list(): Promise<CatalogProduct[]>;
  search(q: string): Promise<CatalogProduct[]>; // name contains q, case-insensitive
}
function createCatalog(db, faults: FaultReader, sleep: (ms: number) => Promise<void>): Catalog;
```

Each call runs inside a `catalog.query` span (`db.system.name = sqlite`, `db.operation.name = SELECT`). While
`slow-db` is on, it awaits `sleep(2500)` inside that span before querying (7.1). `sleep` is injected so unit tests
do not wait. Search uses `instr(lower(name), lower(?))`, so `%` and `_` in `q` are literal. Orders and fault state
never pass through this repository, so the delay touches only Catalog reads (7.14).

### 4. Payment_Simulator (`src/payment.ts`)

```ts
const DECLINING_TEST_CARDS = ['4000000000000002'] as const;
interface PaymentSimulator {
  authorize(cardNumber: string, amountCents: number): Promise<{ approved: boolean }>;
  charge(amountCents: number): Promise<{ ok: boolean }>;
}
```

`authorize` declines exactly the listed card numbers after removing spaces and approves all others (3.7). It runs in
a `payment.authorize` span with `payment.result` and `payment.amount_cents`. `charge` runs in a `payment.charge`
span; while `payment-failure` is on it returns `{ ok: false }` and sets the span status to ERROR with
`payment.result = failed` (5.5, 7.2). Both add a fixed 20-60 ms random delay so spans have realistic durations. The
card number never reaches a span, a log line or the database (3.8).

### 5. Email_Simulator (`src/email.ts`)

`sendOrderConfirmation(orderId)` runs in an `email.send` span with `order.id` and
`email.template = order-confirmation`, and logs `confirmation email for order <id>` (4.2). The checkout handler calls
`scheduleConfirmation(orderId, parentContext)` from the response's `finish` event (4.1); it waits a random 200-2000
ms, then sends. While `skip-email` is on, the schedule call logs `confirmation email skipped for order <id>` and
records no span (7.3). Errors are caught and logged (4.3). A pending email is lost if the process stops; that shows up
as a real sequence violation, which is the honest outcome.

### 6. Fault_State (`src/faults.ts`)

```ts
type FaultName = 'slow-db' | 'payment-failure' | 'skip-email';
type FaultState = Readonly<Record<FaultName, boolean>>;
interface FaultStore extends FaultReader {
  current(): FaultState;
  set(name: FaultName, enabled: boolean): FaultState; // writes SQLite, then updates memory
}
```

`openFaultStore(db)` loads the stored rows at start (7.11). `set` updates the row and only then replaces the
in-memory state, so a failed write leaves both unchanged; the admin handler responds after `set` returns, and every
later request reads the new state (7.10, 7.12).

### 7. Admin Endpoint (`src/admin.ts`)

| Request | Result |
| --- | --- |
| `GET /admin/faults` | 200 `{"faults":{"slow-db":false,"payment-failure":false,"skip-email":false}}` (7.6) |
| `PUT /admin/faults/{name}` body `{"enabled": true}` | sets the switch, 200 with the full state (7.5) |
| no `SHOP_ADMIN_TOKEN` configured | 403 `admin disabled`, for every admin request (7.8) |
| missing or wrong bearer token | 401 with `WWW-Authenticate: Bearer` (7.7) |
| unknown name, non-JSON body, `enabled` not a boolean, extra fields | 400 (7.9) |
| body over 1 KiB | 413 |
| other method | 405 |

Authorization is checked before the body is read. `isAuthorized(header, token)` compares SHA-256 digests of
`Bearer <token>` and the header with `crypto.timingSafeEqual`, so the comparison takes the same time whatever the
lengths (7.13). The token is read once from the environment and never logged; request spans carry no headers.

### 8. Pages and Router (`src/pages.ts`, `src/server.ts`)

Routes: `GET /`, `GET /products/{id}`, `GET /search?q=`, `POST /checkout`, `GET /orders/{id}`, the admin routes
above. Anything else is 404, and a known path with the wrong method is 405 (1.6).

`createShopServer(deps)` wraps each request in a SERVER span named `<METHOD> <route template>`, for example
`GET /products/:id`, with `http.request.method`, `http.route` and `http.response.status_code`; an unmatched request
is named by its method alone. The span starts when the request arrives and ends on the response's `finish` event,
so it covers the full response (5.2, 5.3). A 5xx sets status ERROR.

`POST /checkout` reads an `application/x-www-form-urlencoded` body of at most 4 KiB with `productId` and
`cardNumber`. A missing product or a card number that is not 12-19 digits after removing spaces gives 400 (3.6).
Then: authorize `priceCents`, the price of the product's Sold_Quantity (3.1), and on decline respond 402 (3.4);
charge the authorized amount, and on failure respond 502 (3.5); place the order with a `crypto.randomUUID()` id,
the quantity label and the amount charged, in an `order.place` span carrying `order.id` (5.6); redirect 303 to
`/orders/{id}` (3.3).

Sold_Quantity: a product with unit `kg` is sold as 1 kg and a product with unit `item` as one item, so one checkout
always buys exactly the quantity `priceCents` is for, and the amount charged equals `priceCents`.

Pages are plain HTML5 with no CSS (1.8). Every dynamic value goes through `escapeHtml`, which replaces `& < > " '`
(1.7). The product page shows the price as `1.99 EUR for 1 kg` (or `for 1 item`), with
`median of 398 Open Prices records, 2023-11-07 to 2026-11-22` beneath (1.1). The order page shows the order id,
the product name, `1 kg` or `1 item`, and the amount charged (1.5). Every page ends with a footer holding the
Attribution_Text with both links (2.8).

### 9. Telemetry (`src/telemetry.ts`)

```ts
export function startTelemetry(): { tracer: Tracer; shutdown(): Promise<void> } {
  const provider = new TracerProvider({
    resource: resourceFromAttributes({ 'service.name': 'spechunter-demo-shop' }),
    spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter() })],
  });
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  trace.setGlobalTracerProvider(provider);
  return { tracer: trace.getTracer('demo-shop'), shutdown: () => provider.shutdown() };
}
```

`new OTLPTraceExporter()` is built with no options, so the endpoint and headers come only from the standard
environment variables (5.8). The BatchSpanProcessor's default 5-second schedule sits inside the Hunt_Server's
10-second Settle_Delay. When the Hunt_Server is down, the exporter logs and drops spans, and the processor's bounded
queue keeps memory flat, so the shop keeps serving (5.10). On SIGTERM the shop stops listening, flushes spans and
closes the database.

The Exporter_Config documented in `demo/shop/README.md` (5.9):

```sh
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 npm start -w demo/shop
# with an ingest token:
OTEL_EXPORTER_OTLP_ENDPOINT=https://hunt.example OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer <token>" npm start -w demo/shop
```

The README also shows the same line for any Node.js app using the standard zero-code setup
(`NODE_OPTIONS="--require @opentelemetry/auto-instrumentations-node/register"`), and explains that the Bindings_File
then maps requirement phrases to whatever span names that app produces.

### 10. Bindings_File (`demo/shop/bindings.json`)

```json
{
  "version": "1.0",
  "bindings": {
    "product page": { "spanName": "GET /products/:id" },
    "payment gateway": { "spanName": "payment.charge" },
    "order": { "spanName": "order.place", "correlationAttribute": "order.id" },
    "confirmation email": {
      "spanName": "email.send",
      "attributes": [{ "key": "email.template", "value": "order-confirmation" }],
      "correlationAttribute": "order.id"
    }
  }
}
```

The payment gateway uses the default error condition (span status ERROR). Declines happen at authorization and
produce no charge span (5.7), so normal traffic has a payment failure rate of 0%.

### 11. Traffic_Generator (`src/traffic/`)

Two independent cadences, each a slot schedule: slot `k` starts at `k × interval + jitter`, with jitter uniform in
±30% of the interval.

- **Buyers**, default 90 per minute (8.4): open 1-3 product pages, search with probability 0.3, then check out. Buyer
  slot `k` uses a declining test card exactly when `floor((k + phase) × share) > floor((k − 1 + phase) × share)`,
  where `share` is the decline share (default 0.03) and `phase` is drawn once from the seeded RNG in `[0, 1/share)`.
  Declines are therefore evenly spread: any n consecutive checkouts hold at most `ceil(n × share) + 1` declines
  (8.3). Every other buyer uses a random valid test card number.
- **Browsers**, default 20 per minute: open 1-4 product pages and search with probability 0.6; no checkout. Together
  these make "sometimes check out" (8.2).

Pauses between steps are uniform in 300-1500 ms. Each session starts on its slot without waiting for others (8.5);
when `TRAFFIC_MAX_IN_FLIGHT` (default 200) sessions are running, the slot is skipped and logged. Every request has a
10-second timeout, well above the 2.5-second slow-db delay; failures are logged and the session moves on (8.7). At
start the generator reads product ids and names from `GET /`, retrying every 2 seconds until the shop answers; search
terms are words from product names. Plans only use the five shop routes, never `/admin` (8.6). SIGINT or SIGTERM
stops new slots and exits once running requests finish or after 5 seconds (8.8).

```ts
function slotStarts(rng: Rng, intervalMs: number, fromMs: number, toMs: number): number[];
function planSession(rng: Rng, kind: 'buyer' | 'browser', products: ProductRef[], config: TrafficConfig): Step[];
function chargeTimes(rng: Rng, config: TrafficConfig, fromMs: number, toMs: number): number[];
```

`chargeTimes` returns, for each non-declined buyer, its planned charge time: slot start plus jitter, plus the
planned pauses before the checkout step, plus a request allowance of 250 ms for each request before the charge (the
product pages, the optional search and the checkout request itself). All three functions are pure and take a seeded
RNG, so the schedule, the plans and the charge times are property-tested.

Sizing (8.4). A buyer's charge offset from its slot lies in [300 ms, 4 × 1500 + 5 × 250 = 7250 ms], and jitter is
±30% of the interval `I`. A 30-second window is therefore guaranteed `floor((30000 − 0.6·I − 6950) / I)` buyers whose
charge lands inside it. At 60 per minute (I = 1000 ms) that is 22 buyers, at most 2 declined, so 20 charges with no
margin. At 90 per minute (I = 666.7 ms) it is 33 buyers. The bound `ceil(33 × 0.03) + 1` gives 2 declines; the design
counts 3 to be conservative, which leaves at least 30 charges, 50% above the 20 the error-rate check needs. A quick
simulation of 200 random runs at 90 per minute gave a minimum of 39 charges in any window.

Config: `SHOP_URL` (default `http://127.0.0.1:3000`), `TRAFFIC_CHECKOUTS_PER_MINUTE` (90),
`TRAFFIC_BROWSERS_PER_MINUTE` (20), `TRAFFIC_DECLINE_SHARE` (0.03), `TRAFFIC_MAX_IN_FLIGHT` (200), each validated
at start with a message naming the variable.

### 12. Demo Launcher (`npm run demo`)

One root command (9.4) builds SpecHunter and the shop, then `demo/shop/scripts/demo.ts` spawns three child processes
with prefixed output:

- Hunt_Server with the Demo_Hunt_Config: `SPECHUNTER_SPECS_DIR=.kiro/specs/demo-shop`,
  `SPECHUNTER_BINDINGS_FILE=demo/shop/bindings.json`, `SPECHUNTER_SETTLE_MS=10000`, `SPECHUNTER_LOOKBACK_MS=10000`,
  `SPECHUNTER_DB_PATH=demo/shop/var/hunt.db`.
- Demo_Shop with `OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318`.
- Traffic_Generator against the shop.

`SHOP_ADMIN_TOKEN` passes through from the caller's environment; if unset, the launcher says the fault switches are
disabled and how to enable them, without printing any token. Ctrl-C stops all three.

### 13. E2E_Test (`demo/shop/e2e/faults.e2e.test.ts`)

Run with `npm run test:e2e:demo`, with its own Vitest config and a 20-minute timeout, outside `npm test` (10.6).

1. Make a temp dir. Start the Hunt_Server (built `dist/hunt-server.js`) with the Demo_Hunt_Config, port 0 and a temp
   database; read its port from the log line. Start the shop on port 0 with a random admin token and the hunt URL;
   start the Traffic_Generator with defaults, so buyers arrive at 90 per minute (10.5).
2. Warm up until all three checks have a `pass` result with no violation, which takes at least settle + lookback +
   30 s for the email check.
3. For each Fault_Switch in turn: turn it on; poll the hunt database every second (read-only `node:sqlite`) until an
   open violation appears for the expected check, found by `metadata.criterionNumber` (timeout 90 s); keep the fault
   on 15 more seconds; assert throughout that exactly one violation was opened since the switch went on, on the
   expected check, and that the other two checks have none open (10.1, 10.2); assert at least one evidence trace id
   is in the hunt's stored spans, which only the shop sent (10.4); turn it off and poll until `closed_at` is set,
   asserting the wall-clock time from the off response to the observation is at most 60 s (10.3); then wait until
   all three checks pass again.
4. In `afterAll`, send SIGTERM to every child, SIGKILL after 5 s, and delete the temp dir (10.7).

Expected clear times with settle 10 s and lookback 10 s: latency about 20 s plus one slow request; error rate about
40 s (30 s window plus settle); email about 50 s (settle, lookback and the 30 s window) plus the 2 s email delay.
The test takes about 9 minutes.

## Data Models

Seed file and tables are given in components 1 and 2. Environment variables read by the shop:

| Variable | Meaning | Default |
| --- | --- | --- |
| `SHOP_PORT` | listen port, 0 to 65535 | `3000` |
| `SHOP_HOST` | listen address | `127.0.0.1` |
| `SHOP_DB_PATH` | Shop_Database file | `demo/shop/var/shop.db` |
| `SHOP_ADMIN_TOKEN` | Admin_Token; unset or empty disables the admin endpoint | unset |
| `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS` | standard exporter settings | SDK defaults (`http://localhost:4318`) |

### Module Layout

```
demo/shop/
  package.json, tsconfig.json, README.md, bindings.json
  data/catalog.json, data/NOTICE.txt
  scripts/build-catalog.ts, scripts/demo.ts
  src/main.ts, server.ts, pages.ts, admin.ts, faults.ts, catalog.ts, catalog-build.ts, payment.ts, email.ts,
      db.ts, telemetry.ts, config.ts
  src/traffic/main.ts, schedule.ts, session.ts
  test/          unit and property tests, run by npm test
  e2e/           faults.e2e.test.ts and vitest.e2e.config.ts
  var/           git-ignored: databases and the snapshot cache
test/demo-shop-spec.test.ts   compiles the shop's spec with its Bindings_File (9.1-9.3)
```

`.gitignore` gains `!demo/shop/README.md` (all other `*.md` stay ignored) and `demo/shop/var/`.

## Correctness Properties

### Property 1: The catalog is exactly the median of the right records

*For any* list of PriceRecords, every product from `buildCatalog` has a unit that is the most common `pricePer`
among its category's kept records, a `priceCents` equal to the rounded median of those records' prices in that
unit (each record's `priceWithoutDiscount` when it is a finite number above 0, else its `price`), and a `recordCount`, `firstDate` and `lastDate` matching those records; no product comes from a record with a
barcode, a non-`en:` tag, a non-EUR currency or a non-positive price.

**Validates: Requirements 2.2, 2.3, 2.4, 2.5**

### Property 2: The catalog does not depend on record order

*For any* list of PriceRecords and any permutation of it, `buildCatalog` returns the same products in the same order.

**Validates: Requirements 2.4, 2.5**

### Property 3: Pages escape every value

*For any* product name, search query and order id, the rendered page's text, when parsed, contains the value
verbatim and the HTML contains no tag or attribute that came from the value.

**Validates: Requirements 1.7**

### Property 4: The admin endpoint accepts exactly the bearer token

*For any* configured token and any `Authorization` header, `isAuthorized` is true exactly when the header equals
`Bearer ` followed by the token; with no token configured it is always false.

**Validates: Requirements 7.5, 7.7, 7.8**

### Property 5: Fault state survives restarts

*For any* sequence of valid and invalid admin requests, the Fault_State after reopening the Shop_Database equals the
state the last successful response reported, and invalid or unauthorized requests leave it unchanged.

**Validates: Requirements 7.9, 7.10, 7.11**

### Property 6: Every binding has a span (binding contract)

*For all* bindings in the Bindings_File, the spans recorded by an in-memory exporter for one product page view, one
search and one completed checkout include a span matching the binding's span name and attributes (matched with
SpecHunter's own `matchesBinding`).

**Validates: Requirements 5.2, 5.4, 5.6, 5.11**

### Property 7: Every 30 seconds holds enough charges

*For any* seed and any 30-second window inside the generated schedule at the default settings, `chargeTimes` places
at least 20 charges in the window.

**Validates: Requirements 8.3, 8.4, 8.5**

### Property 8: Session plans stay on the shop's public routes

*For any* seed, kind and product list, every step of `planSession` targets one of the five shop routes with a
product from the list, never `/admin`, and every pause lies in the configured range.

**Validates: Requirements 8.2, 8.6**

### Property 9: Declines are evenly spread

*For any* seed, share in (0, 1) and run of n consecutive buyer slots, the number of declined checkouts is at most
`ceil(n × share) + 1`, and over 10,000 slots the declined share is within 1 percentage point of share.

**Validates: Requirements 8.3**

### Property 10: Excluded categories never appear

*For any* list of PriceRecords and any exclusion list, no product from `buildCatalog` has an id from an excluded
tag, and the result equals `buildCatalog` run on the records with the excluded categories removed beforehand and an
empty exclusion list.

**Validates: Requirements 2.13**

## Error Handling

| Situation | Behaviour |
| --- | --- |
| Hunt_Server unreachable | exporter logs and drops batches; shop keeps serving (5.10) |
| Snapshot digest mismatch | builder exits non-zero, writes nothing (2.6) |
| Seed file missing or invalid on an empty database | shop exits non-zero naming the file |
| Invalid `SHOP_*` or `TRAFFIC_*` value | process exits non-zero naming the variable |
| Fault_State write fails | 500, in-memory state unchanged |
| Email_Simulator throws | logged; serving continues (4.3) |
| Unexpected handler error | 500 page, span status ERROR, error logged without request body |

## Testing Strategy

- **Property tests** (fast-check, 100 runs, in `demo/shop/test/`): Properties 1-10.
- **Unit tests** with the shop server on port 0, an in-memory SQLite database, an `InMemorySpanExporter` and an
  injected `sleep`: each route's status and content (1.1-1.6), 402/502/400 checkout paths with no order placed
  (3.4-3.6), no card number in spans or the database (3.8), each fault's effect and that the other paths stay
  untouched (7.1-7.4, 7.14), email scheduled after the response (4.1), and start with an unreachable exporter endpoint
  (5.10).
- **Spec test** (`test/demo-shop-spec.test.ts`): compiles `.kiro/specs/demo-shop/requirements.md` with the
  Bindings_File and asserts three checks of the right shapes on criteria 6.1, 6.2 and 6.3, 0 unbound, 0 parse errors
  and 0 compile errors (9.1-9.3). The existing dogfood test already round-trips the file.
- **E2E_Test**: component 13, run on demand and before each checkpoint.
- `npm test` gains the shop's type-check and its unit and property tests.

## Dependencies

| Package | Version | Licence | Where |
| --- | --- | --- | --- |
| `@opentelemetry/api` | 1.10.0 | Apache-2.0 | shop |
| `@opentelemetry/sdk-trace` | 3.1.1 | Apache-2.0 | shop |
| `@opentelemetry/resources` | 3.1.1 | Apache-2.0 | shop |
| `@opentelemetry/context-async-hooks` | 3.1.1 | Apache-2.0 | shop |
| `@opentelemetry/exporter-trace-otlp-proto` | 0.301.2 | Apache-2.0 | shop |
| `hyparquet`, `hyparquet-compressors` | 1.33.2, 1.1.3 | MIT | shop, dev only |

Data: Open Prices, ODbL 1.0, Pinned_Snapshot as above.

## Open Questions

Resolved by the human on 2026-11-27: prices use `price_without_discount` where present; each category keeps only its
most common unit; the catalog has 50 products. Before `catalog.json` is committed, the 50 product names are shown to
the human for approval. Also resolved on 2026-11-27: `en:allium-neapolitanum` is excluded as likely mis-tagged
garlic; the 51st-ranked category takes its place.
