# Test fixtures

Synthetic test data, written by hand for SpecHunter's tests. It describes the planned demo web shop, which does not
exist yet. None of it is real production data or real telemetry.

- `requirements.md`: EARS requirements covering all six patterns, plus two unobservable requirements, one unbound
  requirement and one `FOR ALL` property line.
- `bindings.json`: maps the requirement phrases to span names, including two error-condition rules
  (`http.status_code >= 500` and `payment.result == "declined"`) and an `order.id` correlation.
- `traces.json`: a `TraceSpan[]` with compliant and violating spans for each check shape: one slow product page, a
  burst of payment 5xx responses, and an order that never got a confirmation email.

`test/fixtures.test.ts` runs them through the parser, compiler and reference evaluator and checks which requirements
pass and which are violated.
