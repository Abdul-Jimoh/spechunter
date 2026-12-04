# Requirements Document

## Introduction

Telemetry Hunt is the part of SpecHunter that runs compiled checks against live telemetry. It has three parts. The OTLP_Receiver accepts OpenTelemetry trace exports over OTLP/HTTP in JSON and protobuf encodings and maps each span to the existing `TraceSpan` type. The Hunt_Store keeps spans, check results and violations in SQLite. The Hunt_Runner re-evaluates each compiled check with the existing Reference_Evaluator (`evaluate()` in `src/evaluator/reference.ts`) over the spans in the check's Evaluation_Window as new spans arrive and on a fixed tick.

There is no separate streaming evaluator: the Reference_Evaluator defines check semantics, and the Hunt_Runner only decides which spans to pass to it and what to record. OTLP over gRPC, metrics, logs, the GitHub connection, the dashboard, the bugfix-spec writer and the MCP server are out of scope.

## Glossary

- **OTLP**: The OpenTelemetry Protocol. This spec uses only the OTLP/HTTP trace export, `POST /v1/traces` with an `ExportTraceServiceRequest` body
- **OTLP_Receiver**: The HTTP endpoint that accepts OTLP trace exports, validates them and passes mapped spans to the Hunt_Store
- **Span_Mapper**: The pure function that converts a decoded `ExportTraceServiceRequest` into a list of TraceSpans and a count of Rejected_Spans
- **OTLP_Encoder**: The pure function that encodes a list of TraceSpans as an `ExportTraceServiceRequest` in the OTLP JSON encoding or the OTLP protobuf encoding
- **TraceSpan**: The span type in `src/evaluator/types.ts` (spanId, traceId, spanName, startTime and endTime in milliseconds, flattened attributes, optional parentSpanId, optional status UNSET, OK or ERROR)
- **Rejected_Span**: An OTLP span that the Span_Mapper leaves out of its output because the span breaks a rule in Requirement 3
- **Span_Key**: The pair of a span's traceId and spanId, which identifies one span
- **Max_Body_Size**: The largest accepted request body in bytes, applied before and after decompression; 4194304 bytes (4 MiB) unless configured
- **Ingest_Token**: An optional shared secret read from the environment variable `SPECHUNTER_INGEST_TOKEN`
- **Hunt_Store**: The SQLite persistence layer for spans, check definitions, Check_Results and Violations
- **Check_Result**: One stored record of one evaluation of one check: check id, Evaluation_Time and status pass or violation
- **Violation**: A stored record for one check holding the opening Evaluation_Time, the Reference_Evaluator's reason at opening, the Latest_Window once the check fails again, the Evidence_Trace_IDs, the evidence Span_Keys and, once the check passes again, the closing Evaluation_Time
- **Latest_Window**: The Evaluation_Time and the Reference_Evaluator's reason of the latest violation result of a check after the one that opened its Open_Violation
- **Open_Violation**: A Violation with no closing Evaluation_Time
- **Evidence_Trace_IDs**: The distinct traceIds of the violating spans in a Reference_Evaluator violation result
- **Retention_Period**: How long the Hunt_Store keeps spans and Check_Results; 24 hours (86400000 ms) unless configured with the environment variable `SPECHUNTER_RETENTION_MS`
- **Prune_Interval**: The time between prunes; 10 minutes (600000 ms) unless configured with the environment variable `SPECHUNTER_PRUNE_INTERVAL_MS`
- **Kept_Violation**: A Violation that is an Open_Violation or one of the 50 Violations with the highest ids
- **Hunt_Runner**: The component that holds the compiled checks, chooses the spans for each evaluation, calls the Reference_Evaluator and records the outcome in the Hunt_Store
- **Reference_Evaluator**: The existing pure function `evaluate()` in `src/evaluator/reference.ts`
- **Compiled_Check**: A `CompiledCheck` from `src/checks/types.ts`, as returned by `compileRequirements`
- **Evaluation_Time**: The time in milliseconds that one evaluation covers up to: the Hunt_Runner's clock reading when the evaluation starts, minus the Settle_Delay; the clock is injectable so tests can fix it
- **Settle_Delay**: How far the Evaluation_Time trails the clock, so that spans held back by exporter batching arrive before the evaluation that needs them; 10 seconds (10000 ms) unless configured with the environment variable `SPECHUNTER_SETTLE_MS`
- **Lookback**: The span of time behind the Evaluation_Time that latency and sequence evaluations cover; 5 minutes (300000 ms) unless configured with the environment variable `SPECHUNTER_LOOKBACK_MS`
- **Late_Span**: A span that reaches the Hunt_Store with an endTime earlier than the start of a check's Evaluation_Window at the current Evaluation_Time. A span can be a Late_Span for one check and not for another
- **Tick_Interval**: The time between scheduled evaluations of every check; 10 seconds unless configured
- **Affected_Check**: A Compiled_Check whose span binding, trigger binding or response binding names the spanName of at least one span in a newly stored batch
- **Evaluation_Window**: The spans the Hunt_Runner passes to the Reference_Evaluator for one check at Evaluation_Time T. For a latency check it is every stored span with endTime in [T − Lookback, T]. For an error-rate check with time window W it is every stored span with endTime in [T − W, T]. For a sequence check with time window W it is every stored span with endTime in [T − Lookback − W, T − W], together with every stored span with endTime in (T − W, T] that matches the response binding and does not match the trigger binding, less every span that matches the trigger binding and started before Hunt_Start (criterion 7.14). Every bound is computed from the Evaluation_Time T, which already trails the clock by the Settle_Delay, and the start of the window is its lowest bound
- **Hunt_Server**: The process entry point that starts the OTLP_Receiver and the Hunt_Runner against one Hunt_Store
- **Hunt_Start**: The Hunt_Server's clock reading in milliseconds when it starts, before it accepts any span

## Requirements

### Requirement 1: Receive OTLP/HTTP Trace Exports

**User Story:** As a developer running an OpenTelemetry-instrumented app, I want to point my standard OTLP/HTTP trace exporter at SpecHunter, so that my production spans reach the checks without custom code.

#### Acceptance Criteria

1. WHEN a POST request to `/v1/traces` has content type `application/json` and a valid OTLP JSON `ExportTraceServiceRequest` body, THE OTLP_Receiver SHALL store the mapped spans in the Hunt_Store and respond with status 200
2. WHEN a POST request to `/v1/traces` has content type `application/x-protobuf` and a valid protobuf `ExportTraceServiceRequest` body, THE OTLP_Receiver SHALL store the mapped spans in the Hunt_Store and respond with status 200
3. WHEN the OTLP_Receiver responds with status 200, THE OTLP_Receiver SHALL send an `ExportTraceServiceResponse` in the request's encoding
4. WHEN the Span_Mapper reports one or more Rejected_Spans for an accepted request, THE OTLP_Receiver SHALL set the response's `partialSuccess.rejectedSpans` to the number of Rejected_Spans and `partialSuccess.errorMessage` to a description of the first rejection
5. WHEN a request has a `Content-Encoding` of `gzip`, THE OTLP_Receiver SHALL decompress the body before decoding
6. WHEN the OTLP_Receiver judges the content type, THE OTLP_Receiver SHALL compare only the media type case-insensitively and ignore parameters such as `charset`
7. THE OTLP_Receiver SHALL respond to the client after the mapped spans are stored and before the Hunt_Runner evaluates them

### Requirement 2: Validate Requests at the Receiver

**User Story:** As an operator, I want the public endpoint to reject bad input with the status codes OTLP exporters understand, so that bad clients get clear errors and nothing malformed reaches the store.

#### Acceptance Criteria

1. IF a request to `/v1/traces` has a content type other than `application/json` or `application/x-protobuf`, THEN THE OTLP_Receiver SHALL respond with status 415
2. IF a request has a `Content-Encoding` other than `gzip` or `identity`, THEN THE OTLP_Receiver SHALL respond with status 415
3. IF a request body exceeds Max_Body_Size before or after decompression, THEN THE OTLP_Receiver SHALL stop reading the body and respond with status 413
4. IF a request body fails to decode as an `ExportTraceServiceRequest` in the declared encoding, THEN THE OTLP_Receiver SHALL respond with status 400 and store no spans from the request
5. IF a request to `/v1/traces` uses a method other than POST, THEN THE OTLP_Receiver SHALL respond with status 405
6. IF a request targets a path other than `/v1/traces`, a Hunt_API path under `/api/v1/` or, while the Site is served, a Site path of the interface spec, THEN THE OTLP_Receiver SHALL respond with status 404
7. IF the Hunt_Store fails to store the spans of a valid request, THEN THE OTLP_Receiver SHALL respond with status 503 so that the exporter retries
8. WHEN the OTLP_Receiver responds with status 400, 413 or 415, THE OTLP_Receiver SHALL send a body holding a `google.rpc.Status` message whose `message` field names the problem, encoded as protobuf for protobuf requests and as JSON otherwise
9. WHERE an Ingest_Token is set, IF a request lacks an `Authorization` header equal to `Bearer ` followed by the Ingest_Token, THEN THE OTLP_Receiver SHALL respond with status 401 and store no spans from the request
10. WHERE no Ingest_Token is set, THE OTLP_Receiver SHALL accept requests without an `Authorization` header

Note on criterion 6: bugfix-and-mcp criterion 4.2 amended this criterion. It used to answer 404 for every path other than `/v1/traces`; the Hunt_API now shares the OTLP listener and port, so paths under `/api/v1/` are no longer answered with 404. Interface criteria 1.1 and 1.4 amended it again: when the Site_Flag is `1`, the Site's pages, static assets and `/site-api/v1/` views share the same listener, so those paths are no longer answered with 404 either; every other path still is, and with the Site_Flag unset nothing changes.

### Requirement 3: Map OTLP Spans to TraceSpans

**User Story:** As a SpecHunter developer, I want every received span converted to the TraceSpan type the Reference_Evaluator already uses, so that the evaluator runs unchanged on production data.

#### Acceptance Criteria

1. WHEN the Span_Mapper maps an OTLP span, THE Span_Mapper SHALL set the TraceSpan's traceId and spanId to the lowercase hexadecimal form of the OTLP ids
2. WHEN the Span_Mapper maps an OTLP span, THE Span_Mapper SHALL set the TraceSpan's spanName to the OTLP span name
3. WHEN the Span_Mapper maps an OTLP span, THE Span_Mapper SHALL set startTime and endTime to the nearest number to the OTLP Unix nanosecond times divided by 1000000
4. WHEN an OTLP span has a non-empty parent span id, THE Span_Mapper SHALL set the TraceSpan's parentSpanId to the lowercase hexadecimal form of the parent span id
5. WHEN an OTLP span has an empty or absent parent span id, THE Span_Mapper SHALL leave the TraceSpan's parentSpanId unset
6. WHEN an OTLP span has status code 0 or no status, THE Span_Mapper SHALL set the TraceSpan's status to UNSET
7. WHEN an OTLP span has status code 1, THE Span_Mapper SHALL set the TraceSpan's status to OK
8. WHEN an OTLP span has status code 2, THE Span_Mapper SHALL set the TraceSpan's status to ERROR
9. WHEN the Span_Mapper maps an attribute with a string or boolean or double value, THE Span_Mapper SHALL set the TraceSpan attribute to that string or boolean or number
10. WHEN the Span_Mapper maps an attribute with an integer value inside the safe integer range of a JavaScript number, THE Span_Mapper SHALL set the TraceSpan attribute to that number
11. WHEN the Span_Mapper maps an attribute with an integer value outside the safe integer range of a JavaScript number, THE Span_Mapper SHALL set the TraceSpan attribute to the integer's decimal string
12. WHEN the Span_Mapper maps an attribute with an array or key-value list value, THE Span_Mapper SHALL set the TraceSpan attribute to the JSON text of the value's plain form
13. WHEN the Span_Mapper maps an attribute with a bytes value, THE Span_Mapper SHALL set the TraceSpan attribute to the base64 text of the bytes
14. WHEN the Span_Mapper maps a span, THE Span_Mapper SHALL copy the attributes of the span's resource into the TraceSpan's attributes and let a span attribute win over a resource attribute with the same key
15. IF an OTLP span has a trace id that is not 16 bytes or is all zeros, THEN THE Span_Mapper SHALL count the span as a Rejected_Span
16. IF an OTLP span has a span id that is not 8 bytes or is all zeros, THEN THE Span_Mapper SHALL count the span as a Rejected_Span
17. IF an OTLP span has an end time earlier than its start time, THEN THE Span_Mapper SHALL count the span as a Rejected_Span
18. THE Span_Mapper SHALL perform no I/O operations and return the same output for the same decoded request
19. FOR ALL lists of TraceSpans with a status set, finite numeric attribute values and no −0 attribute value, encoding with the OTLP_Encoder in the JSON encoding and in the protobuf encoding then decoding and mapping each SHALL produce identical lists of TraceSpans (encoding equivalence property)

### Requirement 4: Encode TraceSpans as OTLP

**User Story:** As a developer, I want to encode TraceSpans as OTLP export requests, so that tests and the demo shop can send known spans and the mapping can be checked by round trip.

#### Acceptance Criteria

1. WHEN a list of TraceSpans is provided, THE OTLP_Encoder SHALL produce an `ExportTraceServiceRequest` in the requested encoding, JSON or protobuf
2. WHEN the OTLP_Encoder encodes a TraceSpan attribute, THE OTLP_Encoder SHALL encode a string as a string value, a boolean as a boolean value, an integer number as an integer value and any other finite number as a double value
3. FOR ALL lists of TraceSpans with millisecond times that are whole numbers, a status set, finite numeric attribute values and no −0 attribute value, encoding with the OTLP_Encoder then decoding and mapping with the Span_Mapper SHALL produce a list equal to the input (round-trip property)

### Requirement 5: Store Spans and Hunt Records

**User Story:** As a SpecHunter user, I want spans, check results and violations kept in one SQLite file, so that status, history and evidence survive a restart and later phases can read them.

#### Acceptance Criteria

1. WHEN the Hunt_Store stores a batch of TraceSpans, THE Hunt_Store SHALL keep every field of each TraceSpan so that loading the span returns a TraceSpan equal to the stored one
2. WHEN the Hunt_Store receives a span whose Span_Key is already stored, THE Hunt_Store SHALL keep one copy of the span
3. WHEN the Hunt_Store is asked for spans with endTime in a closed or half-open range, THE Hunt_Store SHALL return exactly the stored spans whose endTime lies in the range
4. WHEN the Hunt_Runner receives a set of Compiled_Checks, THE Hunt_Store SHALL store each check's serialized form under the check id
5. WHEN the Hunt_Runner records an evaluation, THE Hunt_Store SHALL store one Check_Result for the check id and Evaluation_Time
6. WHEN a client asks for the status of a check, THE Hunt_Store SHALL return the status of the check's Check_Result with the latest Evaluation_Time, or no status when the check has no Check_Result
7. WHEN a client asks for the history of a check, THE Hunt_Store SHALL return the check's Check_Results in ascending Evaluation_Time order
8. WHEN a client asks for the Violations of a check, THE Hunt_Store SHALL return each Violation with its reason, Evidence_Trace_IDs, evidence Span_Keys, opening Evaluation_Time and closing Evaluation_Time when set
9. WHERE the environment variable `SPECHUNTER_DB_PATH` is set, THE Hunt_Store SHALL use the SQLite file at that path
10. WHERE the environment variable `SPECHUNTER_DB_PATH` is unset, THE Hunt_Store SHALL use the file `spechunter.db` in the working directory
11. FOR ALL batches of TraceSpans, storing a batch twice SHALL leave the Hunt_Store holding the same spans as storing the batch once (idempotence property)
12. WHEN the Hunt_Store receives a Late_Span, THE Hunt_Store SHALL store the Late_Span and keep the Late_Span until a prune deletes the Late_Span

### Requirement 6: Prune Old Records

**User Story:** As an operator, I want old spans and results removed on a schedule, so that the store does not grow without bound on a small host.

#### Acceptance Criteria

1. WHEN a prune runs at time T, THE Hunt_Store SHALL delete every span with endTime earlier than T − Retention_Period whose traceId is in no Kept_Violation's Evidence_Trace_IDs
2. WHEN a prune runs at time T, THE Hunt_Store SHALL delete every Check_Result with Evaluation_Time earlier than T − Retention_Period
3. WHEN a prune runs, THE Hunt_Store SHALL keep every Violation
4. THE Hunt_Runner SHALL run a prune once every Prune_Interval
5. IF the configured Retention_Period is shorter than the Settle_Delay plus the configured Lookback plus the longest time window of any held Compiled_Check, THEN THE Hunt_Runner SHALL prune with a Retention_Period equal to that sum
6. WHEN a prune has deleted its records, THE Hunt_Store SHALL return the freed pages of the database file to the file system and truncate the write-ahead log
7. IF the database file does not use incremental auto-vacuum when a prune runs, THEN THE Hunt_Store SHALL switch the file to incremental auto-vacuum with one full vacuum after the prune's deletes

Note on criterion 1: it used to keep the spans of every Violation's evidence traces for ever, so a long-running hunt kept growing. Only Kept_Violations protect their traces now; an older closed Violation keeps its row and evidence Span_Keys, and its pruned spans are reported as missing.

### Requirement 7: Re-evaluate Checks with the Reference Evaluator

**User Story:** As a SpecHunter user, I want each check re-run over its rolling window as spans arrive, so that the status of every requirement follows production with the same semantics the property tests proved.

#### Acceptance Criteria

1. WHEN the Hunt_Runner is given a list of Compiled_Checks, THE Hunt_Runner SHALL replace the checks it holds with that list
2. WHEN the Hunt_Store stores a new batch of spans, THE Hunt_Runner SHALL evaluate every Affected_Check once
3. WHEN a Tick_Interval elapses, THE Hunt_Runner SHALL evaluate every held Compiled_Check once
4. WHEN the Hunt_Runner evaluates a check at Evaluation_Time T, THE Hunt_Runner SHALL call the Reference_Evaluator with the check and the check's Evaluation_Window at T loaded from the Hunt_Store
5. WHEN the Hunt_Runner evaluates a check, THE Hunt_Runner SHALL record a Check_Result whose status equals the status returned by the Reference_Evaluator
6. IF the Reference_Evaluator throws for one check, THEN THE Hunt_Runner SHALL log the check id and the error message and continue with the remaining checks
7. WHILE an evaluation of a check is running, THE Hunt_Runner SHALL queue at most one further evaluation of the same check
8. FOR ALL Compiled_Checks and stored span sets and Evaluation_Times, the Check_Result the Hunt_Runner records SHALL have the status of a direct `evaluate()` call on the same check and the same Evaluation_Window (model property)
9. FOR ALL sequence checks with time window W and Evaluation_Times T, a trigger span with endTime later than T − W SHALL be absent from the Evaluation_Window at T (settled trigger property)
10. FOR ALL Compiled_Checks and Evaluation_Times, a span whose endTime lies exactly on a closed bound of the Evaluation_Window SHALL be in the Evaluation_Window and a span whose endTime lies 1 millisecond outside the window SHALL be absent (window boundary property)
11. WHEN a Late_Span for a check is stored, THE Hunt_Runner SHALL leave the Late_Span out of every later evaluation of the check
12. WHEN the Hunt_Runner starts an evaluation, THE Hunt_Runner SHALL set the Evaluation_Time to the clock reading minus the Settle_Delay
13. WHEN the Hunt_Runner computes the bounds of an Evaluation_Window for a latency, error-rate or sequence check, THE Hunt_Runner SHALL compute every bound from the Evaluation_Time rather than from the clock reading
14. WHEN the Hunt_Runner selects the Evaluation_Window for a sequence check, THE Hunt_Runner SHALL leave out every span that matches the trigger binding and has a startTime earlier than Hunt_Start

Note on criterion 14: this criterion was added by the fix "Hunt runner: ignore sequence triggers from before start-up". After a Hunt_Server restart, demo-shop criterion 6.3 opened a Violation about 17 seconds in with no fault on: orders placed just before the restart were in the Hunt_Store, but their `email.send` spans were exported while the Hunt_Server was down and never arrived. A response that starts before Hunt_Start cannot answer a trigger that starts after it, so only triggers are left out, and a restart or redeploy never opens a Violation by itself. Latency and error-rate checks judge each span on its own and need no such rule.

### Requirement 8: Record Violations Without Duplicates

**User Story:** As a SpecHunter user, I want one violation per incident with all its evidence, so that a broken requirement shows one alert with its traces rather than a new alert every tick.

#### Acceptance Criteria

1. WHEN the Reference_Evaluator returns a violation for a check with no Open_Violation, THE Hunt_Runner SHALL open a new Violation with the Evaluation_Time, the reason, the Evidence_Trace_IDs and the evidence Span_Keys
2. WHEN the Reference_Evaluator returns a violation for a check with an Open_Violation, THE Hunt_Runner SHALL add the result's Evidence_Trace_IDs and evidence Span_Keys that the Open_Violation lacks to the Open_Violation, record the Evaluation_Time and the result's reason as the Open_Violation's Latest_Window, keep the reason the Open_Violation opened with, and open no new Violation
3. WHEN the Reference_Evaluator returns pass for a check with an Open_Violation, THE Hunt_Runner SHALL set the Open_Violation's closing Evaluation_Time to the Evaluation_Time
4. WHEN the Hunt_Runner opens a Violation, THE Hunt_Store SHALL keep the spans cited by the Violation's evidence Span_Keys while the Violation is a Kept_Violation
5. FOR ALL sequences of evaluation statuses for one check, the number of Violations opened SHALL equal the number of changes from pass or no prior result to violation (one violation per incident property)
6. FOR ALL sequences of evaluation statuses for one check, the check SHALL have at most one Open_Violation at any time (single open violation property)

### Requirement 9: Start the Hunt Server

**User Story:** As a developer, I want one command that starts the receiver and the runner from local spec files and a binding file, so that the demo shop can send spans to a working hunt before the GitHub connection exists.

#### Acceptance Criteria

1. WHEN the Hunt_Server starts, THE Hunt_Server SHALL parse every `requirements.md` under the directory named by `SPECHUNTER_SPECS_DIR`, compile the parsed requirements with the binding file named by `SPECHUNTER_BINDINGS_FILE` and give the resulting Compiled_Checks to the Hunt_Runner
2. WHEN the Hunt_Server starts, THE Hunt_Server SHALL listen on the port named by `SPECHUNTER_PORT`, or on port 4318 when `SPECHUNTER_PORT` is unset
3. WHEN the Hunt_Server finishes compiling, THE Hunt_Server SHALL log the number of compiled checks and the number of unobservable requirements, unbound requirements, parse errors and compile errors
4. IF the binding file is missing or fails to load, THEN THE Hunt_Server SHALL exit with a non-zero code and a message naming the file
5. WHEN the Hunt_Server receives SIGINT or SIGTERM, THE Hunt_Server SHALL stop accepting requests, finish the running evaluations and close the Hunt_Store before exiting
6. THE Hunt_Server SHALL log no value of `SPECHUNTER_INGEST_TOKEN`
7. WHERE the environment variable `SPECHUNTER_LOOKBACK_MS` is set, THE Hunt_Server SHALL give the Hunt_Runner a Lookback of that many milliseconds
8. WHERE the environment variable `SPECHUNTER_SETTLE_MS` is set, THE Hunt_Server SHALL give the Hunt_Runner a Settle_Delay of that many milliseconds
9. IF `SPECHUNTER_LOOKBACK_MS` is set to a value other than a positive integer written in decimal digits, THEN THE Hunt_Server SHALL exit with a non-zero code and a message naming `SPECHUNTER_LOOKBACK_MS`
10. IF `SPECHUNTER_SETTLE_MS` is set to a value other than a non-negative integer written in decimal digits, THEN THE Hunt_Server SHALL exit with a non-zero code and a message naming `SPECHUNTER_SETTLE_MS`
11. WHERE the environment variable `SPECHUNTER_RETENTION_MS` is set, THE Hunt_Server SHALL give the Hunt_Runner a Retention_Period of that many milliseconds
12. WHERE the environment variable `SPECHUNTER_PRUNE_INTERVAL_MS` is set, THE Hunt_Server SHALL give the Hunt_Runner a Prune_Interval of that many milliseconds
13. IF `SPECHUNTER_RETENTION_MS` is set to a value other than a positive integer written in decimal digits, or `SPECHUNTER_PRUNE_INTERVAL_MS` to a value other than an integer from 1 to 2147483647 written in decimal digits, THEN THE Hunt_Server SHALL exit with a non-zero code and a message naming the variable

Note on the demo deployment: the demo shop runs with `SPECHUNTER_LOOKBACK_MS=50000` so that a fault switched off in the demo stops failing a latency check within a minute, the 50-second Lookback plus the 10-second Settle_Delay. A sequence check takes its time window longer than that, and error-rate checks clear after their own time window plus the Settle_Delay.
