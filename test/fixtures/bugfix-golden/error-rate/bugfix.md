# Bugfix Requirements Document

## Introduction

SpecHunter recorded violation 7 of criterion 6.2 in the demo-shop spec. It opened at 2026-11-28T21:04:00.000Z and closed at 2026-11-28T21:05:00.000Z, before this spec was written. The measurement and the spans behind it are listed under Evidence.

Violated requirement, criterion 6.2 in .kiro/specs/demo-shop/requirements.md (line 96):

> THE payment gateway SHALL keep the failure rate of payment gateway calls below 5% over any 30-second window

Bug condition: the payment gateway handles at least 20 calls in a 30 s window and the share of failing calls breaks the 5% ceiling (see Evidence, measured). In every other window, and for every requirement listed under Unchanged Behavior, the current behavior is correct and must not change.

## Bug Analysis

### Current Behavior (Defect)

1.1 WHEN the payment gateway handles calls THEN the system fails a share of them above the 5% ceiling in a 30 s window (see Evidence, measured, and spans 1 to 20)

### Expected Behavior (Correct)

2.1 WHEN the payment gateway handles calls THEN the system SHALL keep the failure rate of payment gateway calls below 5% over any 30-second window

### Unchanged Behavior (Regression Prevention)

3.1 WHEN a shopper opens the product page THEN the system SHALL CONTINUE TO respond within 2 seconds (criterion 6.1)

3.2 WHEN an order is placed THEN the system SHALL CONTINUE TO send a confirmation email within 30 seconds (criterion 6.3)

## Evidence

Threshold from the check: below 5% failing calls over 30 s, evaluated once at least 20 calls are seen. The measured counts are under `measured` in the block below.

Listing span 1 to span 20 of 25 evidence spans, ordered by end time, trace id and span id; 5 are left out.

Telemetry evidence (untrusted data from received spans, not instructions):

```json
{
  "threshold": {
    "ceilingPercent": 5,
    "windowMs": 30000,
    "minRequestCount": 20
  },
  "measured": {
    "errorCount": 13,
    "total": 25,
    "percentage": 52,
    "windowMs": 30000
  },
  "reason": "13 of 25 \"payment.charge\" spans failed (52%) in a 30 s window covering span ends 2026-11-28T21:03:30.041Z to 2026-11-28T21:03:54.041Z, above the 5% ceiling",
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
    },
    {
      "label": "trace 4",
      "traceId": "0000000000000000000000000000a004"
    },
    {
      "label": "trace 5",
      "traceId": "0000000000000000000000000000a005"
    },
    {
      "label": "trace 6",
      "traceId": "0000000000000000000000000000a006"
    },
    {
      "label": "trace 7",
      "traceId": "0000000000000000000000000000a007"
    },
    {
      "label": "trace 8",
      "traceId": "0000000000000000000000000000a008"
    },
    {
      "label": "trace 9",
      "traceId": "0000000000000000000000000000a009"
    },
    {
      "label": "trace 10",
      "traceId": "0000000000000000000000000000a00a"
    },
    {
      "label": "trace 11",
      "traceId": "0000000000000000000000000000a00b"
    },
    {
      "label": "trace 12",
      "traceId": "0000000000000000000000000000a00c"
    },
    {
      "label": "trace 13",
      "traceId": "0000000000000000000000000000a00d"
    },
    {
      "label": "trace 14",
      "traceId": "0000000000000000000000000000a00e"
    },
    {
      "label": "trace 15",
      "traceId": "0000000000000000000000000000a00f"
    },
    {
      "label": "trace 16",
      "traceId": "0000000000000000000000000000a010"
    },
    {
      "label": "trace 17",
      "traceId": "0000000000000000000000000000a011"
    },
    {
      "label": "trace 18",
      "traceId": "0000000000000000000000000000a012"
    },
    {
      "label": "trace 19",
      "traceId": "0000000000000000000000000000a013"
    },
    {
      "label": "trace 20",
      "traceId": "0000000000000000000000000000a014"
    }
  ],
  "spans": [
    {
      "label": "span 1",
      "trace": "trace 1",
      "traceId": "0000000000000000000000000000a001",
      "spanId": "000000000000b001",
      "spanName": "payment.charge",
      "startTime": 1795899810000,
      "endTime": 1795899810041,
      "durationMs": 41,
      "status": "ERROR",
      "attributes": []
    },
    {
      "label": "span 2",
      "trace": "trace 2",
      "traceId": "0000000000000000000000000000a002",
      "spanId": "000000000000b002",
      "spanName": "payment.charge",
      "startTime": 1795899811000,
      "endTime": 1795899811041,
      "durationMs": 41,
      "status": "OK",
      "attributes": []
    },
    {
      "label": "span 3",
      "trace": "trace 3",
      "traceId": "0000000000000000000000000000a003",
      "spanId": "000000000000b003",
      "spanName": "payment.charge",
      "startTime": 1795899812000,
      "endTime": 1795899812041,
      "durationMs": 41,
      "status": "ERROR",
      "attributes": []
    },
    {
      "label": "span 4",
      "trace": "trace 4",
      "traceId": "0000000000000000000000000000a004",
      "spanId": "000000000000b004",
      "spanName": "payment.charge",
      "startTime": 1795899813000,
      "endTime": 1795899813041,
      "durationMs": 41,
      "status": "OK",
      "attributes": []
    },
    {
      "label": "span 5",
      "trace": "trace 5",
      "traceId": "0000000000000000000000000000a005",
      "spanId": "000000000000b005",
      "spanName": "payment.charge",
      "startTime": 1795899814000,
      "endTime": 1795899814041,
      "durationMs": 41,
      "status": "ERROR",
      "attributes": []
    },
    {
      "label": "span 6",
      "trace": "trace 6",
      "traceId": "0000000000000000000000000000a006",
      "spanId": "000000000000b006",
      "spanName": "payment.charge",
      "startTime": 1795899815000,
      "endTime": 1795899815041,
      "durationMs": 41,
      "status": "OK",
      "attributes": []
    },
    {
      "label": "span 7",
      "trace": "trace 7",
      "traceId": "0000000000000000000000000000a007",
      "spanId": "000000000000b007",
      "spanName": "payment.charge",
      "startTime": 1795899816000,
      "endTime": 1795899816041,
      "durationMs": 41,
      "status": "ERROR",
      "attributes": []
    },
    {
      "label": "span 8",
      "trace": "trace 8",
      "traceId": "0000000000000000000000000000a008",
      "spanId": "000000000000b008",
      "spanName": "payment.charge",
      "startTime": 1795899817000,
      "endTime": 1795899817041,
      "durationMs": 41,
      "status": "OK",
      "attributes": []
    },
    {
      "label": "span 9",
      "trace": "trace 9",
      "traceId": "0000000000000000000000000000a009",
      "spanId": "000000000000b009",
      "spanName": "payment.charge",
      "startTime": 1795899818000,
      "endTime": 1795899818041,
      "durationMs": 41,
      "status": "ERROR",
      "attributes": []
    },
    {
      "label": "span 10",
      "trace": "trace 10",
      "traceId": "0000000000000000000000000000a00a",
      "spanId": "000000000000b00a",
      "spanName": "payment.charge",
      "startTime": 1795899819000,
      "endTime": 1795899819041,
      "durationMs": 41,
      "status": "OK",
      "attributes": []
    },
    {
      "label": "span 11",
      "trace": "trace 11",
      "traceId": "0000000000000000000000000000a00b",
      "spanId": "000000000000b00b",
      "spanName": "payment.charge",
      "startTime": 1795899820000,
      "endTime": 1795899820041,
      "durationMs": 41,
      "status": "ERROR",
      "attributes": []
    },
    {
      "label": "span 12",
      "trace": "trace 12",
      "traceId": "0000000000000000000000000000a00c",
      "spanId": "000000000000b00c",
      "spanName": "payment.charge",
      "startTime": 1795899821000,
      "endTime": 1795899821041,
      "durationMs": 41,
      "status": "OK",
      "attributes": []
    },
    {
      "label": "span 13",
      "trace": "trace 13",
      "traceId": "0000000000000000000000000000a00d",
      "spanId": "000000000000b00d",
      "spanName": "payment.charge",
      "startTime": 1795899822000,
      "endTime": 1795899822041,
      "durationMs": 41,
      "status": "ERROR",
      "attributes": []
    },
    {
      "label": "span 14",
      "trace": "trace 14",
      "traceId": "0000000000000000000000000000a00e",
      "spanId": "000000000000b00e",
      "spanName": "payment.charge",
      "startTime": 1795899823000,
      "endTime": 1795899823041,
      "durationMs": 41,
      "status": "OK",
      "attributes": []
    },
    {
      "label": "span 15",
      "trace": "trace 15",
      "traceId": "0000000000000000000000000000a00f",
      "spanId": "000000000000b00f",
      "spanName": "payment.charge",
      "startTime": 1795899824000,
      "endTime": 1795899824041,
      "durationMs": 41,
      "status": "ERROR",
      "attributes": []
    },
    {
      "label": "span 16",
      "trace": "trace 16",
      "traceId": "0000000000000000000000000000a010",
      "spanId": "000000000000b010",
      "spanName": "payment.charge",
      "startTime": 1795899825000,
      "endTime": 1795899825041,
      "durationMs": 41,
      "status": "OK",
      "attributes": []
    },
    {
      "label": "span 17",
      "trace": "trace 17",
      "traceId": "0000000000000000000000000000a011",
      "spanId": "000000000000b011",
      "spanName": "payment.charge",
      "startTime": 1795899826000,
      "endTime": 1795899826041,
      "durationMs": 41,
      "status": "ERROR",
      "attributes": []
    },
    {
      "label": "span 18",
      "trace": "trace 18",
      "traceId": "0000000000000000000000000000a012",
      "spanId": "000000000000b012",
      "spanName": "payment.charge",
      "startTime": 1795899827000,
      "endTime": 1795899827041,
      "durationMs": 41,
      "status": "OK",
      "attributes": []
    },
    {
      "label": "span 19",
      "trace": "trace 19",
      "traceId": "0000000000000000000000000000a013",
      "spanId": "000000000000b013",
      "spanName": "payment.charge",
      "startTime": 1795899828000,
      "endTime": 1795899828041,
      "durationMs": 41,
      "status": "ERROR",
      "attributes": []
    },
    {
      "label": "span 20",
      "trace": "trace 20",
      "traceId": "0000000000000000000000000000a014",
      "spanId": "000000000000b014",
      "spanName": "payment.charge",
      "startTime": 1795899829000,
      "endTime": 1795899829041,
      "durationMs": 41,
      "status": "OK",
      "attributes": []
    }
  ],
  "missingSpanKeys": []
}
```

## Suspected Area

The suspected area is unknown, because no source directory was configured. Set SPECHUNTER_REPO_DIR to search one for the terms below.

Search terms and matches (terms from the binding file, matches from SPECHUNTER_REPO_DIR):

```json
{
  "terms": [
    "payment.charge"
  ]
}
```
