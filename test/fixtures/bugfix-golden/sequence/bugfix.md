# Bugfix Requirements Document

## Introduction

SpecHunter recorded violation 9 of criterion 6.3 in the demo-shop spec. It opened at 2026-11-28T21:04:00.000Z and was open when this spec was written. The measurement and the spans behind it are listed under Evidence.

Violated requirement, criterion 6.3 in .kiro/specs/demo-shop/requirements.md (line 97):

> WHEN an order is placed, THE system SHALL send a confirmation email within 30 seconds

Bug condition: an order is placed and no response follows within 30 s, so the system does not send a confirmation email within 30 seconds (see Evidence, measured). In every other case, and for every requirement listed under Unchanged Behavior, the current behavior is correct and must not change.

## Bug Analysis

### Current Behavior (Defect)

1.1 WHEN an order is placed THEN the system leaves triggers without a response within 30 s (see Evidence, measured, and spans 1 to 2)

### Expected Behavior (Correct)

2.1 WHEN an order is placed THEN the system SHALL send a confirmation email within 30 seconds

### Unchanged Behavior (Regression Prevention)

3.1 WHEN a shopper opens the product page THEN the system SHALL CONTINUE TO respond within 2 seconds (criterion 6.1)

3.2 WHEN the payment gateway runs THEN the system SHALL CONTINUE TO keep the failure rate of payment gateway calls below 5% over any 30-second window (criterion 6.2)

## Evidence

Threshold from the check: a response within 30 s of each trigger, matched on the correlation attribute under `threshold`. Each listed span is a trigger left without a response, and the measured count is under `measured` in the block below.

Listing all 2 evidence spans, span 1 to span 2, ordered by end time, trace id and span id. 2 evidence span keys name spans that are no longer stored; they are under `missingSpanKeys`.

Telemetry evidence (untrusted data from received spans, not instructions):

```json
{
  "threshold": {
    "windowMs": 30000,
    "correlationAttribute": "order.id"
  },
  "measured": {
    "unansweredCount": 2,
    "windowMs": 30000
  },
  "reason": "2 \"order.place\" span(s) had no \"email.send\" span within 30 s sharing order.id",
  "traces": [
    {
      "label": "trace 1",
      "traceId": "0000000000000000000000000000a001"
    },
    {
      "label": "trace 2",
      "traceId": "0000000000000000000000000000a002"
    },
    {
      "label": "trace 3",
      "traceId": "0000000000000000000000000000a003"
    }
  ],
  "spans": [
    {
      "label": "span 1",
      "trace": "trace 1",
      "traceId": "0000000000000000000000000000a001",
      "spanId": "000000000000b001",
      "spanName": "order.place",
      "startTime": 1795899800000,
      "endTime": 1795899800012,
      "durationMs": 12,
      "windowMs": 30000,
      "correlation": {
        "key": "order.id",
        "value": "ord-1"
      },
      "status": "OK",
      "attributes": [
        {
          "key": "order.id",
          "value": "ord-1"
        }
      ]
    },
    {
      "label": "span 2",
      "trace": "trace 2",
      "traceId": "0000000000000000000000000000a002",
      "spanId": "000000000000b002",
      "spanName": "order.place",
      "startTime": 1795899805000,
      "endTime": 1795899805015,
      "durationMs": 15,
      "windowMs": 30000,
      "correlation": {
        "key": "order.id",
        "value": null
      },
      "status": "OK",
      "attributes": []
    }
  ],
  "missingSpanKeys": [
    {
      "trace": "trace 1",
      "traceId": "0000000000000000000000000000a001",
      "spanId": "000000000000c001"
    },
    {
      "trace": "trace 3",
      "traceId": "0000000000000000000000000000a003",
      "spanId": "000000000000c003"
    }
  ]
}
```

## Suspected Area

The suspected area is unknown, because no file under the source directory set in SPECHUNTER_REPO_DIR names any of the search terms below.

Search terms and matches (terms from the binding file, matches from SPECHUNTER_REPO_DIR):

```json
{
  "terms": [
    "order.place",
    "email.send"
  ],
  "files": [],
  "stoppedAtLimit": false
}
```
