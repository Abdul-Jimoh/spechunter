# Writing watchable requirements

A requirement is watchable when SpecHunter can compile it into a check. This page shows how to write one of each
shape.

## Latency

```text
WHEN a shopper opens the product page, THE system SHALL respond within 2 seconds
```

- Put the timing as "within" plus a number and a unit: `ms`, `milliseconds`, `s`, `seconds`, `m` or `minutes`.
- Start the response with a completion verb such as "respond" or "load". Otherwise a WHEN clause makes it a
  sequence.
- The trigger phrase ("the product page") must match a key in the bindings file.

## Error rate

```text
THE payment gateway SHALL keep the failure rate of payment gateway calls below 5% over any 30-second window
```

- Give the ceiling as a percentage.
- Give the window as "over N seconds", "over any N-minute window" or "per N hours".
- Use a failure word: "fail", "error" or "unsuccessful".
- Name the operation as the system ("THE payment gateway"). With a generic name such as "THE system", SpecHunter
  reads the operation from the response instead.

## Sequence

```text
WHEN an order is placed, THE system SHALL send a confirmation email within 30 seconds
```

- The trigger ("an order") and the response ("a confirmation email") must each match a binding key.
- Both bindings should share a correlation attribute, such as `order.id`, so each trigger pairs with its own
  response.

## What stays unobservable

- No number: "THE system SHALL respond quickly" gets the reason "ambiguous timing constraint".
- A percentile: "within 300 ms for 99% of requests", "p99" or "95th percentile" gets the reason "percentile
  latency is not supported", because a latency check bounds every call.
- No measurable outcome: "THE system SHALL be easy to use" matches no shape.
- A `FOR ALL` property line is skipped.

SpecHunter lists these instead of hiding them. The Lab page shows them with their reasons.

## Check your file

```sh
npm run checks -- path/to/requirements.md
```

The command exits with code 0 when the file has no parse or compile errors, and 1 when it has some. When the Kiro
agent saves a `requirements.md`, the hook in `.kiro/hooks/recompile-on-save.json` runs it for you.
