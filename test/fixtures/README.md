# Test fixtures

Synthetic test data for SpecHunter's tests. The top-level files were written by hand before the demo shop in
`demo/shop` existed, and describe a web shop of their own. None of it is real production data or real telemetry.

- `requirements.md`: EARS requirements covering all six patterns, plus two unobservable requirements, one unbound
  requirement and one `FOR ALL` property line.
- `bindings.json`: maps the requirement phrases to span names, including two error-condition rules
  (`http.status_code >= 500` and `payment.result == "declined"`) and an `order.id` correlation.
- `traces.json`: a `TraceSpan[]` with compliant and violating spans for each check shape: one slow product page, a
  burst of payment 5xx responses, and an order that never got a confirmation email.

- `kiro-bugfix-sample/`: a `bugfix.md` and `.config.kiro` made with Kiro's own Bug Fix workflow.
  `test/bugfix/kiro-sample.test.ts` checks that a written bugfix spec has the same headings and line forms.
- `bugfix-golden/`: the expected `bugfix.md` and `.config.kiro` for a latency, an error-rate and a sequence
  violation, compared by `test/bugfix/writer.test.ts`.

`test/fixtures.test.ts` runs the top-level files through the parser, compiler and reference evaluator and checks which requirements
pass and which are violated.
