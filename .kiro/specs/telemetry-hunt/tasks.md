# Implementation Plan: Telemetry Hunt

## Overview

The plan builds Telemetry Hunt from the inside out: dependencies and vendored proto files first, then the pure Span_Mapper and the pure half of the OTLP_Encoder, then the JSON and protobuf wire codecs (which the round-trip properties need), then the HTTP receiver. After that come the Hunt_Store on `node:sqlite`, the pure window and violation rules, the Hunt_Runner, and the Hunt_Server entry point. Every pure module gets its design property tests next to it. `evaluate()` in `src/evaluator/reference.ts` is used unchanged throughout.

## Tasks

- [x] 1. Add dependencies, vendored proto files and shared types
  - Install `protobufjs` (7.x, or 8.x if it installs cleanly on Node 22) as a runtime dependency; add `"engines": { "node": ">=22.13" }` to `package.json`
  - Vendor the four OTLP files listed in design.md "Vendored Proto Files" from `open-telemetry/opentelemetry-proto` at one release tag (use the latest release tag; do not use `main`), keeping the Apache-2.0 headers, and `google/rpc/status.proto` from `googleapis` at one pinned commit
  - Vendor `examples/trace.json` from `open-telemetry/opentelemetry-proto` at the same release tag as the `.proto` files into `proto/examples/trace.json`, unchanged
  - Write `proto/README.md` naming both source repositories, the tag and the commit, the vendored example file, and the licence
  - `.gitignore` ignores `*.md`: add `!proto/README.md`; also add `*.db-wal` and `*.db-shm` next to the existing `*.db`
  - Confirm with `git check-ignore -v proto/examples/trace.json proto/README.md` that neither file is ignored; if a rule matches, add a `!` exception for it
  - Create `src/otlp/decoded.ts` with the `DecodedExport`, `DecodedResourceSpans`, `DecodedScopeSpans`, `DecodedSpan`, `DecodedKeyValue`, `DecodedAnyValue` and `DecodeError` types from design.md section 1
  - Confirm `npm test` still passes
  - _Requirements: 1.2, 3.18_

- [x] 2. Implement the Span_Mapper and the pure OTLP_Encoder half
  - [x] 2.1 Implement `mapExport` in `src/otlp/mapper.ts`
    - Follow every row of the design.md section 2 rules table: rejection order and message (with the `resourceSpans[i].scopeSpans[j].spans[k]` path), lowercase hex ids, `name`, exact ns-to-ms conversion through the decimal string, parent id present only when non-empty, status codes (unknown → UNSET), attribute kinds (safe int → number, unsafe int → decimal string, array/kvlist → JSON text of the plain form, bytes → base64, double `-0` → `0`, empty → attribute absent), resource attributes first then span attributes with `Object.fromEntries`
    - No `node:*` imports, no clock, no environment reads; write a local base64 helper that does not use `Buffer`
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 3.10, 3.11, 3.12, 3.13, 3.14, 3.15, 3.16, 3.17, 3.18_

  - [x] 2.2 Implement `toDecodedExport` in `src/otlp/encoder.ts`
    - One resource with no resource attributes, one scope; ids parsed from hex; whole ms → `BigInt(ms) * 1_000_000n`, fractional ms through the decimal string to the nearest ns
    - Attributes per Requirement 4.2: string → `string`, boolean → `bool`, safe integer → `int`, any other finite number (including integers above 2^53) → `double`
    - Status UNSET or absent → no status code, OK → 1, ERROR → 2
    - Leave `encodeSpans` for task 3.3; this module stays free of `node:*` imports
    - _Requirements: 4.1, 4.2_

  - [x] 2.3 Write OTLP test arbitraries in `test/otlp/arbitraries.ts`
    - Valid TraceSpan arbitrary as defined in design.md "Correctness Properties" (32/16 lowercase hex non-zero ids, optional parent id, `endTime >= startTime >= 0`, attribute keys including `__proto__`, values strings, booleans or finite non-`-0` numbers), with options for whole-ms times, status always set, and integers outside the safe range
    - `DecodedAnyValue` arbitrary over every kind, with int values drawn around ±2^53
    - `DecodedExport` arbitrary with a bad-id and bad-time variant (id lengths 0, 15, 16, 17 bytes, all-zero ids, end before start)
    - _Requirements: 3.15, 3.16, 3.17, 3.19, 4.3_

  - [x] 2.4 Write property test for span field mapping
    - **Property 3: Span fields follow the mapping rules**
    - **Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.18**
    - File: `test/otlp/mapper.property.test.ts`; at least 100 runs; tag `// Feature: telemetry-hunt, Property 3: ...`

  - [x] 2.5 Write property test for attribute mapping
    - **Property 4: Attributes follow the mapping rules**
    - **Validates: Requirements 3.9, 3.10, 3.11, 3.12, 3.13, 3.14**
    - File: `test/otlp/mapper.property.test.ts`; at least 100 runs; tagged

  - [x] 2.6 Write property test for rejected spans
    - **Property 5: Rejected spans are exactly the invalid ones**
    - **Validates: Requirements 3.15, 3.16, 3.17, 1.4**
    - File: `test/otlp/mapper.property.test.ts`; also assert `firstRejection` is set exactly when `rejected > 0`; at least 100 runs; tagged

- [x] 3. Implement the OTLP wire codecs and `encodeSpans`
  - [x] 3.1 Implement the OTLP JSON codec in `src/otlp/json.ts`
    - `decodeJsonExport`, `encodeJsonExport`, `encodeJsonResponse`, `encodeJsonStatus` following the JSON decoding rules in design.md section 1: lowerCamelCase fields, unknown fields ignored, proto3 defaults, hex ids (case-insensitive, odd length or non-hex is a decode error), int64 as decimal string or JSON integer via `BigInt`, `doubleValue` names `NaN`/`Infinity`/`-Infinity`, base64 bytes, status code as integer or enum name
    - A known field with the wrong JSON type returns a `DecodeError` whose message names the JSON path
    - Encoding writes int64 fields and `partialSuccess.rejectedSpans` as decimal strings; a response with no rejections is `{}`
    - _Requirements: 1.1, 1.3, 1.4, 2.4, 2.8_

  - [x] 3.2 Implement the OTLP protobuf codec in `src/otlp/protobuf.ts`
    - Load the vendored files once with `protobuf.loadSync`, resolving `proto/` from `new URL('../../proto/', import.meta.url)`
    - `decodeProtobufExport` uses `decode` then `toObject(msg, { longs: String, oneofs: true })` and converts to `DecodedExport`; any exception becomes a `DecodeError`
    - `encodeProtobufExport`, `encodeProtobufResponse` (empty message when no rejections) and `encodeProtobufStatus`
    - _Requirements: 1.2, 1.3, 1.4, 2.4, 2.8_

  - [x] 3.3 Add `encodeSpans(spans, encoding)` to `src/otlp/encoder.ts`
    - `toDecodedExport` followed by `encodeJsonExport` or `encodeProtobufExport`
    - _Requirements: 4.1_

  - [x] 3.4 Write property test for the encoding round trip
    - **Property 1: OTLP encoding round trip**
    - **Validates: Requirements 4.1, 4.2, 4.3**
    - File: `test/otlp/encoder.property.test.ts`; both encodings; whole-ms times, status set; also assert the value kind `toDecodedExport` picks for each attribute; at least 100 runs; tagged

  - [x] 3.5 Write property test for JSON and protobuf equivalence
    - **Property 2: JSON and protobuf give the same spans**
    - **Validates: Requirements 3.19, 1.1, 1.2**
    - File: `test/otlp/encoder.property.test.ts`; include fractional-ms times and integers outside the safe range; at least 100 runs; tagged

  - [x] 3.6 Write fixed-example codec tests
    - `test/otlp/json.test.ts`: enum-name status codes, JSON-number int64, `"NaN"` doubles, bad hex id, wrong-type field with its path in the message, `{}` response
    - `test/otlp/json.test.ts`: read the vendored official example `proto/examples/trace.json` (opentelemetry-proto, same pinned tag as the `.proto` files), decode it with `decodeJsonExport`, map it with `mapExport`, and assert exactly one TraceSpan equal to the one in design.md "Testing Strategy": `traceId` `5b8efff798038103d269b633813fc60c`, `spanId` `eee19b7ec3c1b174`, `parentSpanId` `eee19b7ec3c1b173` (all lowercased from the file's uppercase hex), `spanName` `I'm a server span`, `startTime` 1544712660000 and `endTime` 1544712661000 (from the int64 decimal strings), `status` `UNSET`, and `attributes` `{ "service.name": "my.service", "my.span.attr": "some value" }`; no spans rejected
    - `test/otlp/protobuf.test.ts`: truncated bytes give a `DecodeError`; a `google.rpc.Status` encodes and decodes with its code and message
    - _Requirements: 1.1, 2.4, 2.8, 3.1, 3.2, 3.3, 3.4, 3.6, 3.9, 3.14_

- [x] 4. Implement the OTLP_Receiver
  - [x] 4.1 Implement `createReceiver`, `parseMediaType` and `isAuthorized` in `src/otlp/receiver.ts`
    - Run the checks in the order of design.md section 4's table: 404, 405 with `Allow: POST`, 401 (`crypto.timingSafeEqual` on equal-length buffers), 415 for media type, 415 for `Content-Encoding`, 413 on `Content-Length` and on streamed byte count, `gunzipSync` with `maxOutputLength` (413 on `ERR_BUFFER_TOO_LARGE`, 400 on other gunzip errors), 400 on decode errors and invalid UTF-8 JSON, 503 with `Retry-After: 1` when `insertSpans` throws, 500 on unexpected exceptions, 200 with `ExportTraceServiceResponse` and `partialSuccess` when spans were rejected
    - On 413 stop reading, respond with `Connection: close` and destroy the socket after the response finishes
    - 400, 413 and 415 bodies are `google.rpc.Status` (code 3, or 8 for 413), protobuf for `application/x-protobuf` and JSON otherwise
    - Call `onStored(spanNames)` with `setImmediate` after `res.end()`
    - Log one line per non-200 response; never log the token or the `Authorization` header
    - Takes `store: Pick<HuntStore, 'insertSpans'>`; declare a minimal local interface if `src/store/store.ts` does not exist yet, and switch to the real type in task 6.1
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 2.10_

  - [x] 4.2 Write property test for media type matching
    - **Property 6: Media type matching ignores case and parameters**
    - **Validates: Requirements 1.6, 2.1**
    - File: `test/otlp/receiver.property.test.ts`; at least 100 runs; tagged

  - [x] 4.3 Write property test for authorization
    - **Property 7: Authorization accepts exactly the bearer token**
    - **Validates: Requirements 2.9, 2.10**
    - File: `test/otlp/receiver.property.test.ts`; at least 100 runs; tagged

  - [x] 4.4 Write receiver integration tests in `test/otlp/receiver.test.ts`
    - Real `http.Server` on port 0 with an in-memory store stub, driven with `fetch`
    - One example per table row: 200 for JSON, protobuf and gzip; `charset` parameter and mixed case accepted; partial success with the rejected count and first message; 400 (bad JSON, bad protobuf, bad gzip) with nothing stored; 401 with nothing stored and 200 with the right token; 404; 405 with `Allow`; 413 raw, 413 after gunzip, and a body of exactly Max_Body_Size accepted; 415 for type and for encoding; 503 with a throwing store
    - Error bodies decoded as `google.rpc.Status` in both encodings
    - `onStored` runs only after the client has the response
    - A capturing logger never sees the token
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 2.10_

- [x] 5. Checkpoint - OTLP ingest complete
  - Run `npm test`; all tests pass, including `test/dogfood.test.ts`, which parses this spec's `requirements.md` with no parse errors
  - Make a local commit, staging the files of this phase by name, with the message "Telemetry hunt: OTLP receiver and span mapping"; no AI attribution; do not push
  - Ensure all tests pass, ask the user if questions arise.

- [x] 6. Implement the Hunt_Store
  - [x] 6.1 Implement `src/store/schema.ts` and `src/store/store.ts`
    - DDL exactly as in design.md "SQLite Schema", `schema_version` 1 in `meta`, `PRAGMA journal_mode = WAL` and `PRAGMA busy_timeout = 2000`
    - `openHuntStore(path)` (`':memory:'` for tests) and `defaultDbPath(env)` (`SPECHUNTER_DB_PATH` or `spechunter.db`)
    - All `HuntStore` methods from design.md section 5 with prepared statements only: `insertSpans` (`INSERT OR IGNORE`, one transaction), `spansByEndTime` (bounds from the range flags, ordered by endTime, traceId, spanId), `saveChecks` (upsert `serializeCheck`), `applyEvaluation` (Check_Result plus the violation action in one transaction), `openViolation`, `latestStatus`, `history`, `violations`, `prune`, `close`
    - Span rows: attributes as JSON; NULL `parent_span_id` or `status` leaves the key absent on load
    - Define the `ViolationAction` type in `src/evaluator/violations.ts` now (type only; the rule comes in task 8.1) and import it with `import type`
    - If `node:sqlite` cannot be imported, fail with a message naming Node 22.13
    - Switch the receiver's store type to `Pick<HuntStore, 'insertSpans'>`
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9, 5.10, 5.11, 5.12, 6.1, 6.2, 6.3, 8.4_

  - [x] 6.2 Write property test for span storage idempotence
    - **Property 8: Stored spans load back unchanged, once per key**
    - **Validates: Requirements 5.1, 5.2, 5.11**
    - File: `test/store/store.property.test.ts`; fractional times and repeated Span_Keys; at least 100 runs; tagged

  - [x] 6.3 Write property test for range queries
    - **Property 9: Range queries return exactly the spans in range**
    - **Validates: Requirements 5.3**
    - File: `test/store/store.property.test.ts`; range ends drawn from stored endTimes and ±1 ms of them, each end inclusive or exclusive; at least 100 runs; tagged

  - [x] 6.4 Write property test for prune
    - **Property 10: Prune removes only old, uncited records**
    - **Validates: Requirements 6.1, 6.2, 6.3, 8.4**
    - File: `test/store/store.property.test.ts`; also assert a span older than the cutoff survives when its trace is cited (covers 5.12 together with 8.4); at least 100 runs; tagged

  - [x] 6.5 Write store unit tests in `test/store/store.test.ts`
    - Checks saved and deserialised by id (5.4); one Check_Result per `applyEvaluation` (5.5); latest status with a tie on Evaluation_Time and with no result (5.6); history order (5.7); open, extend (repeated ids ignored) and close, read back with reason, trace ids, span keys and both times (5.8); `defaultDbPath` with and without the variable (5.9, 5.10); a Late_Span is stored and loads back (5.12); reopening a temp-dir file keeps the data
    - _Requirements: 5.4, 5.5, 5.6, 5.7, 5.8, 5.9, 5.10, 5.12_

- [x] 7. Implement window selection and retention
  - [x] 7.1 Implement `src/evaluator/window.ts`
    - `windowRange`, `inEvaluationWindow` and `selectWindowSpans` per the table in design.md section 6, using `matchesBinding` and `toMilliseconds` from `src/evaluator/reference.ts`; `t` is the Evaluation_Time
    - `longestWindowMs` (latency contributes 0), `effectiveRetentionMs` (`max(configured, settle + lookback + longest)`), `affectedChecks` (span, trigger or response binding names a stored span name; input order)
    - No `node:*` imports
    - _Requirements: 6.5, 7.2, 7.4, 7.9, 7.10, 7.11, 7.13_

  - [x] 7.2 Write property test for affected checks
    - **Property 11: Affected checks are the checks naming a stored span**
    - **Validates: Requirements 7.2**
    - File: `test/evaluator/window.property.test.ts`; reuse the check arbitraries in `test/evaluator/arbitraries.ts`; at least 100 runs; tagged

  - [x] 7.3 Write property test for settled triggers
    - **Property 13: Unsettled triggers are left out of sequence windows**
    - **Validates: Requirements 7.9**
    - File: `test/evaluator/window.property.test.ts`; at least 100 runs; tagged

  - [x] 7.4 Write property test for window boundaries
    - **Property 14: Window boundaries are exact**
    - **Validates: Requirements 7.10**
    - File: `test/evaluator/window.property.test.ts`; every closed bound of every check type, and the same span 1 ms outside; at least 100 runs; tagged

  - [x] 7.5 Write property test for late spans
    - **Property 18: Late spans stay out of every later evaluation**
    - **Validates: Requirements 7.11**
    - File: `test/evaluator/window.property.test.ts`; at least 100 runs; tagged

  - [x] 7.6 Write window unit tests in `test/evaluator/window.test.ts`
    - One `windowRange` example per check type; a sequence response inside (T − W, T] kept and a trigger there dropped; `effectiveRetentionMs` below and above Settle_Delay + Lookback + longest window, and with only latency checks
    - _Requirements: 6.5, 7.4, 7.9_

- [x] 8. Implement the violation rule
  - [x] 8.1 Implement `nextViolationAction` and `evidenceOf` in `src/evaluator/violations.ts`
    - The four rows of design.md section 7's table; `extend` carries only the trace ids and span keys the Open_Violation lacks (possibly none); reason unchanged on extend
    - `evidenceOf` returns distinct, sorted trace ids and span keys from `evidence.violatingSpans`
    - No `node:*` imports
    - _Requirements: 8.1, 8.2, 8.3_

  - [x] 8.2 Write property test for one violation per incident
    - **Property 15: One violation per incident**
    - **Validates: Requirements 8.1, 8.3, 8.5, 8.6**
    - File: `test/evaluator/violations.property.test.ts`; apply actions to an in-test model of the check's Violations; at least 100 runs; tagged

  - [x] 8.3 Write property test for evidence accumulation
    - **Property 16: An open violation collects all its evidence**
    - **Validates: Requirements 8.2**
    - File: `test/evaluator/violations.property.test.ts`; at least 100 runs; tagged

- [x] 9. Checkpoint - Store and pure hunt rules complete
  - Run `npm test`; all tests pass, including `test/dogfood.test.ts`
  - Make a local commit, staging the files of this phase by name, with the message "Telemetry hunt: store, windows and violation rule"; no AI attribution; do not push
  - Ensure all tests pass, ask the user if questions arise.

- [x] 10. Implement the Hunt_Runner
  - [x] 10.1 Implement `createRunner` in `src/evaluator/runner.ts`
    - Options and defaults from design.md section 8 (`now`, `settleMs` 10000, `lookbackMs` 300000, `tickIntervalMs` 10000, `retentionMs` 86400000, `pruneIntervalMs` 600000, `schedule`, `timers`, `log`)
    - `setChecks` replaces the held list and id map and calls `store.saveChecks`; `spansStored` marks the Affected_Checks dirty; the tick marks every check dirty; one drain is scheduled at a time and evaluates each dirty id once from a snapshot; ids no longer held are skipped
    - One evaluation: read the clock once, `T = now() − settleMs`, load `windowRange` from the store, filter with `selectWindowSpans`, call `evaluate`, compute `nextViolationAction` from `openViolation`, then `applyEvaluation`; an exception from `evaluate` or the store logs `check <id>: <message>`, records nothing and moves on
    - Prune every `pruneIntervalMs` with `effectiveRetentionMs(...)` and log the counts; a throwing prune is logged
    - `start()` starts both timers; `stop()` clears them and drops queued work
    - _Requirements: 6.4, 6.5, 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.11, 7.12, 7.13, 8.1, 8.2, 8.3_

  - [x] 10.2 Write property test for the runner model
    - **Property 12: The runner records what `evaluate()` returns**
    - **Validates: Requirements 7.4, 7.5, 7.8, 5.5**
    - File: `test/evaluator/runner.property.test.ts`; `openHuntStore(':memory:')`, fixed clock, check arbitraries from `test/evaluator/arbitraries.ts`; at least 100 runs; tagged

  - [x] 10.3 Write property test for the settle delay
    - **Property 17: Settle delay shifts the window back by exactly the delay**
    - **Validates: Requirements 7.12, 7.13**
    - File: `test/evaluator/runner.property.test.ts`; compare clock C with delay S against clock C − S with delay 0; at least 100 runs; tagged

  - [x] 10.4 Write runner unit tests in `test/evaluator/runner.test.ts`
    - Fixed clock, manual `schedule`, fake `timers`: `setChecks` replaces and saves (7.1); one batch evaluates each Affected_Check once and no other check (7.2); many `spansStored` calls before one drain still evaluate each check once (7.7); a tick evaluates every check (7.3); Evaluation_Time is clock minus Settle_Delay (7.12); a Late_Span stored after its window has moved past it changes no later result (7.11); violation opened, extended and closed across evaluations (8.1–8.3); prune runs every 10 minutes with the raised retention (6.4, 6.5); a check whose evaluation throws is logged with its id and the next check is still recorded (7.6)
    - _Requirements: 6.4, 6.5, 7.1, 7.2, 7.3, 7.6, 7.7, 7.11, 7.12, 8.1, 8.2, 8.3_

- [x] 11. Implement the Hunt_Server and wire everything together
  - [x] 11.1 Implement `src/hunt-server.ts`
    - `readConfig(env)` (pure): defaults from design.md section 9; unset `SPECHUNTER_BINDINGS_FILE` is an error naming the variable; `SPECHUNTER_PORT` must parse to a port; `SPECHUNTER_LOOKBACK_MS` must match `/^\d+$/` and be positive, `SPECHUNTER_SETTLE_MS` must match `/^\d+$/` (0 allowed), each error naming its variable
    - `loadChecks(specsDir, bindingsJson, readFile, listFiles)`: every `requirements.md` under the directory, sorted, parsed with its relative path, compiled in one `compileRequirements` call, returning the checks and the counts for the summary line
    - `startHuntServer(config, log)`: binding read or `loadBindings` error exits with `cannot load binding file <path>: <message>`; log `compiled N checks; U unobservable, B unbound, P parse errors, C compile errors` and one line per error with file and line; open the store, create the runner with `lookbackMs` and `settleMs`, `setChecks`, `start()`, listen on `host:port` with the receiver wired to `runner.spansStored`; return a handle with `close()`
    - Log `ingest token: set` or `ingest token: not set`, never the value
    - SIGINT/SIGTERM: `server.close()`, `runner.stop()`, `store.close()`, exit 0; a second signal exits at once
    - Run `main()` only when the module is the process entry point (compare `import.meta.url` with `process.argv[1]`), so tests can import it; config and start-up errors exit 1
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 9.8, 9.9, 9.10_

  - [x] 11.2 Add the npm script and public exports
    - `package.json`: `"hunt": "npm run build && node dist/hunt-server.js"`
    - `src/index.ts`: export `mapExport`, `toDecodedExport`, `encodeSpans`, `selectWindowSpans`, `nextViolationAction` and their types; export nothing that opens a socket or a file
    - Run `npm run build` and confirm `dist/otlp/protobuf.js` finds `proto/` at `../../proto/`
    - _Requirements: 4.1, 9.2_

  - [x] 11.3 Write Hunt_Server tests in `test/hunt-server.test.ts`
    - `readConfig` defaults, port parsing and the missing binding variable (9.2, 9.4)
    - `SPECHUNTER_LOOKBACK_MS` and `SPECHUNTER_SETTLE_MS` accepted when valid and passed through (9.7, 9.8), and rejected with a message naming the variable for `-1`, `1.5`, `1e3`, `abc`, `  5 ` and, for Lookback only, `0`; `0` accepted for Settle_Delay (9.9, 9.10)
    - `loadChecks` on a temp dir holding `test/fixtures/requirements.md` with `test/fixtures/bindings.json`, checking the counts and the summary line (9.1, 9.3); an unreadable or invalid binding file gives the error naming the file (9.4)
    - Start on port 0 with a temp-dir database and close: the server stops listening and the store is closed (9.5)
    - A capturing logger never sees the token across start-up, a 401 request and a 200 request (9.6)
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 9.8, 9.9, 9.10_

  - [x] 11.4 Write the end-to-end test in `test/hunt-server.e2e.test.ts`
    - Start the server on port 0 with the fixtures and an injected fixed clock, post spans encoded with `encodeSpans` that break a fixture latency requirement, advance the clock past the Settle_Delay, trigger a drain, and assert the store holds an Open_Violation whose Evidence_Trace_IDs include the posted trace id
    - If `startHuntServer` does not accept a clock, add an optional `now` to its options for this test
    - _Requirements: 1.1, 7.2, 7.4, 8.1_

- [x] 12. Checkpoint - Hunt runs end to end
  - Run `npm test`; all tests pass, including `test/dogfood.test.ts`, which must still parse `.kiro/specs/telemetry-hunt/requirements.md` with no parse errors
  - Run `npx vitest --run test/otlp test/store test/evaluator test/hunt-server.test.ts test/hunt-server.e2e.test.ts` three times; all three runs green
  - Make a local commit, staging the files of this phase by name, with the message "Telemetry hunt: runner and hunt server"; no AI attribution; do not push
  - Ensure all tests pass, ask the user if questions arise.

- [x] 13. Final checkpoint - Steering and commit
  - Update the `## Commands` section of `.kiro/steering/tech.md` with the commands that now exist (`npm test`, `npm run build`, `npm run hunt` and the environment variables it reads: `SPECHUNTER_SPECS_DIR`, `SPECHUNTER_BINDINGS_FILE`, `SPECHUNTER_PORT`, `SPECHUNTER_HOST`, `SPECHUNTER_DB_PATH`, `SPECHUNTER_INGEST_TOKEN`, `SPECHUNTER_LOOKBACK_MS`, `SPECHUNTER_SETTLE_MS`); in the Stack section, set the SQLite driver to `node:sqlite` and note Node >= 22.13
  - Update the tree in `.kiro/steering/structure.md` to add `proto/`, `src/store/`, `src/hunt-server.ts` and the new evaluator modules; keep the planned entries that do not exist yet marked as planned
  - Run `npm test` once more; all tests pass
  - Make a local commit, staging the two steering files by name, with the message "Update steering for telemetry hunt"; no AI attribution; do not push. The user decides whether to push to the private origin
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- No task is optional: every sub-task, including the fixed-example codec tests (3.6) against the official OTLP JSON example, must be done
- The tech steering requires property tests for each pure module, and Properties 1–18 each have their own sub-task
- Each property test uses fast-check with at least 100 runs and a `// Feature: telemetry-hunt, Property N: ...` tag
- `src/otlp/mapper.ts`, `src/otlp/encoder.ts` (apart from the codec call in `encodeSpans`), `src/evaluator/window.ts` and `src/evaluator/violations.ts` must not import `node:*`
- The round-trip properties (task 3) come after the wire codecs because they decode real JSON and protobuf; the mapper's own properties come first
- `tasks.meta.json` is written by the PBT status tool as property tasks are run; it is not created by hand
- Commits are local only; nothing is pushed without the user's yes

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1"] },
    { "id": 1, "tasks": ["2.1", "2.2", "2.3"] },
    { "id": 2, "tasks": ["2.4", "3.1", "3.2"] },
    { "id": 3, "tasks": ["2.5", "3.3", "3.6"] },
    { "id": 4, "tasks": ["2.6", "3.4", "4.1"] },
    { "id": 5, "tasks": ["3.5", "4.2", "4.4"] },
    { "id": 6, "tasks": ["4.3"] },
    { "id": 7, "tasks": ["5"] },
    { "id": 8, "tasks": ["6.1", "7.1"] },
    { "id": 9, "tasks": ["6.2", "6.5", "7.2", "7.6", "8.1"] },
    { "id": 10, "tasks": ["6.3", "7.3", "8.2"] },
    { "id": 11, "tasks": ["6.4", "7.4", "8.3"] },
    { "id": 12, "tasks": ["7.5"] },
    { "id": 13, "tasks": ["9"] },
    { "id": 14, "tasks": ["10.1"] },
    { "id": 15, "tasks": ["10.2", "10.4", "11.1"] },
    { "id": 16, "tasks": ["10.3", "11.2", "11.3"] },
    { "id": 17, "tasks": ["11.4"] },
    { "id": 18, "tasks": ["12"] },
    { "id": 19, "tasks": ["13"] }
  ]
}
```
