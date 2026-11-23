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
  requirementNumber?: string; // e.g., "1", "3.2"
  parentRequirement?: string; // For acceptance criteria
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

#### Implementation Notes

- Use a **two-pass approach**: First pass identifies requirement blocks and boundaries, second pass parses individual statements
- Maintain **line number tracking** throughout parsing for error reporting
- Handle **acceptance criteria numbering** by looking for patterns like `1.`, `2.`, etc.
- Extract **timing constraints** using regex matching for patterns like `within N (seconds|milliseconds|ms|s)`
- Store **raw text** of timing constraints for round-trip fidelity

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
  errorCondition?: string;    // Attribute name indicating error (e.g., "error", "status_code")
  correlationAttribute?: string;  // Optional attribute for cross-trace correlation (e.g., "order.id")
}

interface AttributeFilter {
  key: string;                // Attribute key
  value?: string | number;    // Optional value constraint
}
```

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
      ],
      "errorCondition": "error"
    },
    "database query": {
      "spanName": "db.query",
      "attributes": [
        { "key": "db.system", "value": "postgresql" }
      ],
      "errorCondition": "error"
    },
    "order processing": {
      "spanName": "order.process",
      "errorCondition": "status_code"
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
  thresholdPercentage: number;  // e.g., 5 for "5%"
  timeWindow: TimingConstraint;
  minRequestCount: number;      // Minimum requests per window for evaluation (e.g., 20)
  spanBinding: SpanBinding;
  errorCondition: string;         // Attribute name indicating error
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
  requirementNumber?: string;
  criterionNumber?: string;
}

interface UnobservableRequirement {
  requirement: Requirement;
  reason: string;               // Human-readable explanation
}

interface UnboundRequirement {
  requirement: Requirement;
  missingBindings: string[];    // Phrase names not found in binding file
}

type CompileError = 
  | ParseError 
  | BindingError 
  | { type: 'compile'; requirementId: string; message: string };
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
  { ambiguous: true; ambiguousBindings: AmbiguousBinding[] };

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

#### Classification Logic

**Latency Check Detection:**
- Requirement contains timing constraint like "within N seconds/milliseconds"
- Response clause mentions a single operation (maps to one span)
- Example: "WHEN a user authenticates, THE system SHALL respond within 2 seconds". The response is a completion response and there is a WHEN clause, so this is a latency check measured on the trigger span (user authentication).

**Error Rate Check Detection:**
- Requirement mentions failure threshold like "fewer than N%" or "below N%"
- Mentions time window like "over 1 minute" or "per 5-minute window"
- Example: "THE checkout service SHALL keep the failure rate of checkout requests below 1% over any 5-minute window"

**Sequence Check Detection:**
- Event-driven pattern with timing constraint
- Response clause mentions a distinct event/action
- Example: "WHEN an order is placed, THE system SHALL send confirmation within 5 seconds"

**Unobservable Reasons:**
- "No supported check shape matches this requirement"
- "Timing constraint is ambiguous (e.g., 'quickly', 'reasonable time')"
- "Requirement describes internal state not exposed in telemetry"
- "Requirement is organizational/process-oriented, not system behavior"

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
   e. Count spans with error condition attribute set
   f. Calculate error percentage: `(errorCount / totalCount) * 100`
   g. If percentage exceeds threshold, return violation with all error spans in this window as evidence
4. If no window violates threshold, return pass

**Note**: This sliding window approach evaluates ALL possible windows of the specified length, not just one window ending at the latest span. This prevents hiding violations by only checking the most recent window.

**Sequence Check Evaluation:**

**Same-Trace Sequences (default behavior):**
1. Filter traces to spans matching trigger event binding (event X)
2. For each trigger span:
   a. Find spans matching response event binding (event Y) in the same trace (matching traceId)
   b. Filter response spans to those occurring after trigger span
   c. Check if any response span occurs within time window: `responseStartTime - triggerEndTime <= timeWindow`
   d. If no response within window, record violation
   e. If no response at all, record violation
3. If any trigger has no valid response, return violation with trigger span as evidence
4. Otherwise, return pass

**Cross-Trace Sequences (when correlationAttribute is specified):**
1. Filter traces to spans matching trigger event binding (event X)
2. For each trigger span:
   a. Extract correlation value from trigger span: `trigger.attributes[correlationAttribute]`
   b. Find spans matching response event binding (event Y) with the same correlation value
   c. Filter response spans to those occurring after trigger span
   d. Check if any response span occurs within time window: `responseStartTime - triggerEndTime <= timeWindow`
   e. If no response within window, record violation
   f. If no response at all, record violation
3. If any trigger has no valid response, return violation with trigger span as evidence
4. Otherwise, return pass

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
  "version": "1.0",
  "check": {
    "type": "latency",
    "id": "check-001",
    "threshold": {
      "value": 2,
      "unit": "s",
      "rawText": "within 2 seconds"
    },
    "spanBinding": {
      "spanName": "auth.login",
      "errorCondition": "error"
    },
    "metadata": {
      "requirementId": "req-001",
      "requirementText": "WHEN a user authenticates, THE system SHALL respond within 2 seconds",
      "filePath": ".kiro/specs/auth/requirements.md",
      "lineNumber": 42,
      "requirementNumber": "3",
      "criterionNumber": "1"
    }
  }
}
```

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

### Test Organization

```
test/
  ears/
    parser.test.ts              # Parser unit tests
    parser.property.test.ts     # Parser property tests
    pretty-printer.test.ts
  checks/
    compiler.test.ts            # Compiler unit tests
    compiler.property.test.ts   # Compiler property tests
    latency.property.test.ts    # Latency check properties
    error-rate.property.test.ts # Error rate check properties
    sequence.property.test.ts   # Sequence check properties
  evaluator/
    reference.test.ts           # Reference evaluator unit tests
    reference.property.test.ts  # Reference evaluator properties
  fixtures/
    requirements.md             # Test requirement documents
    bindings.json               # Test binding files
    traces.json                 # Synthetic trace data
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

### Error Types

```typescript
interface ParseError {
  type: 'parse';
  message: string;
  lineNumber?: number;
  position?: number;
  context?: string;
}

interface BindingError {
  type: 'binding';
  message: string;
  lineNumber?: number;
}

type EARSCompilerError = ParseError | BindingError | { type: 'compile'; requirementId: string; message: string };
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

**Compile Error:**
```
Compile error for requirement req-001: Cannot extract timing constraint from ambiguous phrase "quickly"
```

## Migration and Compatibility

### Versioning Strategy

- **Binding file version**: `"version": "1.0"`
- **Serialized check version**: `"version": "1.0"`
- **Parser output version**: Implicit in type definitions

### Future Extensions

The design accommodates future check shapes:
- Additional pattern recognition in classifier
- New `CompiledCheck` union members
- New evaluation functions in reference evaluator
- Backwards compatibility maintained through versioned schemas

### Dogfooding Requirement

The parser MUST successfully parse all requirements in this repository's `.kiro/specs/` directory. This serves as:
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

*For any* requirement string missing the SHALL keyword or with invalid EARS syntax, the parser should return a descriptive error with line number information

**Validates: Requirements 1.8, 9.1, 9.2**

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

*For any* compiled check, serializing to JSON and deserializing should produce an equivalent check object (deserialize(serialize(check)) ≡ check)

**Validates: Requirements 6.7**

### Property 10: Metadata traceability

*For any* compiled check, the metadata should include the original requirement text, file path, line number, and a unique identifier

**Validates: Requirements 11.1, 11.2, 11.3, 11.4, 11.5**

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

*For any* sequence check with events X→Y and time window T, when given traces where event Y occurs within T time after event X, the reference evaluator should return a success result

**Validates: Requirements 7.7, 8.6**

### Property 19: Violation evidence completeness

*For any* evaluation resulting in a violation, the result should include the violating trace spans as evidence

**Validates: Requirements 7.8**

### Property 20: Batch processing completeness

*For any* collection of requirements (both valid and invalid), batch parsing should return all successfully parsed requirements plus all parse errors, without stopping at the first error

**Validates: Requirements 10.2, 10.5**

### Property 21: Batch compilation completeness

*For any* collection of parsed requirements, batch compilation should return all compiled checks, all unobservable requirements with reasons, all unbound requirements with missing bindings, and all compilation errors

**Validates: Requirements 10.4, 10.5**

## Open Questions for User Review

1. **Binding file format**: JSON chosen for simplicity. Should we support YAML as well, or keep it strict JSON?

2. **Time unit normalization**: Should we normalize time units during parsing (always store as milliseconds) or preserve the original unit?

3. **Error recovery**: Should the parser attempt to recover from syntax errors and continue parsing, or should it stop at the first error?

4. **Check ID generation**: Should check IDs be deterministic (hash of requirement text) or random UUIDs?

5. **Phrase extraction heuristics**: How aggressive should the compiler be in extracting phrases from requirements? Should "user authentication" and "authentication" be treated as the same phrase?

