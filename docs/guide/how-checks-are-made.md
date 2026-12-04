# How checks are made

SpecHunter turns requirements written in EARS form into checks over OpenTelemetry spans. The path is: parse, classify,
bind, evaluate.

## Parse

The hunt server reads every `requirements.md` under `SPECHUNTER_SPECS_DIR` (default `.kiro/specs`). The parser looks
for headings like `### Requirement 6` and the numbered lines under them. Each numbered line with `SHALL` is one
criterion, numbered like `6.2`.

The parser knows the EARS patterns:

| Pattern | Form |
| --- | --- |
| Ubiquitous | THE system SHALL response |
| Event-driven | WHEN trigger, THE system SHALL response |
| State-driven | WHILE state, THE system SHALL response |
| Unwanted event | IF condition, THEN THE system SHALL response |
| Optional feature | WHERE feature, THE system SHALL response |
| Complex | a mix of the clauses above |

A line starting with `FOR ALL` is a property statement. The parser skips it on purpose.

## Classify

Each criterion gets one of three check shapes, or none:

- **Sequence.** The response has a timing such as "within 30 seconds", there is a WHEN or IF trigger, and the
  response does not start with a completion verb (`respond`, `complete`, `return`, `finish`, `load`). The check
  waits for the response event after each trigger event.
- **Latency.** The response has a timing and is not a sequence. The check measures span duration against the
  timing.
- **Error rate.** The response has no timing but has a percentage or "below", "fewer than" or "less than"; a window
  such as "over any 30-second window" or "per 5 minutes"; and a failure word ("fail", "error", "unsuccessful"). The
  check counts failing spans in each window. It judges a window only once it holds at least 20 calls.

A criterion with no shape is listed as unobservable, with its reason. A response with a vague timing word such as
"quickly" or "promptly" gets the reason "ambiguous timing constraint".
A latency criterion that bounds only a share of the calls ("for 99% of requests", "p99", "95th percentile") gets
the reason "percentile latency is not supported", because a latency check bounds every call.

## Bind

A check needs to know which spans to read. The bindings file maps phrases used in requirements to span names. See
[Bindings file](/docs/bindings-file).

A criterion whose phrase matches no binding is listed as unbound. A phrase that matches two keys of the same length
is a compile error.

To see what one file compiles to, run:

```sh
npm run checks -- .kiro/specs/demo-shop/requirements.md
```

It prints the checks of each shape, the unobservable and unbound criteria, and any errors. It writes nothing.

## Evaluate

The hunt server stores incoming spans in SQLite and evaluates each check over rolling windows.
`SPECHUNTER_SETTLE_MS` sets how long it waits before judging a moment, so late spans can arrive.
`SPECHUNTER_LOOKBACK_MS` sets how far back a window reaches.

A violation opens when a window breaks the check. It keeps the traces of the spans that broke it. It grows while the
check keeps failing, and closes when the check passes again.
