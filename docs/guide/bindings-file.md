# Bindings file

The bindings file maps the phrases used in requirements to the spans your app produces. The hunt server reads it from
`SPECHUNTER_BINDINGS_FILE`. The demo shop's file is `demo/shop/bindings.json`.

## Example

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

## Fields

| Field | Meaning |
| --- | --- |
| `version` | required, a string |
| `bindings` | required, an object from phrase to binding |
| `spanName` | required in each binding, the span name to match |
| `attributes` | optional list of `{ "key", "value" }` filters; a filter without a value only needs the key to be present |
| `errorCondition` | optional rule that marks a span as failed, for error-rate checks |
| `correlationAttribute` | optional attribute that pairs a trigger span with its response span, for sequence checks |
| `completionVerbs` | optional top-level list of single words added to the completion verbs |

## Error condition

Without `errorCondition`, a span fails when its status is ERROR. With it, a span fails when the rule holds. The rule
names an `attribute` and exactly one of `equals`, `notEquals`, `gte` or `lte`:

```json
{ "spanName": "payment.charge", "errorCondition": { "attribute": "http.response.status_code", "gte": 500 } }
```

## How a phrase finds its binding

Matching ignores case and extra spaces. A key matches when it appears in the clause as whole words. The longest
matching key wins. Two matching keys of the same length are an error; rename one.

## Map spec folders to binding files

`npm run checks` picks the binding file from `spec-bindings.json`, which maps a spec folder name to a binding file:

```json
{ "demo-shop": "demo/shop/bindings.json" }
```

A spec with no entry is compiled with an empty binding file, so all its criteria show as unbound.
