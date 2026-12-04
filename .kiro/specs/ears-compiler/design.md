# Design Document: EARS Compiler

## Overview

The EARS Compiler transforms EARS (Easy Approach to Requirements Syntax) requirements from Kiro spec markdown files into executable runtime checks over OpenTelemetry telemetry. It consists of three major subsystems:

1. **EARS Parser**: Extracts structured requirement objects from markdown text
2. **Check Compiler**: Analyzes parsed requirements, determines observability, and generates intermediate check representations
3. **Reference Evaluator**: A pure, canonical implementation that defines correct check evaluation semantics

All three subsystems are **pure functions** with no I/O, enabling direct property-based testing and providing a reliable foundation for the streaming evaluator in phase 2.

### Design Principles

- **Purity**: Parser, compiler, and evaluator perform no I/O operations
- **Determinism**: Same inputs always produce same outputs
- **Testability**: Property-based tests validate correctness across generated inputs
- **Traceability**: Every compiled check links back to its source requirement
- **Honesty**: Requirements that cannot be observed are explicitly classified as unobservable
- **Explicit Bindings**: No guessing about phrase-to-telemetry mappings; all bindings must be explicit

## Architecture

### Component Diagram

```mermaid
flowchart TD
    MD[Markdown File] --> Parser[EARS Parser]
    Parser --> ParsedReqs[Parsed Requirements]
    ParsedReqs --> Pretty[Pretty Printer]
    Pretty --> MD2[Markdown Text]
    
    ParsedReqs --> Compiler[Check Compiler]
    Bindings[Binding File] --> Compiler
    Compiler --> Observable{Observable?}
    Observable -->|Yes| Checks[Compiled Checks]
    Observable -->|No| Unobs[Unobservable List]
    Observable -->|Unbound| Unbound[Unbound List]
    
    Checks --> RefEval[Reference Evaluator]
    Traces[Synthetic Traces] --> RefEval
    RefEval --> Results[Evaluation Results]
    
    Checks --> StreamEval[Streaming Evaluator<br/>Phase 2]
    OTLP[OTLP Spans] --> StreamEval
```

### Data Flow

1. **Parse Phase**: Markdown → EARS Parser → Parsed Requirements
2. **Compile Phase**: Parsed Requirements + Binding File → Check Compiler → Compiled Checks / Unobservable / Unbound
3. **Evaluate Phase**: Compiled Checks + Traces → Reference Evaluator → Results

### Layer Separation

- **Syntax Layer** (Parser): Concerned only with EARS grammar and markdown structure
- **Semantics Layer** (Compiler): Determines observability and produces executable checks
- **Evaluation Layer** (Reference Evaluator): Defines canonical check execution behavior

## Components and Interfaces

### 1. EARS Parser

#### Responsibility
Parse EARS requirements from markdown text into structured requirement objects, preserving all semantic information.

#### Input
```typescript
interface ParseInput {
  markdown: string;           // Raw markdown content
  filePath?: string;          // Optional file path for error reporting
}
```

#### Output
```typescript
interface ParseResult {
  requirements: Requirement[];
  errors: ParseError[];
  skipped: SkippedLine[];     // Property lines; empty when there are none
}

// A numbered line the parser recognised and deliberately did not parse.
interface SkippedLine {
  lineNumber: number;         // 1-based line in the markdown input
  text: string;               // The trimmed line, list number included
  reason: 'property';         // Only reason so far: a FOR ALL … SHALL … property line
}

interface Requirement {
  id: string;                 // Unique identifier
  pattern: EARSPattern;       // Pattern type
  clauses: RequirementClauses;
  metadata: RequirementMetadata;
}

type EARSPattern = 
  | 'ubiquitous' 
  | 'event-driven' 
  | 'state-driven' 
  | 'unwanted-event' 
  | 'optional-feature' 
  | 'complex';

interface RequirementClauses {
  where?: string;             // Optional feature clause
  while?: string;             // State-driven clause
  when?: string;              // Event-driven trigger
  if?: string;                // Unwanted event condition
  system: string;             // THE <system>
  response: string;           // SHALL <response>
  timingConstraint?: TimingConstraint;
}

interface TimingConstraint {
  value: number;              // Numeric value (e.g., 2, 200)
  unit: TimeUnit;             // Time unit
  rawText: string;            // Original text (e.g., "within 2 seconds")
}

type TimeUnit = 'ms' | 'milliseconds' | 's' | 'seconds' | 'm' | 'minutes';

interface RequirementMetadata {
  filePath?: string;
  lineNumber: number;
  sourceText?: string;        // The statement verbatim, list number removed
  requirementNumber?: string; // Criterion number "N.M", e.g. "3.2" (see "Criterion Numbers")
  parentRequirement?: string; // Requirement number "N", e.g. "3"
  userStory?: string;         // Parent user story text
}
```

#### Core Functions

```typescript
// Main parsing function
function parseRequirements(input: ParseInput): ParseResult;

// Parse a single requirement statement
function parseRequirementStatement(text: string, lineNumber: number): Requirement | ParseError;

// Extract timing constraints
function extractTimingConstraint(text: string): TimingConstraint | null;

// Determine EARS pattern from clauses
function determinePattern(clauses: RequirementClauses): EARSPattern;
```

#### Pattern Recognition

The parser recognizes six EARS patterns based on keyword presence:

1. **Ubiquitous**: `THE <system> SHALL <response>`
2. **Event-driven**: `WHEN <trigger>, THE <system> SHALL <response>`
3. **State-driven**: `WHILE <condition>, THE <system> SHALL <response>`
4. **Unwanted event**: `IF <condition>, THEN THE <system> SHALL <response>`
5. **Optional feature**: `WHERE <option>, THE <system> SHALL <response>`
6. **Complex**: Multiple clauses in order: WHERE → WHILE → WHEN/IF → THE → SHALL

Every keyword is matched in capitals only (1.19): a lowercase "where" or "while" inside a WHEN clause or a response is ordinary text, as a lowercase "the" or "when" already was.

#### Implementation Notes

- Use a **two-pass approach**: First pass identifies requirement blocks and boundaries, second pass parses individual statements
- Maintain **line number tracking** throughout parsing for error reporting
- Handle **acceptance criteria numbering** by looking for patterns like `1.`, `2.`, etc.
- Extract **timing constraints** using regex matching for patterns like `within N (seconds|milliseconds|ms|s)`
- Store **raw text** of timing constraints for round-trip fidelity

#### Property Lines (FOR ALL … SHALL …)

Kiro specs mix EARS requirements with correctness-property statements such as "FOR ALL valid EARS requirement objects, parsing then printing then parsing SHALL produce an equivalent requirement object". These are not EARS and have no THE clause to extract, so before this rule they surfaced as parse errors, and the dogfooding test could never reach zero errors.

`parseRequirements` checks each numbered line before calling `parseRequirementStatement`:

1. Strip the list number (`/^\d+\.\s*/`) as for any criterion.
2. If the statement matches `/^FOR ALL\s/` (uppercase, case-sensitive, like the THE rule) **and** contains `/\bSHALL\b/`, push `{ lineNumber, text: line, reason: 'property' }` to `skipped` and move to the next line. `text` is the trimmed line, list number included, the same text a `ParseError.context` would carry.
3. Otherwise parse the line as before.

Decisions:
- **Every FOR ALL … SHALL line is skipped, even when a THE clause follows the comma.** Requirements 3.2 and 13.1 ("FOR ALL …, THE EARS_Parser SHALL …") parse today as ubiquitous requirements; under this rule they move to `skipped`. A FOR ALL statement is a property over many inputs, not a single observable requirement, so treating it as one would give the compiler a meaningless check.
- **A FOR ALL line without SHALL stays a parse error** ("Missing required keyword 'SHALL'"). Only the full property form is recognised, so a half-written property is still reported.
- **Lowercase "for all" is not a property line.** It falls through to normal parsing, matching how only uppercase THE opens a system name.
- `parseRequirementStatement` is unchanged; skipping is a batch-level decision made in `parseRequirements`.
- Skipped lines do not consume a requirement id.

On this spec's own requirements.md the rule gives 0 parse errors and 12 skipped lines (3.1, 3.2, 3.3, 6.9, 8.1–8.7, 13.1).

#### Criterion Numbers

Before this rule the parser never set `requirementNumber` or `parentRequirement`, so a check could not say which criterion it came from (requirements 1.10, 11.4). `parseRequirements` now tracks the current requirement number while it walks the lines:

1. A heading line matching `/^#{1,6}\s+Requirement\s+(\d+)\b/` (case-sensitive "Requirement", any heading level) sets the current requirement number to N.
2. Any other heading of level 1 to 3 (`/^#{1,3}\s/`, for example "## Glossary" or "### Notes") clears it. Headings of level 4 to 6, such as "#### Acceptance Criteria", leave it unchanged.
3. For each numbered line that becomes a requirement, M is the list number from `/^(\d+)\./`. When a current requirement number N exists, the parser sets `metadata.requirementNumber = "N.M"` and `metadata.parentRequirement = "N"`.
4. **Criteria outside any requirement heading** (before the first Requirement_Heading, or after a level 1–3 heading that is not one) get neither field. Both stay `undefined`; the parser does not invent a number, and the compiler copies the absence through. (Requirements 1.16, 1.17)

Skipped property lines and parse errors carry no numbers; `SkippedLine` and `ParseError` are unchanged. `parseRequirementStatement` is unchanged, because a single statement has no surrounding headings. Requirement ids stay `req-K`; the numbers are metadata, not ids. Two lists under one heading can repeat a number such as "2.1"; the parser reports what the markdown says and does not deduplicate.

On this spec's requirements.md every parsed requirement sits under a "### Requirement N" heading, so every one gets a number.

#### IF Without THEN

A statement such as `IF the gateway is down, THE system SHALL retry` used to parse as **ubiquitous**: the IF clause regex needs `, THEN`, failed silently, and the THE rule then matched after the comma, dropping the condition. The parser now treats it as malformed (requirement 1.15):

- In `parseRequirementStatement`, after the missing-SHALL check and after masking double-quoted text (the same masking `extractClauses` uses), if the masked statement matches `/^IF\s/` (uppercase, case-sensitive) and contains no `/\bTHEN\b/`, return a `ParseError` with the line number, the line as `context`, and the message `Unwanted-event requirement starting with IF requires THEN: expected "IF <condition>, THEN THE <system> SHALL <response>"`.
- A THEN that appears only inside double quotes does not count.
- Lowercase "if" at the start is not an IF clause and parses as before.
- Scope: only statements that **start** with IF. An IF clause later in a complex statement (`WHERE x, IF y, THE …`) is not covered by this rule; that gap is listed under Open Questions.

Requirements 1.5 and 1.8 need no rewording: 1.5 already defines the pattern with THEN, and 1.8 already requires a descriptive error for malformed syntax; 1.15 makes this case explicit. A search of this spec's requirements.md, the steering files and `test/fixtures/requirements.md` found no numbered IF line without THEN, so dogfooding keeps 0 errors.

#### Quoted Text Holds No Timing Constraint

`extractTimingConstraint` matched the raw statement, so criterion 1.9 (`… timing constraints like "within 2 seconds" or "within 200ms", THE EARS_Parser SHALL …`) got a 2-second timing constraint from its own example. Since task 15.2, clause extraction masks double-quoted text; `extractTimingConstraint` now applies the same masking before matching (requirement 1.18):

- The masking is one shared helper in `src/ears/parser.ts` (replace each `"[^"]*"` with a placeholder) used by both `extractClauses` and `extractTimingConstraint`.
- A timing phrase inside double quotes is ignored; an unquoted one in the same statement is still extracted, and its `rawText` is the unquoted match.
- On this spec, criteria 1.9 and 1.18 get no timing constraint.

The compiler's `responsePhrase` still strips every `within N unit` match, quoted or not, before binding resolution. That only affects the text used to look up a binding, and is left as is.

### 2. Pretty Printer

#### Responsibility
Format parsed requirement objects back into valid EARS markdown text, enabling round-trip verification.

#### Input
```typescript
interface PrettyPrintInput {
  requirement: Requirement;
  includeMetadata?: boolean;  // Whether to include file path, line numbers
}
```

#### Output
```typescript
interface PrettyPrintResult {
  markdown: string;           // Formatted EARS text
}
```

#### Core Functions

```typescript
// Format a single requirement
function prettyPrint(requirement: Requirement): string;

// Format a collection of requirements
function prettyPrintAll(requirements: Requirement[]): string;

// Format clause order correctly
function formatClauses(clauses: RequirementClauses, pattern: EARSPattern): string;
```

#### Formatting Rules

- **Clause order** must match EARS standard: WHERE → WHILE → WHEN/IF → THE → SHALL
- **Timing constraints** use original time unit from parsing
- **Complex patterns** include all clauses with proper punctuation
- **Preserve semantic equivalence** but not necessarily whitespace

### 3. Binding File Format

#### Responsibility
Define explicit mappings from requirement phrases to OpenTelemetry span names and attributes.

#### Format (JSON)
```typescript
interface BindingFile {
  version: string;            // Binding schema version (e.g., "1.0")
  bindings: BindingMap;
  completionVerbs?: string[]; // Extra completion verbs, added to the default list
}

interface BindingMap {
  [phraseName: string]: SpanBinding;
}

interface SpanBinding {
  spanName: string;           // OpenTelemetry span name
  attributes?: AttributeFilter[];
  errorCondition?: ErrorConditionRule;  // Overrides the default span-status error test
  correlationAttribute?: string;  // Optional attribute for cross-trace correlation (e.g., "order.id")
}

interface AttributeFilter {
  key: string;                // Attribute key
  value?: string | number;    // Optional value constraint
}

type AttributeValue = string | number | boolean;

// One attribute and exactly one operator.
type ErrorConditionRule = { attribute: string } & (
  | { equals: AttributeValue }
  | { notEquals: AttributeValue }
  | { gte: number }
  | { lte: number }
);
```

#### Error Condition Rule

By default a span counts as an error when its OpenTelemetry span status is `ERROR` (see `TraceSpan.status`). A binding can override that default with an `errorCondition` rule. Examples:

```json
{ "attribute": "http.status_code", "gte": 500 }
```

```json
{ "attribute": "payment.result", "equals": "declined" }
```

Rule semantics, applied by the evaluator:

- When a rule is present, span status is ignored.
- A span that lacks the named attribute is not an error under any operator, including `notEquals`.
- `equals` and `notEquals` compare with strict equality and no type coercion. `{ "equals": 500 }` does not match the string `"500"`, and `{ "notEquals": 500 }` does match it.
- `gte` and `lte` match only numeric attribute values. A string, boolean or missing value is not an error.
- Under `{ "attribute": "http.status_code", "gte": 500 }`, a span with `http.status_code` 200 is not an error.

#### Example Binding File
```json
{
  "version": "1.0",
  "completionVerbs": ["render"],
  "bindings": {
    "user authentication": {
      "spanName": "auth.login",
      "attributes": [
        { "key": "auth.method" }
      ]
    },
    "database query": {
      "spanName": "db.query",
      "attributes": [
        { "key": "db.system", "value": "postgresql" }
      ]
    },
    "checkout": {
      "spanName": "http.checkout",
      "errorCondition": { "attribute": "http.status_code", "gte": 500 }
    },
    "payment": {
      "spanName": "payment.charge",
      "errorCondition": { "attribute": "payment.result", "equals": "declined" }
    },
    "order confirmation": {
      "spanName": "notification.email",
      "correlationAttribute": "order.id"
    }
  }
}
```

#### Loading and Validation

```typescript
// Load and parse binding file
function loadBindings(json: string): BindingFile | BindingError;

type BindingResolution =
  | { status: 'bound'; key: string; binding: SpanBinding }
  | { status: 'missing' }
  | { status: 'ambiguous'; keys: string[] };

// Resolve a clause to a span binding (matching rules under "Binding Resolution" in section 4)
function resolveBinding(clause: string, bindings: BindingFile): BindingResolution;
```

`completionVerbs` is optional. Each entry must be a non-empty single word (no whitespace). `loadBindings` returns a `BindingError` for any other value, including a non-array.

`errorCondition` is optional. When present, `loadBindings` validates it and returns a `BindingError` whose message names the phrase (the binding key) for each of these cases:

| Case | Example | Message names |
|---|---|---|
| Not a JSON object (string, number, array, null) | `"errorCondition": "error"` | phrase |
| `attribute` missing, not a string, or empty | `{ "gte": 500 }` | phrase |
| Zero operators | `{ "attribute": "http.status_code" }` | phrase |
| More than one operator | `{ "attribute": "x", "gte": 1, "lte": 9 }` | phrase and the operators found |
| Unknown key | `{ "attribute": "x", "equals": 1, "op": "eq" }` | phrase and the key |
| `gte` or `lte` operand not a number | `{ "attribute": "x", "gte": "500" }` | phrase and the operator |
| `equals` or `notEquals` operand not a string, number or boolean | `{ "attribute": "x", "equals": null }` | phrase and the operator |

The old string form (`"errorCondition": "error"`) is rejected by the first case. There is no fallback that reads a string as an attribute flag.

### 4. Check Compiler

#### Responsibility
Analyze parsed requirements, classify observability, and generate intermediate check representations.

#### Input
```typescript
interface CompileInput {
  requirements: Requirement[];
  bindings: BindingFile;
}
```

#### Output
```typescript
interface CompileResult {
  checks: CompiledCheck[];
  unobservable: UnobservableRequirement[];
  unbound: UnboundRequirement[];
  errors: CompileError[];
}

type CompiledCheck = LatencyCheck | ErrorRateCheck | SequenceCheck;

interface LatencyCheck {
  type: 'latency';
  id: string;
  threshold: TimingConstraint;
  spanBinding: SpanBinding;
  metadata: CheckMetadata;
}

interface ErrorRateCheck {
  type: 'error-rate';
  id: string;
  thresholdPercentage: number;  // e.g., 5 for "5%", 0.5 for "0.5%"
  timeWindow: TimingConstraint;
  minRequestCount: number;      // Minimum requests per window for evaluation (e.g., 20)
  spanBinding: SpanBinding;
  errorCondition?: ErrorConditionRule;  // Copied from spanBinding; absent means use span status
  metadata: CheckMetadata;
}

interface SequenceCheck {
  type: 'sequence';
  id: string;
  triggerEvent: SpanBinding;      // Event X
  responseEvent: SpanBinding;     // Event Y
  timeWindow: TimingConstraint;
  metadata: CheckMetadata;
}

interface CheckMetadata {
  requirementId: string;
  requirementText: string;
  filePath?: string;
  lineNumber?: number;
  requirementNumber?: string;   // From Requirement.metadata.parentRequirement, e.g. "3"
  criterionNumber?: string;     // From Requirement.metadata.requirementNumber, e.g. "3.1"
}

interface UnobservableRequirement {
  requirement: Requirement;
  reason: string;               // Human-readable explanation
}

interface UnboundRequirement {
  requirement: Requirement;
  missingBindings: string[];    // Phrase names not found in binding file
}

interface CompileError {
  type: 'compile';
  requirementId: string;
  requirementText: string;      // Same text as CheckMetadata.requirementText (see below)
  message: string;
}
```

#### Core Functions

```typescript
// Main compilation function
function compileRequirements(input: CompileInput): CompileResult;

// Classify a single requirement (decides shape and binding status; does not build the check)
function classifyRequirement(req: Requirement, bindings: BindingFile): 
  { observable: true; shape: CheckShape } |
  { observable: false; reason: string } |
  { unbound: true; missingBindings: string[] } |
  { ambiguous: true; ambiguousBindings: AmbiguousBinding[]; missingBindings: string[] };

type CheckShape = 'latency' | 'error-rate' | 'sequence';

// A required phrase whose longest matching binding keys tie
interface AmbiguousBinding {
  phrase: string;             // Clause text that was resolved
  keys: string[];             // The tied keys
}

// Extract latency check from requirement
function compileLatencyCheck(req: Requirement, bindings: BindingFile): LatencyCheck | CompileError;

// Extract error-rate check from requirement
function compileErrorRateCheck(req: Requirement, bindings: BindingFile): ErrorRateCheck | CompileError;

// Extract sequence check from requirement
function compileSequenceCheck(req: Requirement, bindings: BindingFile): SequenceCheck | CompileError;

// Resolve phrases in requirement to bindings
function resolveRequirementBindings(req: Requirement, bindings: BindingFile): 
  { bound: true; bindings: SpanBinding[] } |
  { bound: false; missingBindings: string[]; ambiguousBindings: AmbiguousBinding[] };
```

`classifyRequirement` returns `observable: true` with only the shape. `compileRequirements` then calls the matching `compile*Check` function to build the check. When `resolveRequirementBindings` reports any ambiguous phrase, `classifyRequirement` returns the `ambiguous` result, even if other phrases are also missing. It returns `unbound` only when nothing is ambiguous. `compileRequirements` turns each entry of `ambiguousBindings` into one compile error, `ambiguous binding: "<phrase>" matches keys "<key>", "<key>" of equal length`, and does not list the requirement as unbound.

**Ambiguous and missing phrases together.** Before this rule, a requirement with one ambiguous phrase and one missing phrase reported only the ambiguity, and the missing phrase was lost. Now the `ambiguous` result also carries `missingBindings` (empty when nothing is missing), and `compileRequirements` emits, in this order:

1. one `ambiguous binding: …` compile error per ambiguous phrase, in phrase order;
2. one compile error per missing phrase, in phrase order, with the message `missing binding: "<phrase>" matches no binding key`.

The requirement goes only into `errors`. It is **not** also listed in `unbound`, so Property 21's rule is unchanged: every requirement lands in exactly one of `checks`, `unobservable`, `unbound` or `errors`, and a requirement in `errors` may contribute several entries. A requirement whose phrases are all missing (nothing ambiguous) is still `unbound`, not an error. (Requirements 4.12, 4.13)

This option was chosen over "ambiguity errors plus an `unbound` entry" because that would put one requirement in two buckets and break the exclusive-bucket rule that the dashboard's counts rely on, and over "one combined error" because the existing one-error-per-ambiguous-phrase format and its tests stay unchanged.

**Compile error text.** Every `CompileError` carries `requirementText`, built by the same helper as `CheckMetadata.requirementText`: `req.metadata.sourceText` when present (the verbatim statement), otherwise the text rebuilt from the clauses (requirements 9.5, 9.6). The compile errors are built in these places in `src/checks/compiler.ts`, and all of them set it:

| Builder | Message (start) |
|---|---|
| `compileLatencyCheck` | `Latency check requires a timing constraint` |
| `compileErrorRateCheck` | `Cannot extract threshold percentage from error-rate requirement` |
| `compileErrorRateCheck` | `Cannot extract time window from error-rate requirement` |
| `compileSequenceCheck` | `Sequence check requires a timing constraint` |
| `compileSequenceCheck` | `conflicting correlation attributes for requirement …` |
| `resolveOrError` (called by all three `compile*Check` functions) | `Cannot resolve <role> phrase "<phrase>" to a span binding` |
| `ambiguousBindingError` (from `compileRequirements` and `resolveOrError`) | `ambiguous binding: …` |
| missing-binding error helper (from `compileRequirements`, new with 4.12) | `missing binding: …` |

The "must specify an errorCondition" compile error was removed in task 7.9 and no longer exists. A shared constructor, for example `compileError(req, message)`, keeps the field from being forgotten at a new site.

**Error-rate window parsing.** The old window regex captured any word after the number (`(\w+)`), so "over any 2-hours window" captured "hours", failed the `=== 'hour'` test and became 2 minutes, and "over any 5-day window" became 5 minutes. `compileErrorRateCheck` now uses one pattern for every form (requirement 6.13):

```
/\b(?:over\s+(?:any\s+)?|per\s+)(\d+)(?:\s*-\s*|\s+)(second|minute|hour)s?\b(?:\s+window)?/i
```

- Lead-ins: "over N …", "over any N …", "per N …"; the word "window" after the unit is optional.
- Joiner between number and unit: a hyphen (spaces around it allowed) or whitespace.
- Unit: second, minute or hour, singular or plural, case-insensitive. The unit is normalised by dropping the trailing "s" and lowercasing before it is compared.
- Result: seconds give `{ value: N, unit: 's' }`; minutes give `{ value: N, unit: 'm' }`; hours give `{ value: N * 60, unit: 'm' }`. `rawText` is the matched text.

| Text | timeWindow |
|---|---|
| over any 2-hour window | 120 m |
| over 2 hours | 120 m |
| over any 2-hours window | 120 m |
| per 5-minute window | 5 m |
| over any 5 minutes window | 5 m |
| over 30 seconds | 30 s |

Any other unit (day, week, ms) does not match, so the compiler returns the existing `Cannot extract time window from error-rate requirement` compile error instead of silently using minutes (requirement 6.14). Classification (`detectShape`) is unchanged.

**Ambiguous timing.** When `detectShape` finds no shape, `classifyRequirement` checks the response clause for an Ambiguous_Timing_Word before choosing the reason (requirement 9.3):

- Word list (`AMBIGUOUS_TIMING_WORDS` in `src/checks/compiler.ts`): `quickly`, `promptly`, `fast`, `as soon as possible`, `immediately`, `in a timely manner`, `reasonable time`. The task list named the first six; `reasonable time` is included because requirement 9.3 named it from the start.
- Matching: case-insensitive; whole words, so the characters before and after the match must not be a letter, digit, underscore or hyphen ("breakfast" and "fast-check" do not match); runs of whitespace inside a multi-word entry match any whitespace run; double-quoted text in the response is masked first.
- Reason: exactly `ambiguous timing constraint`. Otherwise the reason stays `No supported check shape matches this requirement`.
- Only unobservable requirements are affected. "SHALL respond quickly within 2 seconds" has a timing constraint, so it is still a latency check.

Example: fixture requirement 2.3, "IF the payment gateway is unreachable, THEN THE system SHALL tell the shopper quickly", is unobservable with reason `ambiguous timing constraint`.

**Percentile latency.** A latency check bounds every call in the window, so a requirement that bounds only a share of the calls ("within 300 ms for 99% of requests", "p99", "95th percentile") would be judged far too strictly as one. When `detectShape` gives `latency`, `classifyRequirement` searches every clause (`where`, `while`, `when`, `if`, `response`) for a Percentile_Phrase before resolving bindings (requirement 9.7):

- Pattern (`hasPercentilePhrase` in `src/checks/compiler.ts`): `p` and a one- or two-digit number with an optional decimal part (`p99`, `P99.9`); `percentile` or `percentiles`; or a number, `%` or `percent`, then `of` (`99% of requests`, `99.9 percent of calls`). Case-insensitive, whole words (no letter, digit, underscore or hyphen before or after, so `app99` does not match), with double-quoted text masked first.
- Reason: exactly `percentile latency is not supported` (`PERCENTILE_LATENCY_REASON`). The requirement is unobservable even when its phrases have no binding, since no binding would make the check right.
- Only the latency shape is affected. Error-rate requirements state their ceiling as a percentage by design, and sequence requirements are left as they are.

**Check ids for repeated requirement ids.** Requirement ids come from the caller and can repeat (the same requirement listed twice, or ids built from numbers that recur across files). `compileRequirements` keeps check ids unique within one result: the first check for an id uses the id itself, and later ones get `#2`, `#3`, … (the counter keeps going until it finds an unused id, so a literal input id such as `x#2` cannot collide). `metadata.requirementId` always keeps the original, unsuffixed id. Suffixing is per call, so compiling the same input twice gives the same ids. (Requirement 11.5) Covered by `test/batch.test.ts` ("gives a repeated requirement a #2 check id and keeps the original requirement id in metadata"), the Property 10 unique-id tests and "handles repeated requirement ids entry by entry and suffixes repeated check ids" in `test/checks/compiler.property.test.ts`, and the repeated-requirement case in `test/determinism.property.test.ts`.

**Check metadata numbers.** `buildCheckMetadata` copies `parentRequirement` into `CheckMetadata.requirementNumber` and `requirementNumber` into `CheckMetadata.criterionNumber`, so a check from criterion 3.1 has `requirementNumber: "3"` and `criterionNumber: "3.1"`. Each field is left absent when its source is absent. (The code before this change copied the two fields the other way round. No parser output set them, so only tests that build requirements in code depended on the old mapping: the metadata test in `test/checks/compiler.test.ts` and Property 10 in `test/checks/compiler.property.test.ts`. Task 17.2 updates both.) (Requirement 11.6)

`compileErrorRateCheck` does not require `errorCondition` on the operation's binding. When the binding has a rule, the compiler copies it to `ErrorRateCheck.errorCondition`. When it has none, the field is left absent and the evaluator falls back to span status.

**Threshold percentage parsing.** `compileErrorRateCheck` reads the threshold with `/(\d+(?:\.\d+)?)\s*%/` and `Number.parseFloat`, so the decimal part is kept: "0.5%" gives 0.5, "fewer than 1.25% of requests" gives 1.25, and "2%" gives 2. The earlier pattern `/(\d+)\s*%/` with `parseInt` read "0.5%" as 5, because the match started at the digit after the decimal point. The percentage test in `classifyRequirement` (`hasPercentage`) uses the same number pattern so classification and compilation agree on what counts as a percentage. (Requirement 6.10)

**Correlation attribute conflicts.** `compileSequenceCheck` compares `correlationAttribute` on the trigger binding and the response binding after both resolve:

| Trigger | Response | Result |
|---|---|---|
| absent | absent | sequence check, same-trace matching |
| `a` | absent | sequence check, correlated on `a` |
| absent | `a` | sequence check, correlated on `a` |
| `a` | `a` | sequence check, correlated on `a` |
| `a` | `b` (b ≠ a) | compile error |

The compile error message has the form `conflicting correlation attributes for requirement <requirementId>: trigger binding uses "<a>", response binding uses "<b>"`. The requirement goes into `errors`, not `checks`. Values are compared as exact strings, so `"order.id"` and `"Order.Id"` conflict. As a result, every compiled sequence check carries at most one distinct correlation attribute name. (Requirements 6.11, 6.12)

#### Classification Logic

**Latency Check Detection:**
- Requirement contains timing constraint like "within N seconds/milliseconds"
- Response clause mentions a single operation (maps to one span)
- Example: "WHEN a user authenticates, THE system SHALL respond within 2 seconds". The response is a completion response and there is a WHEN clause, so this is a latency check measured on the trigger span (user authentication).

**Error Rate Check Detection:**
- Requirement mentions failure threshold like "fewer than N%" or "below N%", where N is a whole or decimal number ("0.5%")
- Mentions time window like "over 1 minute" or "per 5-minute window"
- Example: "THE checkout service SHALL keep the failure rate of checkout requests below 1% over any 5-minute window"

**Sequence Check Detection:**
- Event-driven pattern with timing constraint
- Response clause mentions a distinct event/action
- Example: "WHEN an order is placed, THE system SHALL send confirmation within 5 seconds"

**Unobservable Reasons** (exact strings the compiler returns today):
- `ambiguous timing constraint`: no shape matched and the response clause contains an Ambiguous_Timing_Word (see "Ambiguous timing" above)
- `percentile latency is not supported`: the latency shape matched and a clause contains a Percentile_Phrase (see "Percentile latency" above)
- `No supported check shape matches this requirement`: every other unobservable requirement

Reasons such as "describes internal state not exposed in telemetry" or "organizational, not system behavior" would need a classifier the compiler does not have; they are not produced.

#### Binding Resolution

**Matching.** A binding key matches a clause when the key appears in the clause as whole words, case-insensitive. Runs of whitespace in both key and clause count as one space. The characters immediately before and after the match must not be letters, digits or underscore. A key need not equal the whole clause: key "payment" matches the clause "a customer submits a payment".

**Choosing a key.** If several keys match, the longest key wins. If two or more distinct keys tie at the longest length, the result is `ambiguous`. The compiler then reports an "ambiguous binding" compile error naming the phrase and the tied keys, instead of guessing.

**Generic system names.** The system names system, service, application and app need no binding. They are compared case-insensitively after removing a leading "the". Only the phrases that decide what to measure need bindings.

**Completion verbs.** The default list is respond, complete, return, finish, load, plus any `completionVerbs` from the binding file. A response is a completion response when its first word, after removing the timing constraint text, is in that list (case-insensitive).

**Shape first, then bindings.** The compiler decides the shape first, then resolves only the phrases that shape needs:

| Clauses present | Shape | Phrases resolved |
|---|---|---|
| WHEN or IF + timing constraint + completion response | latency | operation from the trigger (WHEN, else IF) |
| WHEN or IF + timing constraint + any other response | sequence | trigger from WHEN/IF; response event from the response clause with timing text removed |
| Timing constraint, no WHEN/IF | latency | operation from the system name, or from the response clause when the system name is generic |
| Error-rate wording (percentage, failure language, time window) | error-rate | operation from the system name, or from the response clause when the system name is generic |
| Anything else | unobservable, with a reason | none |

**Unbound.** If a required phrase has no matching key, the requirement is unbound. `missingBindings` lists that phrase's clause text.

**Examples from the demo shop faults:**

| Fault | Requirement | Keys | Result |
|---|---|---|---|
| Slow DB | WHEN a customer loads the product page, THE system SHALL respond within 2 seconds | "product page" | latency on the trigger; "product page" matches the WHEN clause; "system" is generic |
| Slow DB | THE database SHALL complete each query within 200 ms | "database" | latency on the system name "database" |
| Failing payment | THE payment service SHALL keep the failure rate of payment requests below 1% over any 5-minute window | "payment" | error-rate on "payment" (matched in the system name "payment service") |
| Skipped confirmation email | WHEN an order is placed, THE system SHALL send a confirmation email within 5 seconds | "order", "confirmation email" | sequence; trigger "order", response event "confirmation email"; "send" is not a completion verb |
| Ambiguous | IF a payment receipt fails, THE system SHALL respond within 2 seconds | "payment", "receipt" | both 7 characters and both match the IF clause; "ambiguous binding" compile error naming "a payment receipt fails" and both keys |

### 5. Reference Evaluator

#### Responsibility
Define canonical evaluation semantics for compiled checks against trace data. This is the source of truth for correctness.

#### Input
```typescript
interface EvaluateInput {
  check: CompiledCheck;
  traces: TraceSpan[];
}

interface TraceSpan {
  spanId: string;
  traceId: string;
  spanName: string;
  startTime: number;          // Unix timestamp (ms)
  endTime: number;            // Unix timestamp (ms)
  attributes: Record<string, string | number | boolean>;
  parentSpanId?: string;
  status?: 'UNSET' | 'OK' | 'ERROR';  // OpenTelemetry span status code; absent means UNSET
}
```

#### Output
```typescript
interface EvaluationResult {
  check: CompiledCheck;
  status: 'pass' | 'violation';
  evidence?: ViolationEvidence;
}

interface ViolationEvidence {
  violatingSpans: TraceSpan[];
  reason: string;
  timestamp: number;          // When violation occurred
}
```

#### Core Functions

```typescript
// Main evaluation function
function evaluate(input: EvaluateInput): EvaluationResult;

// Evaluate latency check
function evaluateLatency(check: LatencyCheck, traces: TraceSpan[]): EvaluationResult;

// Evaluate error-rate check
function evaluateErrorRate(check: ErrorRateCheck, traces: TraceSpan[]): EvaluationResult;

// Evaluate sequence check
function evaluateSequence(check: SequenceCheck, traces: TraceSpan[]): EvaluationResult;

// Helper: match span against binding
function matchesBinding(span: TraceSpan, binding: SpanBinding): boolean;

// Helper: calculate span duration
function calculateDuration(span: TraceSpan): number;

// Helper: filter spans by time window
function filterByTimeWindow(spans: TraceSpan[], window: TimingConstraint, endTime: number): TraceSpan[];
```

#### Evaluation Semantics

**Latency Check Evaluation:**
1. Filter traces to spans matching the span binding
2. For each matching span, calculate duration: `endTime - startTime`
3. Convert threshold to milliseconds for comparison
4. If any span duration exceeds threshold, return violation with that span as evidence
5. Otherwise, return pass

**Error Rate Check Evaluation:**
1. Filter traces to spans matching the span binding
2. Convert time window to milliseconds
3. For each possible window end time (sliding window approach):
   a. Determine window start: `windowEnd - timeWindow`
   b. Filter spans to those within this window: `span.endTime >= windowStart && span.endTime <= windowEnd`
   c. Count total spans in window
   d. If total spans < minRequestCount, skip this window (insufficient data)
   e. Count error spans with `isErrorSpan(span, check.errorCondition)` (below)
   f. Calculate error percentage: `(errorCount / totalCount) * 100`
   g. If percentage exceeds threshold, return violation with all error spans in this window as evidence
4. If no window violates threshold, return pass

**Error span test** (`isErrorSpan(span, rule?)`):

| Rule | Span is an error when |
|---|---|
| absent | `span.status === 'ERROR'` (absent status counts as UNSET, so not an error) |
| `{ attribute, equals: v }` | the attribute is present and `value === v` |
| `{ attribute, notEquals: v }` | the attribute is present and `value !== v` |
| `{ attribute, gte: n }` | the attribute is present, `typeof value === 'number'`, and `value >= n` |
| `{ attribute, lte: n }` | the attribute is present, `typeof value === 'number'`, and `value <= n` |

With a rule, span status plays no part. A span without the named attribute is never an error under a rule. Attribute presence is tested with `Object.hasOwn`, so inherited properties such as `toString` do not count.

**Note**: This sliding window approach evaluates ALL possible windows of the specified length, not just one window ending at the latest span. This prevents hiding violations by only checking the most recent window.

**Sequence Check Evaluation:**

Each response span may answer **at most one** trigger. Before this rule, one "confirmation email" span could satisfy any number of "order placed" spans, so a shop that sent one email for two orders passed the check.

**Related responses.** A response span R is related to a trigger span X when R matches the response binding, R is not the same span as X (same traceId and spanId), and:
- **Same-trace (default, no correlation attribute):** `R.traceId === X.traceId`.
- **Cross-trace (correlation attribute set):** both spans have the attribute (`Object.hasOwn`) and the values are strictly equal.

R is a **valid answer** for X when it is related and `X.endTime <= R.startTime <= X.endTime + timeWindow` (inclusive at both ends).

**Pairing algorithm (earliest first):**
1. `triggers` = spans matching the trigger binding; `responses` = spans matching the response binding. Both keep input order.
2. Sort `triggers` by `endTime` ascending; ties keep input order (stable sort).
3. Start with every response unused. For each trigger in that order, among the unused valid answers pick the one with the smallest `startTime` (ties: earliest in input order), mark it used, and record the trigger as answered.
4. Every trigger left unanswered is a violation. If there are none, return pass.
5. Otherwise return a violation whose `violatingSpans` are the unanswered triggers **in input order**, with `timestamp = min(unanswered endTime) + timeWindow` and the reason naming the count, the two span names and the window, as now.

**Why greedy is enough.** Relatedness splits the spans into groups (one trace, or one correlation value) that never share a response, and inside a group every trigger's acceptance window has the same length T. With equal-length windows, ordering triggers by `endTime` also orders the windows' closing edges, and giving each trigger the earliest available answer is the classic optimal strategy for matching points to intervals. So the greedy pairing answers as many triggers as any one-to-one assignment could: a violation means no one-to-one assignment exists, not that the algorithm picked badly. Property 25 checks this against a brute-force maximum matching. Spans that match both bindings are the one exception to the clean interval picture (a span cannot answer itself, but may answer another trigger); the compiler's bindings and the test arbitraries keep the two span names distinct, and the evaluator still applies the same greedy rule if they coincide.

**Worked example (cross-trace, correlation attribute `order.id`, window 5 s):**

| Input order | Span | traceId | order.id | startTime | endTime |
|---|---|---|---|---|---|
| 0 | order.place (A) | t1 | o-1 | 0 | 100 |
| 1 | order.place (B) | t2 | o-1 | 150 | 300 |
| 2 | email.send (E) | t3 | o-1 | 1000 | 1100 |

1. Triggers by `endTime`: A (100), B (300).
2. A's window is [100, 5100]. E starts at 1000 and shares `o-1`, so A takes E.
3. B's window is [300, 5300]. E would fit, but it is used. B has no answer.
4. Result: violation, `violatingSpans = [B]`, `timestamp = 300 + 5000 = 5300`.

Under the old rule this input passed. The same-trace case behaves the same way with all three spans in one trace and no correlation attribute.

**Complexity.** For n triggers and m responses this is O(n·m) after an O(n log n) sort, in line with the reference evaluator's preference for clarity over speed.

**One correlation attribute name.** The evaluator reads `responseEvent.correlationAttribute ?? triggerEvent.correlationAttribute`. Because the compiler rejects checks whose two bindings declare different values (see "Correlation attribute conflicts" in section 4), a compiled sequence check gives the evaluator only one correlation attribute name, and the order of that lookup does not change the result. The deserializer does not repeat this check, so a hand-written serialized check with two different values would still be evaluated with the response binding's value.

**Note**: Cross-trace correlation enables checking async workflows (e.g., order placed → confirmation email sent via queue) where the trigger and response occur in different distributed traces but share a correlation identifier like `order.id`.

#### Purity Constraints

- **No I/O**: Evaluator operates only on in-memory data structures
- **No mutations**: Input traces are not modified
- **Deterministic**: Same inputs always produce same outputs
- **Stateless**: Each evaluation is independent

## Data Models

### Intermediate Form (Compiled Checks)

All compiled checks are serializable to JSON for persistence and transmission:

```typescript
interface SerializedCheck {
  version: string;            // Schema version
  check: CompiledCheck;
}
```

Example serialized latency check:
```json
{
  "version": "2.0",
  "check": {
    "type": "latency",
    "id": "check-001",
    "threshold": {
      "value": 2,
      "unit": "s",
      "rawText": "within 2 seconds"
    },
    "spanBinding": {
      "spanName": "auth.login"
    },
    "metadata": {
      "requirementId": "req-001",
      "requirementText": "WHEN a user authenticates, THE system SHALL respond within 2 seconds",
      "filePath": ".kiro/specs/auth/requirements.md",
      "lineNumber": 42,
      "requirementNumber": "3",
      "criterionNumber": "3.1"
    }
  }
}
```

Example serialized error-rate check with a rule (metadata shortened):
```json
{
  "version": "2.0",
  "check": {
    "type": "error-rate",
    "id": "check-002",
    "thresholdPercentage": 1,
    "timeWindow": { "value": 5, "unit": "minutes", "rawText": "over any 5-minute window" },
    "minRequestCount": 20,
    "spanBinding": {
      "spanName": "http.checkout",
      "errorCondition": { "attribute": "http.status_code", "gte": 500 }
    },
    "errorCondition": { "attribute": "http.status_code", "gte": 500 },
    "metadata": { "requirementId": "req-002", "requirementText": "..." }
  }
}
```

**Schema version 2.0.** The serialized check schema version moves from `"1.0"` to `"2.0"` because `errorCondition` changed from a string to an `ErrorConditionRule` object and became optional on `ErrorRateCheck`. The serializer:

- writes `"version": "2.0"`;
- accepts only `"2.0"` on read and returns an "Unsupported serialized check version" error for `"1.0"`, since a 1.0 string `errorCondition` has no faithful mapping to a rule;
- writes `errorCondition` on `spanBinding` and on `ErrorRateCheck` only when present, and on read restores it with the same validation as `loadBindings` (one attribute, exactly one operator, typed operand, no unknown keys);
- preserves operand types exactly, so `500` and `"500"` stay distinct after a round trip.

`TraceSpan.status` is part of trace input, not of a compiled check, so the check serializer does not carry it. Any later code that serializes spans (for example violation evidence in the store) must keep `status` when present and omit it when absent.

### Time Representation

All time values use consistent units:
- **Parsing**: Preserve original unit from requirement text
- **Storage**: Store both numeric value and unit
- **Evaluation**: Convert to milliseconds for comparison
- **Display**: Format based on magnitude (ms for < 1s, s otherwise)

Conversion functions:
```typescript
function toMilliseconds(constraint: TimingConstraint): number;
function formatDuration(ms: number): string;
```

## Testing Strategy

### Property-Based Testing with fast-check

The pure, deterministic nature of the parser, compiler, and evaluator enables comprehensive property-based testing.

#### Test Framework
- **Library**: fast-check
- **Runner**: Vitest
- **Iterations**: Minimum 100 per property test

#### Unit Tests
- **Specific examples**: Test known requirement patterns and edge cases
- **Error conditions**: Test malformed requirements, invalid bindings
- **Integration points**: Test component boundaries
- Focus on concrete scenarios that demonstrate correct behavior

#### Property Tests
- **Universal properties**: Test invariants that hold for all inputs
- **Randomization**: Generate varied inputs to find edge cases
- Tag format: `// Feature: ears-compiler, Property {number}: {property_text}`

#### Branch Coverage Is Shown by Fixed Examples
Property tests assert only universal properties: statements that must hold for every generated input. They do not count outcomes across random runs, for example "at least one pass and one violation per check type was generated". Such counts depend on the random seed, so they fail intermittently even when the code is correct. Property 11 failed this way when it also asserted per-type outcome coverage.

Branch coverage is shown by fixed unit examples instead. `test/evaluator/reference.test.ts` holds one passing and one violating example for each check type (latency, error-rate, sequence). For error rate, the examples include both the default span-status test and a rule override.

#### Type-Checking Tests
`tsconfig.json` includes only `src/` (and sets `rootDir` to `./src` and excludes `test`), so `npm run typecheck` never sees test code, and Vitest strips types without checking them. Type errors in tests therefore went unnoticed: `console` in `test/checks/compiler.test.ts`, `structuredClone` in `test/evaluator/reference.property.test.ts` and `test/evaluator/reference.test.ts` (both are globals declared by Node types, absent from the `ES2022` lib), and two comparisons in `test/ears/parser.property.test.ts` against unit strings (`'millisecond'`, `'second'`) that the generator's union type cannot produce.

A second config, `tsconfig.test.json`, closes the gap:

- `extends: "./tsconfig.json"`;
- `include: ["src/**/*", "test/**/*"]`, and `exclude: ["node_modules", "dist"]` so the base exclusion of `test` is replaced;
- `rootDir: "."`, `noEmit: true`, and `types: ["node"]` (from the existing `@types/node` dev dependency);
- strict options are inherited unchanged.

`package.json` gains `"typecheck:test": "tsc -p tsconfig.test.json"`, and `npm test` becomes `npm run typecheck && npm run typecheck:test && vitest --run`. Node types are scoped to the test config, so `src/` stays type-checked without Node globals, which keeps the purity rule visible to the compiler. (Requirement 12.11)

### Test Organization

```
test/
  ears/
    parser.test.ts                  # Parser unit tests (incl. FOR ALL skipping, own-spec error/skip counts, criterion numbers, IF without THEN, quoted timing)
    parser.property.test.ts         # Properties 2, 3, 4, 20
    pretty-printer.test.ts
    pretty-printer.property.test.ts # Property 1
  checks/
    bindings.test.ts                # Binding loader unit tests
    bindings.property.test.ts       # Properties 5, 23
    binding-resolution.test.ts      # Binding resolution examples
    compiler.test.ts                # Compiler unit tests (incl. decimal percentages, correlation conflicts, window units, ambiguous timing, compile error text, mixed ambiguous/missing, metadata numbers, percentile latency)
    compiler.property.test.ts       # Properties 6, 7, 8, 10, 21, 24
    serializer.test.ts
    serializer.property.test.ts     # Property 9
  evaluator/
    arbitraries.ts                  # Shared fast-check generators
    reference.test.ts               # Reference evaluator unit tests (incl. two orders, one email)
    reference.property.test.ts      # Properties 11, 19
    latency.property.test.ts        # Properties 12, 13
    error-rate.property.test.ts     # Properties 14, 15
    error-condition.property.test.ts # Property 22
    sequence.property.test.ts       # Properties 16, 17, 18, 25
  fixtures/
    requirements.md                 # Test requirement documents
    bindings.json                   # Test binding files
    traces.json                     # Synthetic trace data
```

**Note**: Property-based test files use the `.property.test.ts` naming pattern to ensure Vitest discovers and runs them alongside regular `.test.ts` files.

## Error Handling

### Error Categories

1. **Parse Errors**: Malformed EARS syntax, missing keywords
2. **Binding Errors**: Invalid binding file JSON, schema violations
3. **Compile Errors**: Internal compiler failures during check generation
4. **Evaluation Errors**: Invalid trace data format (should not occur with well-typed inputs)

### Error Reporting Strategy

- **Descriptive messages**: Explain what went wrong and why
- **Context**: Include line numbers, file paths, surrounding text
- **Actionable**: Suggest how to fix the issue
- **Non-fatal batch processing**: Continue processing remaining requirements when one fails

### Skipped Lines Are Not Errors

A Property_Line ("FOR ALL … SHALL …") goes to `ParseResult.skipped` with reason `'property'`, never to `errors` and never to `requirements`. Callers that report coverage list skipped lines separately, so a spec full of correctness properties does not look broken and the properties are not silently dropped either. A line that starts with "FOR ALL" but lacks SHALL is still a parse error with the usual missing-keyword message.

```
Skipped line 78 (property): "1. FOR ALL valid EARS requirement objects, parsing then printing then parsing SHALL produce an equivalent requirement object (structural round-trip property)"
```

### Error Types

```typescript
interface ParseError {
  type: 'parse';
  message: string;
  lineNumber?: number;
  position?: number;
  context?: string;
}

// Not an error type: reported beside errors in ParseResult.skipped (see section 1).
interface SkippedLine {
  lineNumber: number;
  text: string;
  reason: 'property';
}

interface BindingError {
  type: 'binding';
  message: string;
  lineNumber?: number;
}

interface CompileError {
  type: 'compile';
  requirementId: string;
  requirementText: string;    // Verbatim source text, or text rebuilt from clauses
  message: string;
}

type EARSCompilerError = ParseError | BindingError | CompileError;
```

### Error Examples

**Parse Error:**
```
Parse error at line 42: Missing required keyword 'SHALL'
Context: "WHEN user logs in, THE system responds within 2 seconds"
```

**Binding Error:**
```
Binding error at line 15: Invalid span binding format
Expected: { "spanName": "...", "attributes": [...] }
```

**Binding Error (error condition rule):**
```
Invalid errorCondition for phrase "checkout": expected exactly one of equals, notEquals, gte, lte; found gte, lte
```

**Parse Error (IF without THEN):**
```
Parse error at line 12: Unwanted-event requirement starting with IF requires THEN: expected "IF <condition>, THEN THE <system> SHALL <response>"
Context: "3. IF the gateway is down, THE system SHALL retry the charge"
```

**Compile Error:**
```
Compile error for requirement req-006: missing binding: "a refund is issued" matches no binding key
Requirement: "WHEN a refund is issued, THE system SHALL notify the cart item owner within 10 seconds"
```

With keys "cart" and "item" bound and nothing matching "a refund is issued", this is the second of two errors for the requirement; the first is `ambiguous binding: "notify the cart item owner" matches keys "cart", "item" of equal length`.

A requirement with vague timing such as "quickly" is not a compile error; it is unobservable with reason `ambiguous timing constraint`.

## Migration and Compatibility

### Versioning Strategy

- **Binding file version**: `"version": "1.0"`
- **Serialized check version**: `"version": "2.0"` (was `"1.0"`; bumped when `errorCondition` became an `ErrorConditionRule`)
- **Parser output version**: Implicit in type definitions

### Future Extensions

The design accommodates future check shapes:
- Additional pattern recognition in classifier
- New `CompiledCheck` union members
- New evaluation functions in reference evaluator
- Backwards compatibility maintained through versioned schemas

### Dogfooding Requirement

The parser MUST successfully parse all requirements in this repository's `.kiro/specs/` directory, with zero parse errors; FOR ALL property lines count as skipped, not as failures. This serves as:
- **Regression test**: Ensures real-world requirements continue to parse
- **Validation**: Proves the parser handles actual usage
- **Feedback loop**: Parsing failures in our own specs indicate parser bugs

## Performance Considerations

### Parser Performance

- **Target**: Parse 1000 requirements in < 100ms
- **Approach**: Single-pass parsing where possible, minimal backtracking
- **Trade-off**: Favor correctness and clarity over micro-optimizations

### Compiler Performance

- **Target**: Compile 1000 requirements in < 200ms
- **Approach**: Single pass through requirements, constant-time binding lookups
- **Batching**: Process all requirements in one operation

### Reference Evaluator Performance

- **Not a concern**: Reference evaluator prioritizes correctness and simplicity
- **Usage**: Used for property tests and validation, not production evaluation
- **Trade-off**: Clarity over speed; the streaming evaluator (phase 2) handles performance

## Dependencies

### Required npm Packages

```json
{
  "dependencies": {
    "typescript": "^5.3.0"
  },
  "devDependencies": {
    "vitest": "^1.0.0",
    "fast-check": "^3.15.0",
    "@types/node": "^22.0.0"
  }
}
```

### Type Definitions

All types defined in this design will live in:
```
src/ears/types.ts
src/checks/types.ts
src/evaluator/types.ts
```

### Zero Runtime Dependencies

The parser, compiler, and evaluator have **zero runtime dependencies** beyond Node.js standard library. This ensures:
- Minimal attack surface
- Fast installation
- Long-term maintainability
- Easy property testing

## Security Considerations

### Input Validation

- **Markdown parsing**: Treat input as untrusted; guard against malicious markdown
- **Binding files**: Validate JSON schema before processing
- **Trace data**: Validate span structure in evaluator (though type system provides primary defense)

### No Code Execution

- Parser does not evaluate expressions or execute code
- Binding files are declarative data, not executable
- No dynamic `eval()` or similar constructs

### Resource Limits

- **Maximum requirement length**: 10,000 characters per requirement
- **Maximum binding file size**: 1MB
- **Maximum trace collection size**: 10,000 spans per evaluation (for reference evaluator)

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system—essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Round-trip preservation

*For any* valid EARS requirement object, parsing after printing should produce an equivalent requirement object (parse(print(req)) ≡ req)

**Validates: Requirements 3.1**

### Property 2: Pattern classification completeness

*For any* EARS requirement string, the parser should classify it as exactly one of the six patterns (ubiquitous, event-driven, state-driven, unwanted-event, optional-feature, complex) or return a parse error

**Validates: Requirements 1.2, 1.3, 1.4, 1.5, 1.6, 1.7**

### Property 3: Timing constraint extraction

*For any* requirement containing a timing phrase matching "within N (seconds|milliseconds|ms|s)", the parser should extract the numeric value and time unit correctly

**Validates: Requirements 1.9**

### Property 4: Error reporting for malformed requirements

*For any* requirement string missing the SHALL keyword or with invalid EARS syntax, the parser should return a descriptive error with line number information. This includes, *for any* condition, system and response words, a statement starting with IF that has no THEN outside double-quoted text (with or without a THEN inside quotes): the result is a parse error whose message contains "requires THEN", never a requirement

**Validates: Requirements 1.8, 1.15, 9.1, 9.2**

### Property 5: Binding resolution determinism

*For any* clause and binding file whose keys are generated as substrings (whole-word runs) of the clause, resolution is deterministic, returns the longest matching key, and reports ambiguous when distinct keys tie at the longest length

**Validates: Requirements 4.1, 4.2, 4.4, 5.7**

### Property 6: Check shape classification

*For any* parsed requirement with an explicit binding, the compiler should classify it as exactly one of: latency check, error-rate check, sequence check, or unobservable

**Validates: Requirements 5.1, 5.2, 5.3, 5.4, 5.5**

### Property 7: Unobservable requirements include reasons

*For any* requirement classified as unobservable, the compiler should provide a non-empty reason string explaining why it cannot be observed

**Validates: Requirements 5.6, 9.3**

### Property 8: Compiled check completeness

*For any* requirement classified as observable, the compiler should produce a check containing all required fields for that check shape (threshold/window/events/span binding)

**Validates: Requirements 6.1, 6.2, 6.3**

### Property 9: Check serialization round-trip

*For any* compiled check, serializing to JSON and deserializing should produce an equivalent check object (deserialize(serialize(check)) ≡ check). The generators include error-rate checks and span bindings with and without an `ErrorConditionRule`, covering every operator and every operand type.

**Validates: Requirements 6.7, 6.9**

### Property 10: Metadata traceability

*For any* compiled check, the metadata should include the original requirement text, file path, line number, and a unique identifier; and *for any* optional `requirementNumber` and `parentRequirement` on the source requirement, the check's `criterionNumber` equals the requirement's `requirementNumber` and the check's `requirementNumber` equals the requirement's `parentRequirement` (each absent when its source is absent)

**Validates: Requirements 11.1, 11.2, 11.3, 11.4, 11.5, 11.6**

### Property 11: Reference evaluator determinism

*For any* compiled check and collection of trace spans, evaluating twice should produce identical results

**Validates: Requirements 7.3, 12.4, 12.5, 12.6, 13.1**

### Property 12: Latency violation detection

*For any* latency check with threshold T, when given trace spans where at least one span's duration exceeds T, the reference evaluator should return a violation with that span as evidence

**Validates: Requirements 7.4, 8.1**

### Property 13: Latency compliance verification

*For any* latency check with threshold T, when given trace spans where all span durations are ≤ T, the reference evaluator should return a success result

**Validates: Requirements 7.7, 8.2**

### Property 14: Error-rate violation detection

*For any* error-rate check with threshold percentage P and time window W, when given traces where the percentage of error spans within window W exceeds P, the reference evaluator should return a violation with error spans as evidence

**Validates: Requirements 7.5, 8.3**

### Property 15: Error-rate compliance verification

*For any* error-rate check with threshold percentage P and time window W, when given traces where the percentage of error spans within window W is ≤ P, the reference evaluator should return a success result

**Validates: Requirements 7.7, 8.4**

### Property 16: Sequence violation detection (timing)

*For any* sequence check with events X→Y and time window T, when given traces where event Y occurs more than T time after event X, the reference evaluator should return a violation

**Validates: Requirements 7.6, 8.5**

### Property 17: Sequence violation detection (missing event)

*For any* sequence check with events X→Y, when given traces where event X occurs but event Y is missing, the reference evaluator should return a violation

**Validates: Requirements 7.6, 8.7**

### Property 18: Sequence compliance verification

*For any* sequence check with events X→Y and time window T, and any traces in which every trigger span X has its own related response span Y (a different Y for each trigger) starting within T after that trigger ends, the reference evaluator should return a success result, whatever extra late, early, unrelated or non-matching spans are added

**Validates: Requirements 7.7, 7.9, 7.10, 8.6**

### Property 19: Violation evidence completeness

*For any* evaluation resulting in a violation, the result should include the violating trace spans as evidence

**Validates: Requirements 7.8**

### Property 20: Batch processing completeness

*For any* collection of requirements (both valid and invalid, with or without FOR ALL property lines), batch parsing should return all successfully parsed requirements plus all parse errors plus all skipped property lines, without stopping at the first error; every numbered line lands in exactly one of the three lists

**Validates: Requirements 1.13, 10.2, 10.5**

### Property 21: Batch compilation completeness

*For any* collection of parsed requirements, batch compilation should return all compiled checks, all unobservable requirements with reasons, all unbound requirements with missing bindings, and all compilation errors. Every requirement lands in exactly one of `checks`, `unobservable`, `unbound` or `errors`; a requirement in `errors` may contribute several entries (one per ambiguous phrase, then one per missing phrase when both kinds occur), and every compile error's `requirementText` is non-empty

**Validates: Requirements 4.12, 4.13, 9.6, 10.4, 10.5**

### Property 22: Error span classification

*For any* span and any optional `ErrorConditionRule`, `isErrorSpan` satisfies all of the following:
- with no rule, the span is an error exactly when `status === 'ERROR'`;
- with a rule, changing the span's status never changes the result;
- with a rule, a span lacking the named attribute is not an error;
- with a `gte` or `lte` rule, a non-numeric attribute value is not an error, and a numeric value is an error exactly when `value >= n` or `value <= n` respectively;
- for a span that has the attribute, `equals: v` and `notEquals: v` give opposite results, and `equals: v` is true only when the value has the same type as `v` (so `500` and `"500"` never match each other).

**Validates: Requirements 14.1, 14.2, 14.3, 14.4, 14.5, 14.6, 14.7, 14.8, 14.9, 14.10**

### Property 23: Invalid error condition rules are rejected

*For any* phrase and any malformed `errorCondition` value (not an object; missing, empty or non-string `attribute`; zero or several operators; an unknown key; a non-number `gte`/`lte`; a non-primitive `equals`/`notEquals`), `loadBindings` returns a `BindingError` whose message contains the phrase

**Validates: Requirements 4.7, 4.8, 4.9, 4.10, 4.11**

### Property 24: Conflicting correlation attributes are rejected

*For any* sequence requirement and any pair of optional `correlationAttribute` values on its trigger and response bindings, compilation returns a compile error containing "conflicting correlation attributes", both values and the requirement id exactly when both values are present and differ; otherwise it returns a sequence check whose two bindings carry at most one distinct correlation attribute name

**Validates: Requirements 6.11, 6.12**

### Property 25: One response per trigger

*For any* sequence check and any trace collection (several related triggers, responses inside, before and after their windows, unrelated spans), the number of spans in the violation evidence equals the number of trigger spans minus the size of a maximum one-to-one matching between triggers and their valid answers, computed in the test by a brute-force bipartite matcher; the result is a pass exactly when that difference is zero, and every evidence span is a trigger span

**Validates: Requirements 7.6, 7.9, 7.10**

## Open Questions for User Review

1. **Binding file format**: JSON chosen for simplicity. Should we support YAML as well, or keep it strict JSON?

2. **Time unit normalization**: Should we normalize time units during parsing (always store as milliseconds) or preserve the original unit?

3. **Error recovery**: Should the parser attempt to recover from syntax errors and continue parsing, or should it stop at the first error?

4. **Check ID generation**: Should check IDs be deterministic (hash of requirement text) or random UUIDs?

5. **Phrase extraction heuristics**: How aggressive should the compiler be in extracting phrases from requirements? Should "user authentication" and "authentication" be treated as the same phrase?

6. **IF without THEN inside complex statements**: The IF-without-THEN parse error (requirement 1.15) covers statements that start with IF. A complex statement such as `WHERE x, IF y, THE system SHALL z` still loses its IF clause silently. Should the rule extend to an IF clause after a WHERE or WHILE clause?

