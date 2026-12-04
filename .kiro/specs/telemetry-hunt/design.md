# Design Document: Telemetry Hunt

## Overview

Telemetry Hunt runs the compiled checks from the EARS compiler against live OpenTelemetry spans. It adds three parts and one entry point:

1. **OTLP_Receiver** (`src/otlp/`): a `POST /v1/traces` endpoint that validates OTLP/HTTP trace exports in JSON or protobuf, maps them to `TraceSpan`s and stores them.
2. **Hunt_Store** (`src/store/`): one SQLite file holding spans, check definitions, Check_Results and Violations.
3. **Hunt_Runner** (`src/evaluator/runner.ts`): picks the Evaluation_Window for each check, calls the existing `evaluate()` and records the result and any Violation.
4. **Hunt_Server** (`src/hunt-server.ts`): loads specs and bindings from disk, compiles them, and starts the receiver and runner against one store.

There is no second evaluator. `evaluate()` in `src/evaluator/reference.ts` already defines check semantics and is covered by Properties 11–19 of the ears-compiler spec. The runner only decides which spans to pass in and what to record.

### Design Principles

- **Pure core, thin I/O shell**: span mapping, OTLP encoding, window selection, affected-check selection and the violation open/extend/close rule are pure functions in their own modules. HTTP, SQLite, timers and the clock live in the receiver, store, runner and server.
- **Few dependencies**: one new runtime dependency (`protobufjs`). HTTP uses `node:http`, gzip uses `node:zlib`, SQLite uses `node:sqlite`.
- **Reuse the evaluator unchanged**: the runner's recorded status is, by construction, the status of a direct `evaluate()` call on the same window (Requirement 7.8).
- **Validate at the boundary**: everything behind the receiver trusts the `TraceSpan` type.
- **Injectable time**: the runner takes a `now()` clock, a Settle_Delay and a scheduler, so tests fix Evaluation_Time and drive ticks by hand. Every evaluation reads the clock once, subtracts the Settle_Delay to get the Evaluation_Time T, and computes every window bound from T.

### Verified Existing APIs

Checked in the current tree before relying on them:

| API | Location | Used for |
|---|---|---|
| `evaluate(input: EvaluateInput): EvaluationResult` | `src/evaluator/reference.ts` | The runner's only evaluation call |
| `matchesBinding(span, binding)` | `src/evaluator/reference.ts` (exported, not re-exported from `src/index.ts`) | Window selection for sequence checks (response and trigger matching) |
| `toMilliseconds(constraint)` | `src/evaluator/reference.ts` (exported) | Window lengths from `TimingConstraint` |
| `TraceSpan`, `EvaluationResult`, `ViolationEvidence` | `src/evaluator/types.ts` | Mapper output, store rows, evidence |
| `CompiledCheck` union (`latency`, `error-rate`, `sequence`) | `src/checks/types.ts` | Runner input; `spanBinding`, `triggerEvent`, `responseEvent`, `timeWindow`, `threshold` |
| `serializeCheck(check): string`, `deserializeCheck(json): CompiledCheck \| Error` | `src/checks/serializer.ts` | Stored check definitions (Requirement 5.4) |
| `parseRequirements`, `loadBindings`, `compileRequirements` | `src/index.ts` | Hunt_Server start-up |

`TraceSpan.status` is optional in the type; the Span_Mapper always sets it (Requirement 3.6), so every received span carries a status. `EvaluationResult.evidence.violatingSpans` holds full spans, from which the runner takes Evidence_Trace_IDs and Span_Keys.

## Architecture

### Component Diagram

```mermaid
flowchart TD
    Exp[OTLP/HTTP exporter] -->|POST /v1/traces| Recv[OTLP_Receiver<br/>node:http]
    Recv --> Dec[decodeJson / decodeProtobuf]
    Dec --> Map[Span_Mapper<br/>pure]
    Map -->|TraceSpan list| Store[(Hunt_Store<br/>node:sqlite)]
    Recv -->|200 after store| Exp
    Recv -.->|span names, after response| Runner[Hunt_Runner]
    Tick[Tick_Interval timer] -.-> Runner
    Runner --> Win[selectWindowSpans<br/>pure]
    Store -->|spans by endTime range| Runner
    Win --> Eval[evaluate<br/>Reference_Evaluator]
    Eval --> Rule[nextViolationAction<br/>pure]
    Rule --> Store
    Specs[requirements.md files] --> Srv[Hunt_Server]
    Bind[binding file] --> Srv
    Srv -->|compileRequirements| Runner
    Enc[OTLP_Encoder<br/>pure] -.->|tests, demo shop| Recv
```

### Request Flow

```mermaid
sequenceDiagram
    participant E as Exporter
    participant R as OTLP_Receiver
    participant S as Hunt_Store
    participant H as Hunt_Runner
    E->>R: POST /v1/traces
    R->>R: path, method, auth, content type, encoding
    R->>R: read body (cap), gunzip (cap), decode, map
    R->>S: insertSpans (one transaction)
    R-->>E: 200 ExportTraceServiceResponse
    R->>H: spansStored(spanNames) via setImmediate
    H->>H: mark Affected_Checks dirty, drain
    loop each dirty check
        H->>S: spansByEndTime(range)
        H->>H: selectWindowSpans, evaluate, nextViolationAction
        H->>S: applyEvaluation (one transaction)
    end
```

### Layer Separation

- **Wire layer** (`src/otlp/json.ts`, `src/otlp/protobuf.ts`): bytes or text to and from a `DecodedExport`. Knows OTLP field names and encodings, nothing about TraceSpans.
- **Mapping layer** (`src/otlp/mapper.ts`, `src/otlp/encoder.ts`): `DecodedExport` to and from `TraceSpan[]`. Pure.
- **Transport layer** (`src/otlp/receiver.ts`): HTTP status codes, body limits, auth, gzip.
- **Persistence layer** (`src/store/`): SQL only.
- **Hunt layer** (`src/evaluator/window.ts`, `src/evaluator/violations.ts`, `src/evaluator/runner.ts`): window choice and incident rules (pure) plus scheduling (I/O).

## Components and Interfaces

### Library Choices

| Concern | Choice | Why | Rejected |
|---|---|---|---|
| HTTP server | `node:http` | One route and a handful of status codes. No dependency, full control over body streaming for the 413 rule. | Fastify/Express: routing and plugins we do not need; Fastify's body limit and content-type parser would have to be bent to match Requirements 2.3 and 1.6 anyway. |
| Protobuf | `protobufjs` 7.x (or 8.x, whichever installs cleanly on Node 22) with the official `.proto` files vendored under `proto/` | Decodes and encodes `ExportTraceServiceRequest`/`Response` and `google.rpc.Status` from the upstream schema, so field numbers are not hand-copied. Depends on `long`, so 64-bit fields decode exactly (needed for Requirement 3.11 and nanosecond times). | `@opentelemetry/otlp-transformer`: serialises SDK `ReadableSpan`s into requests and decodes responses; it does not decode incoming requests, and it pulls in the SDK packages. Hand-written wire decoder: fewer deps, but more code and risk before Dec 4. |
| SQLite | `node:sqlite` (`DatabaseSync`) | Built into Node, no native build step. Unflagged since Node 22.13.0; marked release candidate (stability 1.2) since Node 25.7.0 ([Node docs](https://nodejs.org/api/sqlite.html), [summary](https://grimicorn.hashnode.dev/node-sqlite-the-database-that-already-ships-with-node)). Synchronous API fits a single-threaded runner. | `better-sqlite3` 13.x: stable and fast, but a native addon with prebuilt binaries, which can fail to install on a new Node or a host image. It stays the fallback; the store's interface is small enough to swap. |
| gzip | `node:zlib` `gunzipSync` with `maxOutputLength` | Enforces the post-decompression cap (Requirement 2.3) without streaming code. | Streaming gunzip: needed only for very large bodies; 4 MiB is small. |

`node:sqlite` on Node 22 is stability 1.1 and prints an `ExperimentalWarning` on first use. `package.json` gains `"engines": { "node": ">=22.13" }`. The local machine runs Node 26, where the module is a release candidate.

#### Vendored Proto Files

From [open-telemetry/opentelemetry-proto](https://github.com/open-telemetry/opentelemetry-proto) at one pinned release tag (recorded in `proto/README.md`, Apache-2.0 headers kept):

```
proto/
  opentelemetry/proto/collector/trace/v1/trace_service.proto
  opentelemetry/proto/trace/v1/trace.proto
  opentelemetry/proto/common/v1/common.proto
  opentelemetry/proto/resource/v1/resource.proto
  google/rpc/status.proto          # from googleapis; imports google/protobuf/any.proto, which protobufjs bundles
  README.md                        # source repo, tag, licence
```

`src/otlp/protobuf.ts` loads them once with `protobuf.loadSync`, resolving `proto/` from `new URL('../../proto/', import.meta.url)`. That path is the same from `src/otlp/` under Vitest and from `dist/otlp/` after `tsc`, so `.proto` files need no copy step.

### 1. Wire Decoders and Encoders

Both encodings decode into one intermediate form, so the Span_Mapper has a single input type and Requirement 3.19 (JSON and protobuf give identical spans) reduces to "both decoders produce equal `DecodedExport`s".

```typescript
// src/otlp/decoded.ts
interface DecodedExport { resourceSpans: DecodedResourceSpans[] }
interface DecodedResourceSpans { resourceAttributes: DecodedKeyValue[]; scopeSpans: DecodedScopeSpans[] }
interface DecodedScopeSpans { spans: DecodedSpan[] }
interface DecodedSpan {
  traceId: Uint8Array;            // raw bytes; length checked by the mapper
  spanId: Uint8Array;
  parentSpanId: Uint8Array;       // empty when absent
  name: string;
  startTimeUnixNano: bigint;
  endTimeUnixNano: bigint;
  attributes: DecodedKeyValue[];
  statusCode?: number;            // undefined when the span has no status
}
interface DecodedKeyValue { key: string; value: DecodedAnyValue }
type DecodedAnyValue =
  | { kind: 'string'; value: string }
  | { kind: 'bool'; value: boolean }
  | { kind: 'int'; value: bigint }
  | { kind: 'double'; value: number }
  | { kind: 'bytes'; value: Uint8Array }
  | { kind: 'array'; values: DecodedAnyValue[] }
  | { kind: 'kvlist'; values: DecodedKeyValue[] }
  | { kind: 'empty' };

// src/otlp/json.ts
function decodeJsonExport(text: string): DecodedExport | DecodeError;
function encodeJsonExport(req: DecodedExport): string;
function encodeJsonResponse(rejected: number, errorMessage: string): string;
function encodeJsonStatus(code: number, message: string): string;

// src/otlp/protobuf.ts
function decodeProtobufExport(bytes: Uint8Array): DecodedExport | DecodeError;
function encodeProtobufExport(req: DecodedExport): Uint8Array;
function encodeProtobufResponse(rejected: number, errorMessage: string): Uint8Array;
function encodeProtobufStatus(code: number, message: string): Uint8Array;

interface DecodeError { type: 'decode'; message: string }
```

JSON decoding rules (the [OTLP JSON encoding](https://opentelemetry.io/docs/specs/otlp/#json-protobuf-encoding)):

- Field names are lowerCamelCase. Unknown fields are ignored. Missing fields take proto3 defaults (empty string, zero, empty list).
- `traceId`, `spanId`, `parentSpanId` are hex strings (OTLP's exception to proto3 base64). Case-insensitive. A string that is not even-length hex is a decode error (400).
- `startTimeUnixNano`, `endTimeUnixNano` and `intValue` accept a decimal string or a JSON integer, read with `BigInt`. Exporters send strings; a JSON number above 2^53 has already lost precision in `JSON.parse`, which the receiver cannot recover.
- `doubleValue` accepts a number or the strings `"NaN"`, `"Infinity"`, `"-Infinity"`. `bytesValue` is base64.
- `status.code` accepts an integer or the enum name (`STATUS_CODE_UNSET`, `STATUS_CODE_OK`, `STATUS_CODE_ERROR`).
- A known field with the wrong JSON type (for example `resourceSpans` not an array, `name` a number) is a decode error. The error message names the JSON path, for example `resourceSpans[0].scopeSpans[1].spans[3].name: expected string`.

Protobuf decoding uses `ExportTraceServiceRequest.decode` then `toObject(msg, { longs: String, oneofs: true })`, and converts the plain object to `DecodedExport`. Any exception from `decode` is a `DecodeError`.

JSON encoding writes int64 fields as decimal strings and `partialSuccess.rejectedSpans` as a string, following proto3 JSON. A response with no rejections is `{}` (JSON) or an empty message (protobuf).

### 2. Span_Mapper

```typescript
// src/otlp/mapper.ts
interface MapResult {
  spans: TraceSpan[];
  rejected: number;
  firstRejection?: string;        // e.g. "resourceSpans[0].scopeSpans[0].spans[2]: span id must be 8 bytes, got 0"
}

function mapExport(req: DecodedExport): MapResult;
```

Rules, applied to each span in document order:

| Field | Rule | Req |
|---|---|---|
| Rejection | Trace id not 16 bytes or all zero; else span id not 8 bytes or all zero; else end time before start time. First failing rule gives the message. Rejected spans are left out and counted. | 3.15–3.17 |
| `traceId`, `spanId` | Lowercase hex of the bytes | 3.1 |
| `spanName` | `name` as is | 3.2 |
| `startTime`, `endTime` | `Number(\`${ns / 1_000_000n}.${(ns % 1_000_000n).toString().padStart(6, '0')}\`)`. JavaScript's decimal-string conversion is correctly rounded, so this is the double nearest to ns / 10^6. Whole milliseconds are exact. | 3.3 |
| `parentSpanId` | Lowercase hex when non-empty; key absent when empty | 3.4, 3.5 |
| `status` | 0 or absent: `UNSET`; 1: `OK`; 2: `ERROR`; any other code: `UNSET` | 3.6–3.8 |
| attribute string, bool | Same value | 3.9 |
| attribute double | The number; `-0` becomes `0` (see Decisions) | 3.9 |
| attribute int | `Number(v)` when `Number.MIN_SAFE_INTEGER <= v <= Number.MAX_SAFE_INTEGER`, else `v.toString()` | 3.10, 3.11 |
| attribute array, kvlist | `JSON.stringify(plain(v))`, where `plain` maps array to a JSON array, kvlist to an object (last duplicate key wins), int by the 3.10/3.11 rule, bytes to base64, empty to `null`, and non-finite doubles to their names as strings | 3.12 |
| attribute bytes | Base64 | 3.13 |
| attribute empty | Not in the requirements. Mapped to the attribute being absent (see Decisions) | none |
| Resource attributes | Resource attributes first, then span attributes, built with `Object.fromEntries`, so a span key overrides a resource key and keys such as `__proto__` become own properties | 3.14 |

`mapExport` imports nothing with side effects and reads no clock or environment (Requirement 3.18).

### 3. OTLP_Encoder

```typescript
// src/otlp/encoder.ts
type OtlpEncoding = 'json' | 'protobuf';
function toDecodedExport(spans: TraceSpan[]): DecodedExport;   // pure
function encodeSpans(spans: TraceSpan[], encoding: OtlpEncoding): string | Uint8Array;
```

`toDecodedExport` puts every span in one resource with no resource attributes and one scope. Ids are parsed from hex. Times become `BigInt(ms) * 1_000_000n` for whole milliseconds; a fractional time is converted through its decimal string to the nearest nanosecond. Attributes follow Requirement 4.2: string to `string`, boolean to `bool`, a safe integer to `int`, any other finite number to `double`. A finite number that is an integer above 2^53 is encoded as `double`, because `int` would not survive the 3.10/3.11 mapping back as a number; this keeps the round trip (4.3) exact. Status `UNSET` or absent is encoded with no status code, `OK` as 1, `ERROR` as 2.

### 4. OTLP_Receiver

```typescript
// src/otlp/receiver.ts
interface ReceiverOptions {
  store: Pick<HuntStore, 'insertSpans'>;
  onStored: (spanNames: ReadonlySet<string>) => void;   // the runner's spansStored
  maxBodySize?: number;                                  // default 4_194_304
  ingestToken?: string;                                  // from SPECHUNTER_INGEST_TOKEN
  log?: Logger;
}
function createReceiver(options: ReceiverOptions): http.RequestListener;

// pure helpers, exported for tests
function parseMediaType(header: string | undefined): string | undefined;   // lowercased type/subtype, params dropped
function isAuthorized(header: string | undefined, token: string | undefined): boolean;
```

Checks run in this order; the first failure answers the request:

| Step | Failure | Status | Req |
|---|---|---|---|
| Path is `/v1/traces` (query string ignored) | other path | 404 | 2.6 |
| Method is POST | other method | 405 with `Allow: POST` | 2.5 |
| Token set and `Authorization` equals `Bearer <token>` (compared with `crypto.timingSafeEqual` on equal-length buffers) | missing or wrong | 401 | 2.9, 2.10 |
| `parseMediaType(content-type)` is `application/json` or `application/x-protobuf` | other or missing | 415 | 1.6, 2.1 |
| `Content-Encoding` absent, `identity` or `gzip` (case-insensitive) | other | 415 | 2.2 |
| `Content-Length`, when present, ≤ Max_Body_Size; streamed byte count ≤ Max_Body_Size | over | 413 | 2.3 |
| `gunzipSync(body, { maxOutputLength: Max_Body_Size })` | `ERR_BUFFER_TOO_LARGE` | 413 | 1.5, 2.3 |
| | other gunzip error | 400 | 2.4 |
| Decode in the declared encoding; JSON must also be valid UTF-8 text | decode error | 400 | 2.4 |
| `mapExport`, then `store.insertSpans(spans)` in one transaction | store throws | 503 | 2.7 |
| | success | 200 with `ExportTraceServiceResponse`, `partialSuccess` set when `rejected > 0` | 1.1–1.4 |

- **Stopping the read on 413**: the receiver stops listening for `data`, sends the response with `Connection: close`, and destroys the socket once the response finishes.
- **Error bodies (2.8)**: 400, 413 and 415 carry a `google.rpc.Status` with `code` 3 (`INVALID_ARGUMENT`) for 400 and 415 and 8 (`RESOURCE_EXHAUSTED`) for 413, and a `message` naming the problem. They are protobuf when the media type is `application/x-protobuf`, otherwise JSON. 401, 404, 405 and 503 send a short plain-text body; 503 adds `Retry-After: 1`.
- **Response before evaluation (1.7)**: after `res.end()` the receiver calls `setImmediate(() => onStored(names))`, where `names` is the set of stored span names. The client never waits for an evaluation.
- The receiver logs one line per non-200 response (status and reason). It never logs the token or the `Authorization` header.

### 5. Hunt_Store

```typescript
// src/store/store.ts
interface EndTimeRange { from: number; to: number; fromInclusive: boolean; toInclusive: boolean }
interface SpanKey { traceId: string; spanId: string }

interface CheckResultRecord { checkId: string; evaluationTime: number; status: 'pass' | 'violation' }

interface ViolationRecord {
  id: number;
  checkId: string;
  openedAt: number;
  closedAt?: number;
  reason: string;
  evidenceTraceIds: string[];     // sorted
  evidenceSpanKeys: SpanKey[];    // sorted by traceId, spanId
}

interface HuntStore {
  insertSpans(spans: TraceSpan[]): void;                       // INSERT OR IGNORE, one transaction
  spansByEndTime(range: EndTimeRange): TraceSpan[];            // ordered by endTime, traceId, spanId
  saveChecks(checks: CompiledCheck[]): void;                   // upsert serializeCheck(check) by id
  applyEvaluation(checkId: string, evaluationTime: number,
                  status: 'pass' | 'violation', action: ViolationAction): void;  // one transaction
  openViolation(checkId: string): ViolationRecord | undefined;
  latestStatus(checkId: string): 'pass' | 'violation' | undefined;
  history(checkId: string): CheckResultRecord[];               // ascending evaluationTime, then insertion
  violations(checkId: string): ViolationRecord[];              // ascending openedAt
  prune(now: number, retentionMs: number): { spans: number; results: number; vacuum: 'incremental' | 'full' };
  close(): void;
}

function openHuntStore(path: string): HuntStore;               // ':memory:' for tests
function defaultDbPath(env: NodeJS.ProcessEnv): string;        // SPECHUNTER_DB_PATH ?? 'spechunter.db'
```

- **Duplicate spans (5.2, 5.11)**: the primary key is `(trace_id, span_id)` and inserts use `INSERT OR IGNORE`, so the first stored copy is kept and later copies are dropped.
- **Range query (5.3)**: one `SELECT` with `>=`/`>` and `<=`/`<` chosen from the range flags, over an index on `end_time`.
- **Range query by span name**: `spansByNameAndEndTime(names, range)` returns the same rows restricted to the given span names, over the `spans_by_name_end (span_name, end_time)` index. The Hunt_Runner reads each check's bound span names through it (the evaluator counts only spans matching a binding, so no result changes), and so does the Lab's Measurement_Series. The index was added to existing files by `CREATE INDEX IF NOT EXISTS` at open, without a schema version change.
- **Status (5.6)**: `ORDER BY evaluation_time DESC, id DESC LIMIT 1`. Two results with the same Evaluation_Time resolve to the one recorded last.
- **Prune (6.1–6.3)**: `DELETE FROM spans WHERE end_time < :cutoff AND trace_id NOT IN (<evidence trace ids of the Kept_Violations>)` and `DELETE FROM check_results WHERE evaluation_time < :cutoff`, with `cutoff = now − retentionMs`. The Kept_Violations are the open ones plus the 50 with the highest ids (`EVIDENCE_KEEP_COUNT`), read from the `violation_traces` primary key, and the range uses `spans_end_time`, so a prune costs about the rows it deletes. Evidence is referenced by Span_Key, not copied: skipping the kept traces costs one small id list per prune, while copying would store every evidence span twice. Violations and their evidence rows are never deleted. Because every evidence span's traceId is in its Violation's Evidence_Trace_IDs, the same rule keeps every evidence span of a Kept_Violation (8.4); an older closed Violation's pruned spans are reported as missing.
- **Reclaim (6.6, 6.7)**: a new file gets `PRAGMA auto_vacuum = INCREMENTAL` before its tables exist. After each prune the store runs `PRAGMA incremental_vacuum` and `PRAGMA wal_checkpoint(TRUNCATE)`. A file made before this setting needs one `VACUUM` to switch, which the first prune runs after its deletes, so it copies only the kept rows.
- Opening the file sets `PRAGMA journal_mode = WAL` and `PRAGMA busy_timeout = 2000`, and creates the tables if missing. A `schema_version` row (1) lets a later phase migrate.
- `saveChecks` upserts and does not delete checks that are no longer compiled, so the history of a removed check stays readable.

### 6. Window Selection (pure)

```typescript
// src/evaluator/window.ts
function windowRange(check: CompiledCheck, t: number, lookbackMs: number): EndTimeRange;
function selectWindowSpans(check: CompiledCheck, t: number, lookbackMs: number,
                           spans: readonly TraceSpan[]): TraceSpan[];
function inEvaluationWindow(check: CompiledCheck, t: number, lookbackMs: number, span: TraceSpan): boolean;
function longestWindowMs(checks: readonly CompiledCheck[]): number;                   // 0 when none
function effectiveRetentionMs(configuredMs: number, settleMs: number, lookbackMs: number,
                              checks: readonly CompiledCheck[]): number;               // 6.5
function affectedChecks(checks: readonly CompiledCheck[],
                        spanNames: ReadonlySet<string>): CompiledCheck[];             // 7.2
```

With L = Lookback and W = `toMilliseconds(check.timeWindow)`:

| Check | `windowRange` (the store query) | `inEvaluationWindow(span)` |
|---|---|---|
| latency | [T − L, T] | endTime in [T − L, T] |
| error-rate | [T − W, T] | endTime in [T − W, T] |
| sequence | [T − L − W, T] | endTime in [T − L − W, T − W], or endTime in (T − W, T] and `matchesBinding(span, responseEvent)` and not `matchesBinding(span, triggerEvent)` |

The runner asks the store for `windowRange` and then filters with `selectWindowSpans`, which keeps the spans for which `inEvaluationWindow` holds, in input order. The store needs only one range query per evaluation, and the exact window rule (including the boundaries in Requirement 7.10 and the settled-trigger rule in 7.9) lives in one pure function.

The `t` argument to these functions is the Evaluation_Time T, which the runner has already set to the clock reading minus the Settle_Delay; every bound is therefore computed from T and not from the clock (Requirements 7.12, 7.13).

`effectiveRetentionMs` returns `max(configuredMs, settleMs + lookbackMs + longestWindowMs(checks))`, where latency checks contribute 0 to the longest window (Requirement 6.5). `affectedChecks` keeps the checks whose `spanBinding.spanName`, `triggerEvent.spanName` or `responseEvent.spanName` is in `spanNames`, in input order.

### 7. Violation Rule (pure)

```typescript
// src/evaluator/violations.ts
interface OpenViolationView { evidenceTraceIds: ReadonlySet<string>; evidenceSpanKeys: ReadonlySet<string> } // "traceId/spanId"

type ViolationAction =
  | { kind: 'none' }
  | { kind: 'open'; reason: string; traceIds: string[]; spanKeys: SpanKey[] }
  | { kind: 'extend'; violationId: number; reason: string; traceIds: string[]; spanKeys: SpanKey[] }   // only the new ones
  | { kind: 'close'; violationId: number };

function nextViolationAction(open: (OpenViolationView & { id: number }) | undefined,
                             result: EvaluationResult): ViolationAction;
function evidenceOf(result: EvaluationResult): { traceIds: string[]; spanKeys: SpanKey[] }; // distinct, sorted
```

| Open_Violation | Result | Action | Req |
|---|---|---|---|
| none | pass | `none` | |
| none | violation | `open` with the result's reason and evidence | 8.1 |
| yes | violation | `extend` with the trace ids and span keys the open one lacks (possibly empty) and the result's reason, stored as the Latest_Window in `violation_latest`; the opening reason is unchanged | 8.2 |
| yes | pass | `close`; the store sets `closed_at` to the Evaluation_Time | 8.3 |

`applyEvaluation` writes the Check_Result and the action in one transaction, so a crash cannot leave a result without its Violation change.

### 8. Hunt_Runner

```typescript
// src/evaluator/runner.ts
interface RunnerOptions {
  store: HuntStore;
  now?: () => number;                     // default Date.now
  settleMs?: number;                      // default 10_000; Evaluation_Time = now() − settleMs
  lookbackMs?: number;                    // default 300_000
  tickIntervalMs?: number;                // default 10_000
  retentionMs?: number;                   // default 86_400_000
  pruneIntervalMs?: number;               // default 600_000; SPECHUNTER_PRUNE_INTERVAL_MS
  schedule?: (fn: () => void) => void;    // default setImmediate
  timers?: { setInterval: typeof setInterval; clearInterval: typeof clearInterval };
  log?: Logger;
}

interface HuntRunner {
  setChecks(checks: CompiledCheck[]): void;        // 7.1, also store.saveChecks (5.4)
  spansStored(spanNames: ReadonlySet<string>): void; // 7.2
  evaluateNow(checkId: string): void;              // synchronous, for tests and the drain
  start(): void;                                   // starts tick (7.3) and prune (6.4) timers
  stop(): void;                                    // clears timers, drops queued work
}
function createRunner(options: RunnerOptions): HuntRunner;
```

**Scheduling (7.2, 7.3, 7.7).** The runner keeps a `dirty` set of check ids and a `drainScheduled` flag. `spansStored` adds the Affected_Checks to `dirty`; the tick adds every held check. If no drain is scheduled, one is scheduled with `schedule`. The drain takes a snapshot of `dirty`, clears it, and evaluates each id once, synchronously. Because `node:sqlite` and `evaluate()` are synchronous, nothing else runs during a drain; any request that arrives meanwhile is queued in `dirty` and coalesced, so each check has at most one evaluation running and at most one queued.

**One evaluation of check C (7.4–7.6, 7.12, 7.13, 8.x):**

1. `T = now() − settleMs` (Requirement 7.12). The clock is read once; every window bound below comes from T, not from the clock (Requirement 7.13).
2. `spans = selectWindowSpans(C, T, L, store.spansByEndTime(windowRange(C, T, L)))`.
3. `result = evaluate({ check: C, traces: spans })`. If it throws, log `check <id>: <message>` and stop here for C; no Check_Result is recorded.
4. `action = nextViolationAction(store.openViolation(C.id), result)`.
5. `store.applyEvaluation(C.id, T, result.status, action)`.

If the store throws in step 2 or 5, the runner logs the check id and error and moves on, like step 3.

**setChecks (7.1)** replaces the held list and its id map and calls `store.saveChecks`. Ids already in `dirty` that are no longer held are skipped by the drain.

**Prune (6.4, 6.5)** runs every Prune_Interval (10 minutes unless configured): `store.prune(now(), effectiveRetentionMs(retentionMs, settleMs, lookbackMs, checks))`. The counts are logged.

**Late spans (5.12, 7.11).** The Hunt_Store keeps every stored span until a prune deletes it, including a Late_Span (one whose endTime is already before the start of a check's current Evaluation_Window). The runner never evaluates past spans: at each evaluation T only grows (it tracks the clock), so a window's lower bound only moves forward in time. A span whose endTime already sits below the current window's start can never fall inside a later window, so it is left out of every later evaluation of that check. No code deletes or re-feeds it; it simply ages out at the next prune.

### 9. Hunt_Server

```typescript
// src/hunt-server.ts  (entry point: `npm run hunt` → node dist/hunt-server.js)
interface HuntServerConfig {
  specsDir: string;            // SPECHUNTER_SPECS_DIR, default '.kiro/specs'
  bindingsFile?: string;       // SPECHUNTER_BINDINGS_FILE, required
  port: number;                // SPECHUNTER_PORT, default 4318
  host: string;                // SPECHUNTER_HOST, default '127.0.0.1' (see Decisions)
  dbPath: string;              // defaultDbPath(env)
  ingestToken?: string;        // SPECHUNTER_INGEST_TOKEN
  lookbackMs: number;          // SPECHUNTER_LOOKBACK_MS, default 300_000, positive integer
  settleMs: number;            // SPECHUNTER_SETTLE_MS, default 10_000, non-negative integer
}
function readConfig(env: NodeJS.ProcessEnv): HuntServerConfig | ConfigError;   // pure
function loadChecks(specsDir: string, bindingsJson: string, readFile, listFiles): LoadSummary; // pure given the readers
async function startHuntServer(config: HuntServerConfig, log?: Logger): Promise<RunningHunt>;
```

Start-up:

1. `readConfig`. An unset `SPECHUNTER_BINDINGS_FILE` counts as a missing binding file: exit 1 with `binding file not set: SPECHUNTER_BINDINGS_FILE` (9.4). An unparsable `SPECHUNTER_PORT` exits 1 naming the variable. `SPECHUNTER_LOOKBACK_MS`, when set, must be a string of decimal digits parsing to a positive integer, else exit 1 with a message naming `SPECHUNTER_LOOKBACK_MS` (9.9); `SPECHUNTER_SETTLE_MS`, when set, must be a string of decimal digits parsing to a non-negative integer (so `0` is allowed), else exit 1 naming `SPECHUNTER_SETTLE_MS` (9.10). When set and valid they become the runner's Lookback (9.7) and Settle_Delay (9.8); when unset they default to 300000 and 10000. Validation uses a `/^\d+$/` test (then the positivity check for Lookback), so values like `-1`, `1.5`, `1e3` or `  5 ` are rejected.
2. Read the binding file. A read error, or `loadBindings` returning a `BindingError`, exits 1 with `cannot load binding file <path>: <message>` (9.4).
3. List every file named `requirements.md` under `specsDir` (`fs.readdirSync(dir, { recursive: true })`, sorted for a stable order), parse each with its relative path as `filePath`, and compile all requirements in one `compileRequirements` call (9.1).
4. Log one line: `compiled N checks; U unobservable, B unbound, P parse errors, C compile errors` (9.3), then one line per parse or compile error with its file and line.
5. Open the store, create the runner with `lookbackMs` and `settleMs` from the config, `setChecks`, `start()`, and listen on `host:port` (9.2).

Shutdown on SIGINT or SIGTERM (9.5): `server.close()` (stop accepting), `runner.stop()`; a drain already running finishes first because it is synchronous and the signal handler runs after it; then `store.close()` and exit 0. A second signal exits at once.

The config log line prints `ingest token: set` or `ingest token: not set`, never the value (9.6). No other code path reads the token except `isAuthorized`.

## Data Models

### SQLite Schema

```sql
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);  -- schema_version = 1

CREATE TABLE IF NOT EXISTS spans (
  trace_id       TEXT NOT NULL,
  span_id        TEXT NOT NULL,
  span_name      TEXT NOT NULL,
  start_time     REAL NOT NULL,      -- ms; REAL keeps fractional ms exactly as a double
  end_time       REAL NOT NULL,
  parent_span_id TEXT,               -- NULL when unset
  status         TEXT,               -- 'UNSET' | 'OK' | 'ERROR'; NULL when the TraceSpan had none
  attributes     TEXT NOT NULL,      -- JSON object
  PRIMARY KEY (trace_id, span_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS spans_end_time ON spans (end_time);

CREATE TABLE IF NOT EXISTS checks (
  id         TEXT PRIMARY KEY,
  serialized TEXT NOT NULL           -- serializeCheck(check)
);

CREATE TABLE IF NOT EXISTS check_results (
  id              INTEGER PRIMARY KEY,
  check_id        TEXT NOT NULL,
  evaluation_time REAL NOT NULL,
  status          TEXT NOT NULL      -- 'pass' | 'violation'
);
CREATE INDEX IF NOT EXISTS check_results_by_check ON check_results (check_id, evaluation_time);
CREATE INDEX IF NOT EXISTS check_results_by_time  ON check_results (evaluation_time);

CREATE TABLE IF NOT EXISTS violations (
  id        INTEGER PRIMARY KEY,
  check_id  TEXT NOT NULL,
  opened_at REAL NOT NULL,
  closed_at REAL,                    -- NULL while open
  reason    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS violations_by_check ON violations (check_id, opened_at);

CREATE TABLE IF NOT EXISTS violation_traces (
  violation_id INTEGER NOT NULL REFERENCES violations (id),
  trace_id     TEXT NOT NULL,
  PRIMARY KEY (violation_id, trace_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS violation_traces_by_trace ON violation_traces (trace_id);

CREATE TABLE IF NOT EXISTS violation_spans (
  violation_id INTEGER NOT NULL REFERENCES violations (id),
  trace_id     TEXT NOT NULL,
  span_id      TEXT NOT NULL,
  PRIMARY KEY (violation_id, trace_id, span_id)
) WITHOUT ROWID;
```

Extending a violation is `INSERT OR IGNORE` into `violation_traces` and `violation_spans`, so adding a trace id or span key the Violation already has does nothing. It also upserts the Latest_Window into `violation_latest (violation_id INTEGER PRIMARY KEY, evaluation_time REAL NOT NULL, reason TEXT NOT NULL)`, one row per Violation. The table was added after schema version 3 without a version change, created by `CREATE TABLE IF NOT EXISTS` like the `spans_by_name_end` index; code from before it ignores it. Reading the latest window from the store is one row per Violation, where computing it again from the stored spans would repeat the evaluator outside it.

The error-rate reason names the first and last span end of its window as ISO 8601 UTC times (`formatInstant` in `src/evaluator/reference.ts`), such as `covering span ends 2026-11-28T21:03:30.041Z to 2026-11-28T21:03:54.041Z`; a time outside the range of `Date` is printed as its Unix-ms number. Reasons stored before this change print Unix ms, and `parseReason` reads both forms.

### Span Row Mapping

- Attributes are stored with `JSON.stringify` and read with `JSON.parse`. Strings, booleans and finite numbers round-trip exactly (JavaScript prints the shortest decimal that reads back as the same double). `-0` would print as `0`; the mapper never produces `-0`.
- A NULL `parent_span_id` or `status` leaves the key absent on the loaded `TraceSpan`, so a loaded span equals the stored one (5.1) for spans built by hand in tests as well as mapped ones.
- Loaded attribute objects are built with `JSON.parse`, which creates own properties for keys such as `__proto__`.

### Defaults

| Setting | Default | Where set |
|---|---|---|
| Max_Body_Size | 4 MiB (4,194,304 bytes) | `ReceiverOptions.maxBodySize` |
| Settle_Delay | 10 seconds | `RunnerOptions.settleMs`, `SPECHUNTER_SETTLE_MS` |
| Lookback | 5 minutes | `RunnerOptions.lookbackMs`, `SPECHUNTER_LOOKBACK_MS` |
| Tick_Interval | 10 seconds | `RunnerOptions.tickIntervalMs` |
| Retention_Period | 24 hours, raised to Settle_Delay + Lookback + longest window when shorter | `RunnerOptions.retentionMs`, `SPECHUNTER_RETENTION_MS` |
| Prune_Interval | 10 minutes | `RunnerOptions.pruneIntervalMs`, `SPECHUNTER_PRUNE_INTERVAL_MS` |
| Port | 4318 | `SPECHUNTER_PORT` |
| Database | `./spechunter.db` | `SPECHUNTER_DB_PATH` |

Only the variables in the requirements (plus `SPECHUNTER_HOST`, see Decisions) are read from the environment. `SPECHUNTER_LOOKBACK_MS` and `SPECHUNTER_SETTLE_MS` are read by `readConfig` and passed to the runner; the remaining settings are options in code, which keeps the surface small; env overrides can be added when hosting needs them.

### Module Layout

```
proto/                         vendored .proto files (see above)
src/
  otlp/
    decoded.ts                 DecodedExport types
    json.ts                    OTLP JSON decode/encode
    protobuf.ts                OTLP protobuf decode/encode (protobufjs)
    mapper.ts                  Span_Mapper (pure)
    encoder.ts                 OTLP_Encoder (pure apart from the protobuf call)
    receiver.ts                HTTP request listener
  store/
    schema.ts                  DDL and schema version
    store.ts                   HuntStore on node:sqlite
  evaluator/
    window.ts                  window selection, affected checks, retention (pure)
    violations.ts              violation rule (pure)
    runner.ts                  Hunt_Runner
  hunt-server.ts               Hunt_Server entry point
test/
  otlp/                        mapper, encoder, json, protobuf, receiver tests
  store/                       store tests
  evaluator/                   window, violations, runner tests (next to the existing evaluator tests)
  hunt-server.test.ts
```

`src/index.ts` keeps exporting only pure functions. It gains `mapExport`, `toDecodedExport`, `encodeSpans`, `selectWindowSpans` and `nextViolationAction` and their types; the receiver, store, runner and server are imported from their own modules.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system—essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Numbering is local to this spec. "Valid TraceSpan" in the generators means: traceId 32 and spanId 16 lowercase hex characters, not all zero; optional parentSpanId 16 lowercase hex characters; `endTime >= startTime >= 0`; attribute values strings, booleans or finite numbers other than `-0`; keys any string, including `__proto__`. The round-trip properties (1 and 2) restrict generators to a status set, finite numeric attribute values and no `-0` because Requirements 3.19 and 4.3 state the round trip only for that case; a `-0` maps to `0` and a non-finite or unset value is not round-tripped (see Decisions 7–9).

Reflection: Requirements 4.1 and 4.2 are folded into Property 1 (a request that decodes back to its input was produced in the requested encoding). 3.18 is folded into Property 3. 7.4 and 7.5 are implied by Property 12. 7.12 and 7.13 are Property 17. 7.11 is Property 18, and 5.12 (a Late_Span is kept until a prune deletes it) is implied by Property 10, which keeps every span with endTime ≥ T − R or a cited trace regardless of any window. 8.4 is implied by Property 10, since every evidence span's trace is protected. 5.2 and 5.11 share Property 8. The store queries 5.4–5.8 are plain CRUD and use examples.

### Property 1: OTLP encoding round trip

*For any* list of valid TraceSpans with whole-millisecond times and a status set, and *for any* encoding (JSON or protobuf), `mapExport(decode(encodeSpans(spans, encoding)))` returns those spans unchanged with zero rejections; and *for any* attribute value, `toDecodedExport` encodes a string as `string`, a boolean as `bool`, a safe integer as `int` and any other finite number as `double`

**Validates: Requirements 4.1, 4.2, 4.3**

### Property 2: JSON and protobuf give the same spans

*For any* list of valid TraceSpans, including fractional-millisecond times and integers outside the safe range, decoding and mapping the JSON encoding and the protobuf encoding produce equal `MapResult`s

**Validates: Requirements 3.19, 1.1, 1.2**

### Property 3: Span fields follow the mapping rules

*For any* `DecodedExport` whose spans have valid ids and ordered times, every output TraceSpan has traceId and spanId equal to the lowercase hex of the input bytes, spanName equal to the input name, startTime and endTime equal to `Number` of the exact decimal of ns / 10^6, parentSpanId equal to the lowercase hex of a non-empty parent id and absent for an empty one, and status UNSET for code 0, absent or unknown, OK for 1 and ERROR for 2; and mapping the same input twice gives equal results

**Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.18**

### Property 4: Attributes follow the mapping rules

*For any* resource attribute list and span attribute list built from every `DecodedAnyValue` kind (with int values drawn around ±2^53), the output attribute for each key comes from the span list when the key is there and from the resource list otherwise, and equals: the value itself for string, bool and finite double; `Number(v)` for a safe int and `v.toString()` for any other int; text whose `JSON.parse` equals the plain form for array and kvlist; and text whose base64 decoding equals the bytes for bytes

**Validates: Requirements 3.9, 3.10, 3.11, 3.12, 3.13, 3.14**

### Property 5: Rejected spans are exactly the invalid ones

*For any* `DecodedExport` with ids of random lengths (including 0, 15, 16, 17 bytes and all-zero ids) and random start and end times, a span is left out of the output if and only if its trace id is not 16 non-zero bytes, its span id is not 8 non-zero bytes, or its end time is before its start time; `rejected` equals the number of such spans; and the output holds the remaining spans in input order

**Validates: Requirements 3.15, 3.16, 3.17, 1.4**

### Property 6: Media type matching ignores case and parameters

*For any* casing of `application/json` or `application/x-protobuf`, with any surrounding whitespace and any list of `; name=value` parameters, `parseMediaType` returns the lowercase media type; and *for any* other media type it returns a value that the receiver does not accept

**Validates: Requirements 1.6, 2.1**

### Property 7: Authorization accepts exactly the bearer token

*For any* token and any header value, `isAuthorized(header, token)` is true if and only if the header equals `Bearer ` followed by the token; and *for any* header, including none, `isAuthorized(header, undefined)` is true

**Validates: Requirements 2.9, 2.10**

### Property 8: Stored spans load back unchanged, once per key

*For any* batch of valid TraceSpans, with fractional times and with some Span_Keys repeated, storing the batch once or twice and loading every span returns, for each distinct Span_Key, one span equal to the first copy in the batch, and nothing else

**Validates: Requirements 5.1, 5.2, 5.11**

### Property 9: Range queries return exactly the spans in range

*For any* stored spans and any range whose ends are drawn from the spans' endTimes (and ±1 ms of them), with each end inclusive or exclusive, `spansByEndTime(range)` returns exactly the stored spans whose endTime lies in the range

**Validates: Requirements 5.3**

### Property 10: Prune removes only old, uncited records

*For any* stored spans, Check_Results and Violations, prune time T and retention R, after `prune(T, R)` the remaining spans are exactly those with endTime ≥ T − R or whose traceId is in some Kept_Violation's Evidence_Trace_IDs, the remaining Check_Results are exactly those with Evaluation_Time ≥ T − R, and every Violation and its evidence is unchanged

**Validates: Requirements 6.1, 6.2, 6.3, 8.4**

### Property 11: Affected checks are the checks naming a stored span

*For any* list of Compiled_Checks and set of span names, `affectedChecks` returns, in input order, exactly the checks whose span binding, trigger binding or response binding names a span name in the set

**Validates: Requirements 7.2**

### Property 12: The runner records what `evaluate()` returns

*For any* Compiled_Check, stored span set, fixed clock reading C and Settle_Delay S, evaluating the check with the runner records one Check_Result at Evaluation_Time T = C − S whose status equals `evaluate({ check, traces: selectWindowSpans(check, T, L, allStoredSpans) }).status`

**Validates: Requirements 7.4, 7.5, 7.8, 5.5**

### Property 13: Unsettled triggers are left out of sequence windows

*For any* sequence check with time window W, span list and Evaluation_Time T, no span in `selectWindowSpans(check, T, L, spans)` matches the trigger binding and has endTime later than T − W

**Validates: Requirements 7.9**

### Property 14: Window boundaries are exact

*For any* Compiled_Check and Evaluation_Time T, a span whose endTime equals a closed bound of the check's Evaluation_Window (and, for sequence checks, matches the bindings that bound requires) is in `selectWindowSpans`, and the same span moved 1 ms outside that bound is not

**Validates: Requirements 7.10**

### Property 15: One violation per incident

*For any* sequence of evaluation results for one check, applying `nextViolationAction` in order to a model of the check's Violations opens exactly as many Violations as there are changes from pass or no prior result to violation, never leaves more than one Open_Violation, and closes each one at the Evaluation_Time of the first pass after it opened

**Validates: Requirements 8.1, 8.3, 8.5, 8.6**

### Property 16: An open violation collects all its evidence

*For any* run of violation results for one check with no pass between them, the Open_Violation's Evidence_Trace_IDs and evidence Span_Keys equal the union of the evidence of every result in the run, its reason is the reason of the first result, and no extend action repeats a trace id or span key already held

**Validates: Requirements 8.2**

### Property 17: Settle delay shifts the window back by exactly the delay

*For any* Compiled_Check, span set, clock reading C and Settle_Delay S, the runner evaluates at T = C − S, and the spans it selects equal `selectWindowSpans(check, C − S, L, spans)`; equivalently, evaluating at clock C with Settle_Delay S selects the same spans as evaluating at clock C − S with Settle_Delay 0, so every window bound is computed from T and never from the clock

**Validates: Requirements 7.12, 7.13**

### Property 18: Late spans stay out of every later evaluation

*For any* Compiled_Check, span and two Evaluation_Times T1 ≤ T2, if the span is absent from `selectWindowSpans(check, T1, L, [span])` because its endTime is below that window's start, then it is also absent from `selectWindowSpans(check, T2, L, [span])`; the window's lower bound is non-decreasing in T, so a Late_Span is never evaluated again

**Validates: Requirements 7.11**

## Error Handling

| Where | Error | Response |
|---|---|---|
| Receiver | Wrong path, method, token, media type, encoding | 404, 405, 401, 415, 415; nothing read past the headers |
| Receiver | Body or decompressed body over Max_Body_Size | 413, read stopped, connection closed |
| Receiver | Bad gzip, bad JSON, wrong JSON types, bad hex ids, malformed protobuf | 400 with `google.rpc.Status`; nothing stored |
| Receiver | Invalid individual spans | 200 with `partialSuccess`; valid spans stored |
| Receiver | Store throws (disk full, locked) | 503 with `Retry-After: 1`; the transaction rolls back, so nothing is stored |
| Receiver | Unexpected exception | 500, logged with the stack; the server keeps running |
| Runner | `evaluate()` throws | Log `check <id>: <message>`; no Check_Result; next check continues |
| Runner | Store throws during an evaluation | Same as above |
| Runner | Prune throws | Logged; retried at the next prune interval |
| Server | Binding file unset, unreadable or invalid | Exit 1, message names the file or variable |
| Server | Parse and compile errors in specs | Logged with file and line; the server still starts with the checks that compiled |
| Server | Port in use | Exit 1 with the `listen` error |
| Store | `node:sqlite` unavailable (Node older than 22.13) | Start-up fails with a message naming the required Node version |

Logging goes through a two-method `Logger` (`info`, `error`) that defaults to `console`. Tests pass a capturing logger, which is how Requirement 9.6 is checked.

## Testing Strategy

### Property-Based Testing

- **Library**: fast-check (already a dev dependency), run by Vitest. No custom PBT framework.
- **Iterations**: at least 100 per property (`{ numRuns: 100 }` or more). Store and runner properties use `openHuntStore(':memory:')`, which keeps 100 runs fast.
- **One test per property**: each of Properties 1–16 is implemented by a single property test.
- **Tag**: each property test carries a comment `// Feature: telemetry-hunt, Property {number}: {property_text}`.
- **Generators**: new arbitraries for valid TraceSpans, `DecodedExport` (with the bad-id and bad-time variants for Property 5) and `DecodedAnyValue` go in `test/otlp/arbitraries.ts`. Property 12 reuses the check arbitraries in `test/evaluator/arbitraries.ts`.
- As in the ears-compiler spec, properties assert only universal statements and do not count outcomes across random runs. Branch coverage comes from fixed examples.

### Unit and Integration Tests

- **Receiver** (`test/otlp/receiver.test.ts`): a real `http.Server` on port 0 with an in-memory store, driven with `fetch`. One example per row of the receiver table: 200 for JSON, protobuf and gzip; partial success; 400, 401, 404, 405, 413 (raw and after gunzip, plus exactly Max_Body_Size accepted), 415 (type and encoding), 503 with a throwing store stub; error bodies decoded in both encodings; `onStored` runs after the client has the response (1.7).
- **JSON codec fixed example** (`test/otlp/json.test.ts`): decodes the official OTLP trace example [`examples/trace.json`](https://github.com/open-telemetry/opentelemetry-proto/blob/main/examples/trace.json) from opentelemetry-proto, vendored as `proto/examples/trace.json` at the same pinned tag as the `.proto` files. The file uses lowerCamelCase field names, uppercase hex ids and int64 nanosecond times as decimal strings. Mapped through `mapExport`, it gives one TraceSpan: `traceId` `5b8efff798038103d269b633813fc60c`, `spanId` `eee19b7ec3c1b174`, `parentSpanId` `eee19b7ec3c1b173`, `spanName` `I'm a server span`, `startTime` 1544712660000, `endTime` 1544712661000, `status` `UNSET` (no status in the file), and `attributes` `{ "service.name": "my.service", "my.span.attr": "some value" }`. Scope attributes and `kind` are not mapped.
- **Store** (`test/store/store.test.ts`): checks saved and deserialised (5.4), latest status with ties and with no result (5.6), history order (5.7), violation open, extend, close and read back (5.8), `defaultDbPath` (5.9, 5.10), reopening a file keeps data.
- **Runner** (`test/evaluator/runner.test.ts`), with a fixed clock, a manual `schedule` and fake timers: `setChecks` replaces (7.1); a batch evaluates each Affected_Check once; many `spansStored` calls before one drain still evaluate each check once (7.7); tick evaluates all (7.3); the Evaluation_Time is the clock reading minus the Settle_Delay (7.12); a Late_Span stored after a window has moved past it is not seen by any later evaluation (7.11); prune every 10 minutes with the raised retention (6.4, 6.5); a throwing evaluation is logged and the next check is still recorded (7.6).
- **Window and retention examples**: one example per check type for `windowRange`, and `effectiveRetentionMs` below and above Settle_Delay plus Lookback plus the longest window.
- **Server** (`test/hunt-server.test.ts`): `readConfig` defaults and errors (9.2, 9.4); `SPECHUNTER_LOOKBACK_MS` and `SPECHUNTER_SETTLE_MS` parsed when valid and rejected with a variable-naming message for `-1`, `1.5`, `1e3`, `abc` and (for Lookback) `0`, while `0` is accepted for Settle_Delay (9.7–9.10); `loadChecks` on a temp dir holding `test/fixtures/requirements.md` with `test/fixtures/bindings.json`, checking the summary line (9.1, 9.3); start on port 0 and stop, checking the server and store are closed (9.5); a capturing logger never sees the token across start-up and 401 and 200 requests (9.6).
- **End to end**: one test starts the server on port 0 with the fixtures, posts encoded spans that break a fixture latency requirement, advances the fixed clock, and checks that the store has a violation whose evidence includes the posted trace id. Demo-shop traffic from a real OpenTelemetry exporter is tested in the demo shop phase.

### Test Organization

```
test/
  otlp/
    arbitraries.ts
    mapper.property.test.ts      # Properties 3, 4, 5
    encoder.property.test.ts     # Properties 1, 2
    receiver.property.test.ts    # Properties 6, 7
    json.test.ts, protobuf.test.ts, receiver.test.ts
  store/
    store.property.test.ts       # Properties 8, 9, 10
    store.test.ts
  evaluator/
    window.property.test.ts      # Properties 11, 13, 14, 18
    runner.property.test.ts      # Properties 12, 17
    violations.property.test.ts  # Properties 15, 16
    runner.test.ts, window.test.ts
  hunt-server.test.ts
```

`tsconfig.test.json` already includes `test/**/*` with Node types. The `src/` config gains `"types": ["node"]` only if the receiver, store and server cannot otherwise type-check; the pure modules (`mapper.ts`, `encoder.ts`, `window.ts`, `violations.ts`) must not import `node:*`, which keeps the purity rule visible.

## Dependencies

| Package | Kind | Why |
|---|---|---|
| `protobufjs` | runtime | OTLP protobuf decode and encode; brings `long` |

Nothing else is added. `node:http`, `node:zlib`, `node:crypto`, `node:fs` and `node:sqlite` are built in. `package.json` gains `"engines": { "node": ">=22.13" }` and a `hunt` script.

## Security Considerations

- The receiver is the trust boundary: body caps before and after gunzip, strict decoding, and rejection of malformed spans. Everything behind it uses typed `TraceSpan`s.
- SQL uses prepared statements with bound parameters only.
- The ingest token comes only from `SPECHUNTER_INGEST_TOKEN`, is compared in constant time, and is never logged.
- The server binds to `127.0.0.1` by default. Exposing it means setting `SPECHUNTER_HOST` and, for anything public, an ingest token.

## Decisions and Open Questions

These defaults were adopted without an override and can be changed at review.

1. **Sequence pairing at the window's left edge (accepted by the user).** The Reference_Evaluator pairs each trigger with the earliest free response. Triggers older than T − L − W are outside the window, so responses they would have used are free again, and an in-window trigger may pair with a response that full history would have given to an older trigger. This can hide a violation near the left edge; it cannot create one, since responses for in-window triggers always end at or after T − L − W and are in the window. The user accepted this trade-off.
2. **Error-rate left-edge sub-windows (accepted by the user).** The evaluator tries every window of length W over the spans it is given. Given only [T − W, T], windows that start before T − W see only the few spans near T − W, which can exceed the ceiling on a small sample. `minRequestCount` guards against this, and those spans were already judged with full context by earlier evaluations. The user accepted this trade-off.
3. **One Check_Result row per evaluation, pruned at 24 hours (accepted by the user).** At a 10 s tick that is 8,640 rows per check per day before batch-triggered evaluations. The alternative is storing only status changes plus a "last evaluated" time per check, which is smaller but needs Requirements 5.5–5.7 reworded. The user accepted one row per evaluation.
4. **Defaults**: Settle_Delay 10 seconds, Lookback 5 minutes, Tick_Interval 10 seconds, Retention_Period 24 hours, Max_Body_Size 4 MiB, port 4318.
5. **Late spans are stored but never evaluated (resolved).** A span that arrives after every window that would contain it has moved past it (for example a sequence trigger arriving more than L + W after it ended) is kept in the store until pruned, but no evaluation sees it. This is now stated by Requirements 5.12 and 7.11.
6. **Settle delay removes false sequence violations from exporter batching (resolved).** A trigger settles at T − W, but its response may still be running, or sitting in the exporter's batch buffer (the OpenTelemetry SDK's batch processor exports every 5 s by default). Evaluating as of T = clock − Settle_Delay holds the whole window back by the Settle_Delay, so a response delayed up to that long has arrived before the evaluation that needs it. Requirements 7.12 and 7.13 state this; the default Settle_Delay is 10 s (`SPECHUNTER_SETTLE_MS`), comfortably above the 5 s batch interval. A workload whose exporter batches more slowly raises `SPECHUNTER_SETTLE_MS`.
7. **Integers above 2^53 in the encoder** are encoded as `double`, not `int`, so the round trip in 4.3 stays exact. Requirement 4.2's "integer number" is read as "safe integer".
8. **`-0` is mapped to `0`**, so stored and loaded attributes compare equal. Round-trip generators therefore exclude `-0`.
9. **Unknown status codes map to UNSET, and an empty attribute value leaves the attribute out.** The requirements cover neither case.
10. **Duplicate Span_Keys keep the first copy.** Requirement 5.2 says only "one copy".
11. **A throwing evaluation records no Check_Result.** Requirement 7.6 says to log and continue; recording nothing keeps every stored result tied to a real evaluator answer.
12. **`SPECHUNTER_HOST`** (default `127.0.0.1`) is not in the requirements. It was added so a local run is not open to the network by default; hosting sets it to `0.0.0.0`.
13. **`SPECHUNTER_SPECS_DIR` defaults to `.kiro/specs`**, and an unset `SPECHUNTER_BINDINGS_FILE` counts as a missing binding file (9.4).
14. **`node:sqlite` over `better-sqlite3`.** It has no native build, but on Node 22 it is still marked experimental. If it fails on the hosting image, `better-sqlite3` can replace it behind the same `HuntStore` interface.
15. **Demo deployment Lookback (decided by the user).** The demo shop runs with `SPECHUNTER_LOOKBACK_MS=50000`. A latency fault switched off stops failing its check once the last bad span ages out of the window, which takes the Lookback plus the Settle_Delay: 50 s + 10 s = 60 s. Sequence checks clear a time window W later and error-rate checks their own W plus the Settle_Delay later. This does not change the design.
