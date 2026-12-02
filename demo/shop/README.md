# SpecHunter demo shop

A small web shop that SpecHunter watches. It sells 50 grocery products, records each request and checkout step as
OpenTelemetry spans, and sends them over OTLP/HTTP to SpecHunter's hunt server (`npm run hunt`). Three fault switches
break it on purpose, and a traffic generator keeps simulated shoppers arriving.

The shop's own Kiro spec is `.kiro/specs/demo-shop/requirements.md`. SpecHunter compiles that spec with
`bindings.json` and checks its Requirement 6 against the shop's live traces.

No real card is charged and no real email is sent. Payment and email are simulated inside the shop process.

Contains data from Open Prices (https://prices.openfoodfacts.org), a project of Open Food Facts, available under the Open Database License (ODbL) 1.0 (https://opendatacommons.org/licenses/odbl/1.0/).

## Run the demo

From the repository root, with Node.js 22.13 or later:

```sh
npm install
export SHOP_ADMIN_TOKEN="$(openssl rand -hex 32)"
npm run demo
```

`npm run demo` builds SpecHunter, its Site and the shop, then starts three processes with prefixed output:

- the hunt server, listening on `127.0.0.1:4318` and serving the Site there, with these settings:
  `SPECHUNTER_SPECS_DIR=.kiro/specs/demo-shop`, `SPECHUNTER_BINDINGS_FILE=demo/shop/bindings.json`,
  `SPECHUNTER_SETTLE_MS=10000`, `SPECHUNTER_LOOKBACK_MS=10000`, `SPECHUNTER_DB_PATH=demo/shop/var/hunt.db` and
  `SPECHUNTER_REPO_DIR` set to the repository root, so a bugfix spec's suspected area points into the shop's code;
- the shop on `http://127.0.0.1:3000`, exporting traces with `OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318`;
- the traffic generator, sending shoppers to the shop.

`SHOP_ADMIN_TOKEN` is passed to the shop only. If it is unset, the fault switches are disabled. Ctrl-C stops all
three processes.

## Fault switches

Each switch breaks one of the three requirements SpecHunter hunts in the shop's spec (Requirement 6):

| Switch | What it does | Requirement it breaks |
| --- | --- | --- |
| `slow-db` | delays every catalog query by 2500 ms; payment and email are not delayed | 6.1, latency: "WHEN a shopper opens the product page, THE system SHALL respond within 2 seconds" |
| `payment-failure` | makes every payment charge fail (span status ERROR, checkout answers 502) | 6.2, error rate: "THE payment gateway SHALL keep the failure rate of payment gateway calls below 5% over any 30-second window" |
| `skip-email` | skips the confirmation email for every order and records no email span | 6.3, sequence: "WHEN an order is placed, THE system SHALL send a confirmation email within 30 seconds" |

The switches are set through the admin endpoint, which needs `Authorization: Bearer $SHOP_ADMIN_TOKEN`:

```sh
# show every switch
curl -H "Authorization: Bearer $SHOP_ADMIN_TOKEN" http://127.0.0.1:3000/admin/faults

# turn a switch on (use slow-db, payment-failure or skip-email)
curl -X PUT -H "Authorization: Bearer $SHOP_ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"enabled": true}' http://127.0.0.1:3000/admin/faults/slow-db

# turn it off again
curl -X PUT -H "Authorization: Bearer $SHOP_ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"enabled": false}' http://127.0.0.1:3000/admin/faults/slow-db
```

Both requests answer with the full state, for example
`{"faults":{"slow-db":true,"payment-failure":false,"skip-email":false}}`. The state is stored in the shop's
database, so it survives a restart.

| Response | Meaning |
| --- | --- |
| 200 | the full fault state |
| 400 | unknown switch name, or a body other than exactly `{"enabled": true}` or `{"enabled": false}` |
| 401 | missing or wrong bearer token |
| 403 | `SHOP_ADMIN_TOKEN` is not set, so the admin endpoint is disabled |
| 405 | wrong method: `GET /admin/faults`, `PUT /admin/faults/{name}` |
| 413 | body larger than 1 KiB |

## Point the shop, or any Node.js app, at SpecHunter

The shop uses the standard OpenTelemetry trace SDK and the OTLP/HTTP protobuf exporter, built with no options. The
exporter reads its endpoint and headers only from the standard environment variables, so one line of config points
it at a hunt server:

```sh
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 npm start -w demo/shop
```

If the hunt server requires an ingest token (`SPECHUNTER_INGEST_TOKEN`), add the header on the same line:

```sh
OTEL_EXPORTER_OTLP_ENDPOINT=https://hunt.example OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer $SPECHUNTER_INGEST_TOKEN" npm start -w demo/shop
```

Any Node.js app can send traces the same way with OpenTelemetry's zero-code setup, which installs the SDK and
exporter for you:

```sh
npm install @opentelemetry/api @opentelemetry/auto-instrumentations-node
OTEL_SERVICE_NAME=my-app OTEL_TRACES_EXPORTER=otlp OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 \
  NODE_OPTIONS="--require @opentelemetry/auto-instrumentations-node/register" node app.js
```

SpecHunter then needs a bindings file for that app. It maps the phrases used in your requirements to the span names
your app produces. The shop's `bindings.json` is an example:

| Phrase in the spec | Span name | Extra |
| --- | --- | --- |
| product page | `GET /products/:id` | |
| payment gateway | `payment.charge` | a failure is a span with status ERROR |
| order | `order.place` | correlated by `order.id` |
| confirmation email | `email.send` | attribute `email.template = order-confirmation`, correlated by `order.id` |

If the hunt server is unreachable, the shop keeps serving and the exporter drops the spans it cannot send.

## Shop settings

| Variable | Meaning | Default |
| --- | --- | --- |
| `SHOP_PORT` | listen port, 0 to 65535 | `3000` |
| `SHOP_HOST` | listen address | `127.0.0.1` |
| `SHOP_DB_PATH` | the shop's SQLite database file | `demo/shop/var/shop.db` |
| `SHOP_ADMIN_TOKEN` | bearer token for the admin endpoint; unset or empty disables it | unset |
| `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS` | standard OpenTelemetry exporter settings | SDK defaults (`http://localhost:4318`) |

The shop logs whether an admin token is set, never its value.

## Checkout and the test card

`POST /checkout` takes a form with `productId` and `cardNumber`. The card number must have 12 to 19 digits; spaces
are ignored. The simulated payment declines exactly one card number:

| Card number | Result |
| --- | --- |
| `4000000000000002` | declined (402, no order, no charge span) |
| any other 12-19 digit number | approved |

A declined card never reaches the payment charge, so declines do not count as payment gateway failures. No card
number is stored, logged or written to a span.

## Traffic generator

Run it alone with `npm run traffic -w demo/shop`. It runs until it gets SIGINT or SIGTERM.

| Variable | Meaning | Default |
| --- | --- | --- |
| `SHOP_URL` | shop to send shoppers to | `http://127.0.0.1:3000` |
| `TRAFFIC_CHECKOUTS_PER_MINUTE` | buyer sessions started per minute | `90` |
| `TRAFFIC_BROWSERS_PER_MINUTE` | browsing sessions (no checkout) started per minute | `20` |
| `TRAFFIC_DECLINE_SHARE` | share of checkouts that use the declining card, between 0 and 1 | `0.03` |
| `TRAFFIC_MAX_IN_FLIGHT` | most sessions running at once; a session that would go over is skipped and logged | `200` |

Buyers open 1 to 3 product pages, search with probability 0.3, then check out. Browsers open 1 to 4 product pages
and search with probability 0.6. Pauses between steps are 300 to 1500 ms. At the defaults, every 30-second window
holds at least 20 payment charges, the minimum SpecHunter's error-rate check needs. The generator never calls the
admin endpoint.

## Where the products and prices come from

The catalog is built from Open Prices, the public price database run by Open Food Facts. No product or price is
invented.

- Source: `prices.parquet` from the Hugging Face dataset
  [openfoodfacts/open-prices](https://huggingface.co/datasets/openfoodfacts/open-prices), revision
  `b243714295718f14e339e347734459650cdef0e3`, published 2026-11-23, SHA-256
  `7090383c19fb274a99de160d5d2cbf65777fc84705407cd6fb78d5113fb9a8cc`.
- Only unbranded records are used: records with no barcode and an English (`en:`) category tag, in EUR, with a
  price above 0, priced per kilogram or per item.
- Each category becomes one product. Its unit is the unit most common among the category's records (ties go to per
  kilogram), and only records in that unit are used.
- Each record's price is its `price_without_discount` where the record has one, and its `price` otherwise. The
  product's price is the median of those prices, rounded to the cent.
- The product page shows the number of records behind the price and their earliest and latest dates.
- Categories with fewer than 20 records are dropped. The 50 categories with the most records are kept, and the name
  shown is the category tag with hyphens as spaces.
- A product priced per kilogram is sold as 1 kg, and a product priced per item as one item, so the amount charged
  is always the shown price.

Excluded categories, which are dropped before ranking so the next category takes their place:

| Category tag | Reason |
| --- | --- |
| `en:allium-neapolitanum` | likely mis-tagged garlic |

The list is `EXCLUDED_CATEGORIES` in `src/catalog-build.ts`, and the seed file repeats it in
`source.excludedCategories`.

The result is committed as `data/catalog.json`, so the shop runs without downloading the 83 MB snapshot. It is a
derivative database of Open Prices made available under the ODbL 1.0; see `data/NOTICE.txt`. Contributor data,
store locations and proof images are not used.

To rebuild the seed file:

```sh
npm run build:catalog -w demo/shop
```

This downloads the snapshot by its pinned revision into `demo/shop/var/cache/` (or reuses a cached copy), checks its
SHA-256 before reading it, and writes `data/catalog.json`. If the digest does not match, it stops with an error and
writes nothing.

The shop loads `data/catalog.json` into its SQLite database the first time it starts with an empty database, and
keeps existing rows after that.
