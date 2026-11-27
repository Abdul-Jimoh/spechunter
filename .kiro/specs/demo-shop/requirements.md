# Requirements Document
## Introduction
The Demo_Shop is a small web shop in `demo/shop/` that SpecHunter hunts. It serves a product page, a search page, a checkout that authorizes a card, charges the payment and places an order, and a simulated confirmation email. It records each of these as OpenTelemetry spans and exports them over OTLP/HTTP to the Hunt_Server. Three Fault_Switches break it on purpose: a slow catalog database, a failing payment gateway and a skipped confirmation email. A Traffic_Generator keeps shopper traffic flowing so the hosted demo always has live data.
This document is also the Demo_Shop's own requirements: the Hunt_Server compiles it with `demo/shop/bindings.json`, so SpecHunter hunts the Kiro spec of the app it watches. Requirement 6 holds the three Hunted_Requirements; every other criterion is reported by the Hunt_Server as unobservable or unbound, which shows the coverage report working on a real spec.
Styling the shop pages, the dashboard, the bugfix-spec writer, the MCP server, the GitHub connection and hosting are out of scope. No real card is charged and no real email is sent.
## Glossary
- **Demo_Shop**: The Node.js and TypeScript web shop in `demo/shop/`, served with `node:http` and no web framework
- **Catalog**: The products the Demo_Shop sells, stored in the Demo_Shop's SQLite database with an id, name, price, Price_Unit, price record count and price date range for each product
- **Catalog_Dataset**: Open Prices, the public price database run by Open Food Facts, published under the Open Database License (ODbL) 1.0
- **Pinned_Snapshot**: The copy of the Catalog_Dataset's `prices.parquet` published on 2026-11-23, identified by its dataset revision and SHA-256 digest
- **Unbranded_Record**: A Catalog_Dataset price record with no barcode and an English category tag, so that it names a kind of product such as bananas rather than a brand
- **Price_Unit**: The quantity a price record is for, per kilogram or per item
- **Sold_Quantity**: What one checkout buys: 1 kg for a product whose Price_Unit is per kilogram, one item for a product priced per item
- **Catalog_Builder**: The script in `demo/shop/` that builds the seed file from the Pinned_Snapshot
- **Excluded_Category**: A Catalog_Dataset category tag on the Catalog_Builder's exclusion list, each with a written reason; the list holds `en:allium-neapolitanum`, because its records are likely mis-tagged garlic
- **Attribution_Text**: The sentence "Contains data from Open Prices (https://prices.openfoodfacts.org), a project of Open Food Facts, available under the Open Database License (ODbL) 1.0 (https://opendatacommons.org/licenses/odbl/1.0/)."
- **Shop_Database**: The Demo_Shop's SQLite database file, holding the Catalog, the placed orders and the Fault_State
- **Payment_Simulator**: The in-process stand-in for a card network and payment gateway; it authorizes and charges without contacting any outside service
- **Email_Simulator**: The in-process stand-in for an email provider; it records that a confirmation email was sent and sends nothing
- **Bindings_File**: `demo/shop/bindings.json`, the SpecHunter binding file that maps the phrases used in Requirement 6 to the Demo_Shop's span names, error conditions and correlation attribute
- **Fault_Switch**: One of three named switches: `slow-db`, `payment-failure` and `skip-email`
- **Fault_State**: Whether each Fault_Switch is on or off
- **Admin_Token**: A shared secret read from an environment variable that the admin endpoint requires as a bearer token
- **Exporter_Config**: The one-line environment setting that points the Demo_Shop's OTLP/HTTP trace exporter at a Hunt_Server
- **Hunt_Server**: SpecHunter's existing `npm run hunt` process (telemetry-hunt spec)
- **Hunted_Requirements**: The three criteria of Requirement 6: Page_Speed_Requirement (6.1), Payment_Requirement (6.2) and Email_Requirement (6.3)
- **Demo_Hunt_Config**: The Hunt_Server settings used with the Demo_Shop: specs directory `.kiro/specs/demo-shop`, the Bindings_File, a Settle_Delay of 10000 ms and a Lookback of 10000 ms
- **Clear_Time**: The time from turning a Fault_Switch off until the Hunt_Server closes the Open_Violation that the Fault_Switch caused
- **Traffic_Generator**: A separate process that sends simulated shopper sessions to a Demo_Shop URL
- **Shopper_Session**: One simulated visit: view one or more product pages, sometimes search, and sometimes check out
- **E2E_Test**: The end-to-end test that starts the Demo_Shop, the Hunt_Server and the Traffic_Generator together and drives the Fault_Switches
## Requirements
### Requirement 1: Serve the Shop Pages
**User Story:** As a judge watching the demo, I want a working shop with real pages, so that the telemetry SpecHunter checks comes from a real app.
#### Acceptance Criteria
1. WHEN a GET request for `/products/{id}` names a product in the Catalog, THE Demo_Shop SHALL respond with status 200 and an HTML page showing the product's name, its price in EUR for its Sold_Quantity, shown as "1 kg" for a product priced per kilogram, the number and date range of the price records behind the price, and a checkout form
2. IF a GET request for `/products/{id}` names no product in the Catalog, THEN THE Demo_Shop SHALL respond with status 404
3. WHEN a GET request for `/search` has a query parameter `q`, THE Demo_Shop SHALL respond with status 200 and an HTML page listing the Catalog products whose name contains `q`, ignoring case
4. WHEN a GET request for `/` arrives, THE Demo_Shop SHALL respond with status 200 and an HTML page linking to every product in the Catalog
5. WHEN a GET request for `/orders/{id}` names a placed order, THE Demo_Shop SHALL respond with status 200 and a confirmation page showing the order id, the product, the Sold_Quantity and the amount charged
6. IF a request targets a path or method the Demo_Shop does not serve, THEN THE Demo_Shop SHALL respond with status 404 or 405
7. THE Demo_Shop SHALL escape every Catalog value and request value it writes into HTML
8. THE Demo_Shop SHALL serve plain HTML pages with no styling beyond browser defaults
### Requirement 2: Keep the Catalog in SQLite
**User Story:** As a developer, I want the catalog in a real database and built from real public data, so that a slow database is a real fault in the request path and no product or price is invented.
#### Acceptance Criteria
1. WHEN the Demo_Shop starts with a Shop_Database that holds no Catalog, THE Demo_Shop SHALL create the tables and load the Catalog from the seed file in `demo/shop/`
2. THE Catalog_Builder SHALL build the seed file only from Unbranded_Records in the Pinned_Snapshot whose currency is EUR
3. WHEN the Catalog_Builder builds a product, THE Catalog_Builder SHALL set the product's Price_Unit to the Price_Unit most common among its category's EUR Unbranded_Records
4. WHEN the Catalog_Builder builds a product, THE Catalog_Builder SHALL set the product's price to the median, rounded to the cent, of its category's EUR Unbranded_Records in that Price_Unit, taking each record's price without discount where the record gives one and its price otherwise
5. WHEN the Catalog_Builder builds a product, THE Catalog_Builder SHALL store in the seed file the number of price records behind the price and the earliest and latest dates of those records
6. IF the downloaded file's SHA-256 digest differs from the Pinned_Snapshot's, THEN THE Catalog_Builder SHALL stop and write no seed file
7. THE repository SHALL hold, next to the seed file, a notice that the seed file is a derivative of the Catalog_Dataset made available under the ODbL 1.0
8. THE Demo_Shop SHALL show the Attribution_Text on every shop page, and the Demo_Shop's README SHALL show the Attribution_Text and explain how the prices were derived
9. WHEN the Demo_Shop starts with a Shop_Database that already holds a Catalog, THE Demo_Shop SHALL keep the existing rows
10. THE Demo_Shop SHALL read products for the product page, the search page and checkout from the Shop_Database on each request
11. THE Demo_Shop SHALL query the Shop_Database with parameterized statements only
12. WHERE the environment variable naming the Shop_Database path is set, THE Demo_Shop SHALL open that file instead of the default path
13. THE Catalog_Builder SHALL build no product from an Excluded_Category and SHALL fill the Catalog from the next categories in its ranking instead
14. THE seed file's source description and the Demo_Shop's README SHALL list every Excluded_Category with its reason
### Requirement 3: Check Out
**User Story:** As a shopper, I want to pay for a product and get an order, so that the shop has a payment path and an order path to watch.
#### Acceptance Criteria
1. WHEN a POST request to `/checkout` names a Catalog product and a card number, THE Demo_Shop SHALL ask the Payment_Simulator to authorize the card for the price of the product's Sold_Quantity
2. WHEN the Payment_Simulator authorizes the card, THE Demo_Shop SHALL ask the Payment_Simulator to charge the authorized amount
3. WHEN the Payment_Simulator charges the payment, THE Demo_Shop SHALL place the order in the Shop_Database and redirect the shopper to the order's confirmation page
4. IF the Payment_Simulator declines the card, THEN THE Demo_Shop SHALL place no order and respond with status 402 and a page saying the card was declined
5. IF the Payment_Simulator fails to charge the payment, THEN THE Demo_Shop SHALL place no order and respond with status 502 and a page saying the payment failed
6. IF a POST request to `/checkout` names no Catalog product or has no card number, THEN THE Demo_Shop SHALL respond with status 400 and place no order
7. THE Payment_Simulator SHALL decline exactly the card numbers listed as declining test cards in the Demo_Shop's documentation and authorize every other card number
8. THE Demo_Shop SHALL store no card number and write no card number to logs or span attributes
### Requirement 4: Send the Confirmation Email
**User Story:** As a shopper, I want a confirmation email after my order, so that the shop has an asynchronous step that can silently go missing.
#### Acceptance Criteria
1. WHEN the Demo_Shop places an order, THE Demo_Shop SHALL ask the Email_Simulator to send an order confirmation for that order after the checkout response is sent
2. WHEN the Email_Simulator sends an order confirmation, THE Email_Simulator SHALL log the order id and send no network traffic
3. IF the Email_Simulator throws while sending, THEN THE Demo_Shop SHALL log the error and keep serving requests
### Requirement 5: Export Traces to SpecHunter
**User Story:** As a developer adopting SpecHunter, I want the shop instrumented with the standard OpenTelemetry SDK and pointed at SpecHunter with one line of config, so that I can do the same in my app.
#### Acceptance Criteria
1. THE Demo_Shop SHALL record its spans with the OpenTelemetry Node.js SDK and export them with the OpenTelemetry OTLP/HTTP trace exporter
2. WHEN the Demo_Shop serves a product page, THE Demo_Shop SHALL record a span with the span name the Bindings_File gives for the product page, covering the request from arrival to the end of the response
3. WHEN the Demo_Shop serves a search, THE Demo_Shop SHALL record a span with the span name `GET /search`
4. WHEN the Demo_Shop authorizes a card, charges a payment, places an order or sends a confirmation email, THE Demo_Shop SHALL record one span for each step with the span name and attributes the Bindings_File gives for that step
5. WHEN the Payment_Simulator fails to charge a payment, THE Demo_Shop SHALL mark the charge span so that it meets the Bindings_File error condition for the payment gateway
6. WHEN the Demo_Shop records an order span or a confirmation email span, THE Demo_Shop SHALL set the correlation attribute named in the Bindings_File to the order id
7. WHEN the Payment_Simulator declines a card, THE Demo_Shop SHALL record no charge span
8. THE Demo_Shop SHALL take the exporter endpoint and headers only from the standard OpenTelemetry environment variables, so that the Exporter_Config is the one line `OTEL_EXPORTER_OTLP_ENDPOINT=<hunt server URL>`, with `OTEL_EXPORTER_OTLP_HEADERS` added on the same line when the Hunt_Server requires an ingest token
9. THE Demo_Shop's README SHALL show the Exporter_Config and explain how to point any Node.js app at a Hunt_Server the same way
10. IF the Hunt_Server is unreachable, THEN THE Demo_Shop SHALL keep serving requests
11. FOR ALL bindings in the Bindings_File, a test SHALL find at least one span with that binding's span name and attributes among the spans the Demo_Shop records for one product page view, one search and one completed checkout (binding contract property)
### Requirement 6: Meet the Shop's Service Levels
**User Story:** As the shop owner, I want fast product pages, reliable payments and a confirmation email for every order, so that shoppers trust the shop. SpecHunter checks these three criteria in production.
#### Acceptance Criteria
1. WHEN a shopper opens the product page, THE system SHALL respond within 2 seconds
2. THE payment gateway SHALL keep the failure rate of payment gateway calls below 5% over any 30-second window
3. WHEN an order is placed, THE system SHALL send a confirmation email within 30 seconds
### Requirement 7: Switch Faults On and Off
**User Story:** As a presenter, I want to break the shop on purpose and fix it again, so that the demo shows each requirement turning red and then clearing.
#### Acceptance Criteria
1. WHILE the `slow-db` Fault_Switch is on, THE Demo_Shop SHALL delay every Catalog query by 2500 ms
2. WHILE the `payment-failure` Fault_Switch is on, THE Payment_Simulator SHALL fail every charge
3. WHILE the `skip-email` Fault_Switch is on, THE Demo_Shop SHALL skip the Email_Simulator for every placed order and record no confirmation email span
4. WHILE every Fault_Switch is off, THE Demo_Shop SHALL behave as Requirements 1 to 5 describe with no added delay or failure
5. WHEN a request to the admin endpoint carries an `Authorization` header equal to `Bearer ` followed by the Admin_Token, THE Demo_Shop SHALL turn the named Fault_Switch on or off as the request asks and respond with the full Fault_State
6. WHEN an authorized GET request reaches the admin endpoint, THE Demo_Shop SHALL respond with the full Fault_State
7. IF a request to the admin endpoint lacks a valid Admin_Token, THEN THE Demo_Shop SHALL respond with status 401 and leave the Fault_State unchanged
8. IF no Admin_Token is configured, THEN THE Demo_Shop SHALL refuse every request to the admin endpoint and leave the Fault_State unchanged
9. IF a request to the admin endpoint names an unknown Fault_Switch or has a malformed body, THEN THE Demo_Shop SHALL respond with status 400 and leave the Fault_State unchanged
10. WHEN the Demo_Shop changes the Fault_State, THE Demo_Shop SHALL store it in the Shop_Database before responding
11. WHEN the Demo_Shop starts, THE Demo_Shop SHALL restore the Fault_State stored in the Shop_Database
12. WHEN the Demo_Shop changes the Fault_State, THE Demo_Shop SHALL apply the new state to every request that arrives after the response
13. THE Demo_Shop SHALL compare the Admin_Token in constant time and write no Admin_Token to logs
14. WHILE the `slow-db` Fault_Switch is on, THE Demo_Shop SHALL leave the Payment_Simulator and the Email_Simulator undelayed
### Requirement 8: Keep Traffic Flowing
**User Story:** As a judge opening the hosted demo, I want live shopper traffic already running, so that the dashboard shows current data without me generating any.
#### Acceptance Criteria
1. WHEN the Traffic_Generator starts with a Demo_Shop URL, THE Traffic_Generator SHALL run Shopper_Sessions against that URL until it is stopped
2. WHEN the Traffic_Generator runs a Shopper_Session, THE Traffic_Generator SHALL pick the products, search terms, card numbers and pauses between steps at random from configured ranges
3. THE Traffic_Generator SHALL use a declining test card in a configured share of checkouts, 3% unless configured, spread so that any run of consecutive checkouts holds at most one more declined checkout than that share of the run, rounded up
4. WHILE the Traffic_Generator runs with its default settings, THE Traffic_Generator SHALL start 90 buyer sessions per minute, so that every 30-second window holds at least 20 planned payment charges, counting each charge at its buyer's start time plus the planned steps and pauses before it and leaving out declined checkouts
5. THE Traffic_Generator SHALL run Shopper_Sessions concurrently, starting each one on its schedule without waiting for earlier sessions to finish, up to a configured maximum of sessions in flight, so that the checkout rate in 8.4 holds while the `slow-db` Fault_Switch is on
6. THE Traffic_Generator SHALL never call the admin endpoint
7. IF a request from the Traffic_Generator fails or times out, THEN THE Traffic_Generator SHALL log the failure and keep running Shopper_Sessions
8. WHEN the Traffic_Generator receives SIGINT or SIGTERM, THE Traffic_Generator SHALL stop starting Shopper_Sessions and exit
### Requirement 9: Hunt the Shop's Own Spec
**User Story:** As a judge, I want SpecHunter to check the same Kiro spec the shop was built from, so that the demo shows specs living on in production.
#### Acceptance Criteria
1. WHEN the Hunt_Server starts with the Demo_Hunt_Config, THE Hunt_Server SHALL compile exactly three checks from this document: a latency check for the Page_Speed_Requirement, an error-rate check for the Payment_Requirement and a sequence check for the Email_Requirement
2. WHEN the Hunt_Server starts with the Demo_Hunt_Config, THE Hunt_Server SHALL report every other criterion in this document as unobservable or unbound, with no parse errors and no compile errors
3. THE repository SHALL hold a test that compiles this document with the Bindings_File and asserts the outcome in 9.1 and 9.2
4. THE repository SHALL hold one documented command that starts the Hunt_Server with the Demo_Hunt_Config, the Demo_Shop and the Traffic_Generator together
### Requirement 10: Prove Each Fault End to End
**User Story:** As a SpecHunter developer, I want a test that runs the real shop and the real hunt server, so that the demo cannot silently stop working.
#### Acceptance Criteria
1. WHEN the E2E_Test turns one Fault_Switch on, THE E2E_Test SHALL assert that the Hunt_Server opens exactly one Violation and that the Violation is on the matching Hunted_Requirement: `slow-db` on the Page_Speed_Requirement, `payment-failure` on the Payment_Requirement and `skip-email` on the Email_Requirement
2. WHILE one Fault_Switch is on, THE E2E_Test SHALL assert that the other two Hunted_Requirements have no Open_Violation
3. WHEN the E2E_Test turns the Fault_Switch off, THE E2E_Test SHALL assert that the Hunt_Server closes the Violation with a Clear_Time of at most 60 seconds
4. WHEN the E2E_Test asserts an open Violation, THE E2E_Test SHALL assert that the Violation's evidence names at least one trace the Demo_Shop exported
5. THE E2E_Test SHALL run the Demo_Shop, the Hunt_Server and the Traffic_Generator as separate processes with the Demo_Hunt_Config and real OTLP/HTTP export between them
6. THE E2E_Test SHALL run with its own documented command and stay out of `npm test`, because it waits on real time windows for several minutes
7. WHEN the E2E_Test finishes or fails, THE E2E_Test SHALL stop every process it started and delete the database files it created
