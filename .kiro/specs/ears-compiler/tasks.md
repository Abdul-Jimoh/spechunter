# Implementation Plan: EARS Compiler

## Overview

This implementation plan breaks down the EARS Compiler into discrete coding tasks, building from foundational type definitions through parser, compiler, and reference evaluator. The plan emphasizes incremental validation through property-based testing, ensuring each component is correct before building on it.

## Tasks

- [x] 1. Set up project structure and type definitions
  - Create directory structure: `src/ears/`, `src/checks/`, `src/evaluator/`, `test/ears/`, `test/checks/`, `test/evaluator/`, `test/fixtures/`
  - Define core types in `src/ears/types.ts`: `Requirement`, `EARSPattern`, `RequirementClauses`, `TimingConstraint`, `RequirementMetadata`, `ParseResult`, `ParseError`
  - Define check types in `src/checks/types.ts`: `CompiledCheck`, `LatencyCheck`, `ErrorRateCheck`, `SequenceCheck`, `CheckMetadata`, `BindingFile`, `SpanBinding`, `CompileResult`, `UnobservableRequirement`, `UnboundRequirement`
  - Define evaluator types in `src/evaluator/types.ts`: `TraceSpan`, `EvaluateInput`, `EvaluationResult`, `ViolationEvidence`
  - Set up TypeScript config with strict mode enabled
  - Configure Vitest and fast-check in package.json
  - _Requirements: 12.7, 12.8, 12.9, 12.10_

- [x] 2. Implement EARS Parser
  - [x] 2.1 Implement core parsing functions
    - Write `parseRequirements(input: ParseInput): ParseResult` in `src/ears/parser.ts`
    - Write `parseRequirementStatement(text: string, lineNumber: number): Requirement | ParseError`
    - Write `extractTimingConstraint(text: string): TimingConstraint | null` to extract timing phrases
    - Write `determinePattern(clauses: RequirementClauses): EARSPattern` to classify EARS patterns
    - Implement two-pass parsing: first pass identifies requirement blocks, second pass parses statements
    - Track line numbers throughout parsing for error reporting
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 1.10_
  
  - [x] 2.2 Write unit tests for parser
    - Test parsing ubiquitous pattern requirements
    - Test parsing event-driven, state-driven, unwanted-event, optional-feature, and complex patterns
    - Test timing constraint extraction for "within N seconds", "within N milliseconds", "within N ms"
    - Test error handling for malformed requirements (missing SHALL keyword, invalid syntax)
    - Test acceptance criteria numbering and parent requirement association
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 1.10_
  
  - [x] 2.3 Write property test for timing constraint extraction
    - **Property 3: Timing constraint extraction**
    - **Validates: Requirements 1.9**
    - Generate random timing phrases matching "within N (seconds|milliseconds|ms|s)"
    - Verify parser extracts correct numeric value and time unit
    - Use fast-check with minimum 100 iterations
    - File: `test/ears/parser.property.test.ts`
    - _Requirements: 1.9_
  
  - [x] 2.4 Write property test for pattern classification completeness
    - **Property 2: Pattern classification completeness**
    - **Validates: Requirements 1.2, 1.3, 1.4, 1.5, 1.6, 1.7**
    - Generate random EARS requirement strings with various clause combinations
    - Verify each is classified as exactly one of six patterns or returns parse error
    - Use fast-check with minimum 100 iterations
    - File: `test/ears/parser.property.test.ts`
    - _Requirements: 1.2, 1.3, 1.4, 1.5, 1.6, 1.7_
  
  - [x] 2.5 Write property test for error reporting
    - **Property 4: Error reporting for malformed requirements**
    - **Validates: Requirements 1.8, 9.1, 9.2**
    - Generate requirements missing SHALL keyword or with invalid EARS syntax
    - Verify parser returns descriptive error with line number
    - Use fast-check with minimum 100 iterations
    - File: `test/ears/parser.property.test.ts`
    - _Requirements: 1.8, 9.1, 9.2_

- [x] 3. Implement Pretty Printer
  - [x] 3.1 Implement pretty printing functions
    - Write `prettyPrint(requirement: Requirement): string` in `src/ears/pretty-printer.ts`
    - Write `prettyPrintAll(requirements: Requirement[]): string`
    - Write `formatClauses(clauses: RequirementClauses, pattern: EARSPattern): string` to ensure correct clause order
    - Handle timing constraint formatting with original time unit
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8_
  
  - [x] 3.2 Write unit tests for pretty printer
    - Test formatting ubiquitous pattern requirements
    - Test formatting event-driven, state-driven, unwanted-event, optional-feature, and complex patterns
    - Test clause order preservation (WHERE → WHILE → WHEN/IF → THE → SHALL)
    - Test timing constraint formatting with original time unit
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8_
  
  - [x] 3.3 Write property test for round-trip preservation
    - **Property 1: Round-trip preservation**
    - **Validates: Requirements 3.1**
    - Generate random valid EARS requirement objects
    - Verify parse(print(req)) produces equivalent requirement object
    - Use fast-check with minimum 100 iterations
    - File: `test/ears/pretty-printer.property.test.ts`
    - _Requirements: 3.1_

- [x] 4. Checkpoint - Parser and pretty printer complete
  - Run all tests: `npm test`
  - Verify all tests pass
  - Make a local commit: `git add -A && git commit -m "Phase 1: EARS parser and pretty printer"`
  - Report tests passing and credits used

- [x] 5. Implement Binding File Loader
  - [x] 5.1 Implement binding file functions
    - Write `loadBindings(json: string): BindingFile | BindingError` in `src/checks/bindings.ts`
    - Write `resolveBinding(phrase: string, bindings: BindingFile): SpanBinding | null`
    - Validate binding file JSON schema
    - Handle invalid binding file format with descriptive errors
    - _Requirements: 4.1, 4.2, 4.3, 4.6_
  
  - [x] 5.2 Write unit tests for binding loader
    - Test loading valid binding files
    - Test binding resolution for phrases
    - Test error handling for invalid JSON
    - Test error handling for schema violations
    - _Requirements: 4.1, 4.2, 4.3, 4.6_
  
  - [x] 5.3 Write property test for binding resolution determinism
    - **Property 5: Binding resolution determinism**
    - **Validates: Requirements 4.1, 4.2, 4.4, 5.7**
    - Generate random requirements and binding files
    - Verify resolving phrases produces consistent binding result or unbound classification
    - Use fast-check with minimum 100 iterations
    - File: `test/checks/bindings.property.test.ts`
    - _Requirements: 4.1, 4.2, 4.4, 5.7_

- [x] 6. Implement Check Compiler
  - [x] 6.1 Implement classification and compilation functions
    - Write `compileRequirements(input: CompileInput): CompileResult` in `src/checks/compiler.ts`
    - Write `classifyRequirement(req: Requirement, bindings: BindingFile)` to determine observability
    - Write `compileLatencyCheck(req: Requirement, bindings: BindingFile): LatencyCheck | CompileError`
    - Write `compileErrorRateCheck(req: Requirement, bindings: BindingFile): ErrorRateCheck | CompileError`
    - Write `compileSequenceCheck(req: Requirement, bindings: BindingFile): SequenceCheck | CompileError`
    - Write `resolveRequirementBindings(req: Requirement, bindings: BindingFile)` to resolve phrases
    - Implement check shape detection logic (latency, error-rate, sequence)
    - Generate unobservable classifications with reasons
    - Generate unbound classifications with missing bindings
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 4.4, 4.5, 9.3, 9.4_
  
  - [x] 6.2 Write unit tests for compiler
    - Test latency check compilation from requirements with "within N seconds"
    - Test error-rate check compilation from requirements with "fewer than N% ... over N minutes"
    - Test sequence check compilation from "WHEN X, THE system SHALL Y within N seconds"
    - Test unobservable classification with reasons
    - Test unbound classification with missing bindings
    - Test phrase extraction and binding resolution
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 6.1, 6.2, 6.3, 6.4, 6.5, 6.6_
  
  - [x] 6.3 Write property test for check shape classification
    - **Property 6: Check shape classification**
    - **Validates: Requirements 5.1, 5.2, 5.3, 5.4, 5.5**
    - Generate random parsed requirements with explicit bindings
    - Verify compiler classifies each as exactly one of: latency, error-rate, sequence, or unobservable
    - Use fast-check with minimum 100 iterations
    - File: `test/checks/compiler.property.test.ts`
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5_
  
  - [x] 6.4 Write property test for unobservable requirements include reasons
    - **Property 7: Unobservable requirements include reasons**
    - **Validates: Requirements 5.6, 9.3**
    - Generate requirements classified as unobservable
    - Verify compiler provides non-empty reason string
    - Use fast-check with minimum 100 iterations
    - File: `test/checks/compiler.property.test.ts`
    - _Requirements: 5.6, 9.3_
  
  - [x] 6.5 Write property test for compiled check completeness
    - **Property 8: Compiled check completeness**
    - **Validates: Requirements 6.1, 6.2, 6.3**
    - Generate observable requirements
    - Verify compiler produces check with all required fields for that check shape
    - Use fast-check with minimum 100 iterations
    - File: `test/checks/compiler.property.test.ts`
    - _Requirements: 6.1, 6.2, 6.3_
  
  - [x] 6.6 Write property test for metadata traceability
    - **Property 10: Metadata traceability**
    - **Validates: Requirements 11.1, 11.2, 11.3, 11.4, 11.5**
    - Generate compiled checks
    - Verify metadata includes requirement text, file path, line number, and unique identifier
    - Use fast-check with minimum 100 iterations
    - File: `test/checks/compiler.property.test.ts`
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.5_

- [x] 7. Implement Check Serialization
  - [x] 7.1 Implement serialization functions
    - Write `serializeCheck(check: CompiledCheck): string` in `src/checks/serializer.ts`
    - Write `deserializeCheck(json: string): CompiledCheck | Error`
    - Ensure JSON schema includes version field
    - _Requirements: 6.7_
  
  - [x] 7.2 Write unit tests for serialization
    - Test serializing latency, error-rate, and sequence checks
    - Test deserializing checks from JSON
    - Test version field presence
    - _Requirements: 6.7_
  
  - [x] 7.3 Write property test for check serialization round-trip
    - **Property 9: Check serialization round-trip**
    - **Validates: Requirements 6.7**
    - Generate random compiled checks
    - Verify deserialize(serialize(check)) produces equivalent check object
    - Use fast-check with minimum 100 iterations
    - File: `test/checks/serializer.property.test.ts`
    - _Requirements: 6.7_
  
  - [x] 7.4 Fill BindingError.lineNumber
    - When `loadBindings` gets invalid JSON, set `BindingError.lineNumber` to the line of the syntax error (derived from the JSON.parse position)
    - Add unit tests in `test/checks/bindings.test.ts` asserting the line number for errors on line 1 and on a later line
    - _Requirements: 4.3_
  
  - [x] 7.5 Keep original requirement text verbatim
    - Store the original source line verbatim as `CheckMetadata.requirementText` instead of rebuilding it from parsed clauses
    - Add a unit test with odd spacing and lowercase words that must survive unchanged
    - _Requirements: 11.1_
  
  - [x] 7.6 Write property test for unique check ids
    - **Property 10: Metadata traceability** (uniqueness part)
    - **Validates: Requirements 11.5**
    - Generate compiled specs with many requirements; verify every check id is unique across the compile result
    - Use fast-check with minimum 100 iterations
    - File: `test/checks/compiler.property.test.ts`
    - _Requirements: 11.5_
  
  - [x] 7.7 Tighten binding file schema validation
    - `bindings` must be a plain object, not an array
    - `attributes` must be an object whose values are strings
    - `errorCondition` and `correlationAttribute` must be strings when present
    - Add a unit test for each rejection in `test/checks/bindings.test.ts`
    - _Requirements: 4.3, 4.6_
  
  - [x] 7.8 Update design for ambiguous binding results
    - Add the `ambiguous` result of `classifyRequirement` and the `ambiguousBindings` field of `resolveRequirementBindings` to design.md
    - Remove the stale hour-window conversion comment in `src/checks/compiler.ts`
    - _Requirements: 4.4, 4.5_
  
  - [x] 7.9 Replace errorCondition string with an error condition rule
    - Types: add `ErrorConditionRule` and change `SpanBinding.errorCondition` to `ErrorConditionRule | undefined` and `ErrorRateCheck.errorCondition` to optional `ErrorConditionRule` in `src/checks/types.ts`; add `status?: 'UNSET' | 'OK' | 'ERROR'` to `TraceSpan` in `src/evaluator/types.ts`
    - Loader: in `src/checks/bindings.ts`, replace the string check for `errorCondition` with rule validation (not an object, missing/empty/non-string `attribute`, zero or several operators, unknown key, non-number `gte`/`lte`, non-primitive `equals`/`notEquals`), each with a message naming the phrase
    - Compiler: in `src/checks/compiler.ts`, drop the "must specify an errorCondition" compile error; copy the binding's rule to the check when present, otherwise leave it absent
    - Serializer: in `src/checks/serializer.ts`, bump `SERIALIZED_CHECK_VERSION` to `"2.0"`, accept only `"2.0"`, and read/write the optional rule on `spanBinding` and `ErrorRateCheck` with the same validation as the loader
    - Evaluator: rewrite `isErrorSpan` in `src/evaluator/reference.ts` to use span status when there is no rule and the rule semantics in design.md otherwise; remove the old flag semantics (absent/false/0/""/"false")
    - Update existing tests and arbitraries that use a string `errorCondition` (`test/checks/*.test.ts`, `test/evaluator/arbitraries.ts`, `test/evaluator/*.test.ts`) to use rules or span status
    - New unit tests: each operator (equals, notEquals, gte, lte) including strict typing (`500` vs `"500"`); default status behaviour (ERROR, OK, UNSET, absent); missing attribute under a rule; each invalid rule case in `test/checks/bindings.test.ts`; error-rate compile with and without a rule; serializer rejection of version `"1.0"`; and a span with `http.status_code` 200 that is not an error under `{ "attribute": "http.status_code", "gte": 500 }`
    - _Requirements: 4.7, 4.8, 4.9, 4.10, 4.11, 6.2, 6.6, 6.8, 6.9, 14.1, 14.2, 14.3, 14.4, 14.5, 14.6, 14.7, 14.8, 14.9, 14.10, 14.11_

- [x] 8. Checkpoint - Compiler and serialization complete
  - Run all tests: `npm test`
  - Verify all tests pass
  - Make a local commit: `git add -A && git commit -m "Phase 2: Check compiler and serialization"`
  - Report tests passing and credits used

- [x] 9. Implement Reference Evaluator Core
  - [x] 9.1 Implement evaluation functions
    - Write `evaluate(input: EvaluateInput): EvaluationResult` in `src/evaluator/reference.ts`
    - Write `evaluateLatency(check: LatencyCheck, traces: TraceSpan[]): EvaluationResult`
    - Write `evaluateErrorRate(check: ErrorRateCheck, traces: TraceSpan[]): EvaluationResult`
    - Write `evaluateSequence(check: SequenceCheck, traces: TraceSpan[]): EvaluationResult`
    - Write helper functions: `matchesBinding`, `calculateDuration`, `filterByTimeWindow`, `toMilliseconds`, `formatDuration`
    - Ensure no I/O operations (pure functions)
    - Ensure deterministic evaluation
    - _Requirements: 7.1, 7.2, 7.3, 12.3, 12.6_
  
  - [x] 9.2 Write unit tests for reference evaluator
    - Test latency evaluation with spans under and over threshold
    - Test error-rate evaluation with spans under and over threshold percentage
    - Test sequence evaluation with valid and invalid sequences
    - Test helper functions (matchesBinding, calculateDuration, filterByTimeWindow)
    - Test time unit conversion (toMilliseconds)
    - _Requirements: 7.1, 7.2, 7.3_
  
  - [x] 9.3 Write property test for reference evaluator determinism
    - **Property 11: Reference evaluator determinism**
    - **Validates: Requirements 7.3, 12.4, 12.5, 12.6, 13.1**
    - Generate random compiled checks and trace collections
    - Evaluate twice and verify identical results
    - Use fast-check with minimum 100 iterations
    - File: `test/evaluator/reference.property.test.ts`
    - _Requirements: 7.3, 12.4, 12.5, 12.6, 13.1_
  
  - [x] 9.4 Make evaluator branch coverage deterministic
    - Remove the per-type pass/violation coverage assertion from `test/evaluator/reference.property.test.ts`; keep only universal properties there
    - Add fixed unit examples in `test/evaluator/reference.test.ts` giving one pass and one violation for each of latency, error-rate and sequence
    - Run `npx vitest --run test/evaluator/reference.property.test.ts` 20 times and report the pass/fail counts
    - _Requirements: 7.3, 7.4, 7.5, 7.6, 7.7, 13.1_

- [x] 10. Implement Latency Check Evaluation with Property Tests
  - [x] 10.1 Implement latency violation detection
    - Enhance `evaluateLatency` to detect spans exceeding threshold
    - Return violation with span as evidence
    - Convert threshold to milliseconds for comparison
    - _Requirements: 7.4, 8.1_
  
  - [x] 10.2 Write property test for latency violation detection
    - **Property 12: Latency violation detection**
    - **Validates: Requirements 7.4, 8.1**
    - Generate latency checks with threshold T
    - Generate synthetic traces with at least one span duration > T
    - Verify evaluator returns violation with that span as evidence
    - Use fast-check with minimum 100 iterations
    - File: `test/evaluator/latency.property.test.ts`
    - _Requirements: 7.4, 8.1_
  
  - [x] 10.3 Write property test for latency compliance verification
    - **Property 13: Latency compliance verification**
    - **Validates: Requirements 7.7, 8.2**
    - Generate latency checks with threshold T
    - Generate synthetic traces where all span durations ≤ T
    - Verify evaluator returns success result
    - Use fast-check with minimum 100 iterations
    - File: `test/evaluator/latency.property.test.ts`
    - _Requirements: 7.7, 8.2_

- [x] 11. Implement Error-Rate Check Evaluation with Property Tests
  - [x] 11.1 Implement error-rate violation detection
    - Enhance `evaluateErrorRate` to use sliding window approach
    - For each possible window end time, calculate error percentage
    - Skip windows with fewer than minRequestCount spans
    - Return violation if any window exceeds threshold with error spans as evidence
    - _Requirements: 7.5, 8.3_
  
  - [x] 11.2 Write property test for error-rate violation detection
    - **Property 14: Error-rate violation detection**
    - **Validates: Requirements 7.5, 8.3**
    - Generate error-rate checks with threshold P and window W
    - Generate synthetic traces where error percentage > P within window W
    - Verify evaluator returns violation with error spans as evidence
    - Use fast-check with minimum 100 iterations
    - File: `test/evaluator/error-rate.property.test.ts`
    - _Requirements: 7.5, 8.3_
  
  - [x] 11.3 Write property test for error-rate compliance verification
    - **Property 15: Error-rate compliance verification**
    - **Validates: Requirements 7.7, 8.4**
    - Generate error-rate checks with threshold P and window W
    - Generate synthetic traces where error percentage ≤ P within window W
    - Verify evaluator returns success result
    - Use fast-check with minimum 100 iterations
    - File: `test/evaluator/error-rate.property.test.ts`
    - _Requirements: 7.7, 8.4_

- [x] 12. Implement Sequence Check Evaluation with Property Tests
  - [x] 12.1 Implement sequence violation detection
    - Enhance `evaluateSequence` to detect missing or late response events
    - Support same-trace sequences (matching traceId) by default
    - Support cross-trace sequences when correlationAttribute is specified
    - Return violation if response event Y is missing or occurs after time window
    - _Requirements: 7.6, 8.5, 8.7_
  
  - [x] 12.2 Write property test for sequence violation detection (timing)
    - **Property 16: Sequence violation detection (timing)**
    - **Validates: Requirements 7.6, 8.5**
    - Generate sequence checks with events X→Y and time window T
    - Generate synthetic traces where Y occurs > T time after X
    - Verify evaluator returns violation
    - Use fast-check with minimum 100 iterations
    - File: `test/evaluator/sequence.property.test.ts`
    - _Requirements: 7.6, 8.5_
  
  - [x] 12.3 Write property test for sequence violation detection (missing event)
    - **Property 17: Sequence violation detection (missing event)**
    - **Validates: Requirements 7.6, 8.7**
    - Generate sequence checks with events X→Y
    - Generate synthetic traces where X occurs but Y is missing
    - Verify evaluator returns violation
    - Use fast-check with minimum 100 iterations
    - File: `test/evaluator/sequence.property.test.ts`
    - _Requirements: 7.6, 8.7_
  
  - [x] 12.4 Write property test for sequence compliance verification
    - **Property 18: Sequence compliance verification**
    - **Validates: Requirements 7.7, 8.6**
    - Generate sequence checks with events X→Y and time window T
    - Generate synthetic traces where Y occurs within T time after X
    - Verify evaluator returns success result
    - Use fast-check with minimum 100 iterations
    - File: `test/evaluator/sequence.property.test.ts`
    - _Requirements: 7.7, 8.6_
  
  - [x] 12.5 Write property test for violation evidence completeness
    - **Property 19: Violation evidence completeness**
    - **Validates: Requirements 7.8**
    - Generate checks that will produce violations
    - Generate synthetic traces that violate those checks
    - Verify evaluation result includes violating trace spans as evidence
    - Use fast-check with minimum 100 iterations
    - File: `test/evaluator/reference.property.test.ts`
    - _Requirements: 7.8_

- [x] 13. Checkpoint - Evaluator complete
  - Run all tests: `npm test`
  - Verify all tests pass
  - Make a local commit: `git add -A && git commit -m "Phase 3: Reference evaluator"`
  - Report tests passing and credits used

**Post-evaluator fixes (13.1–13.6)**

- [x] 13.1 Parse fractional percentages
  - In `src/checks/compiler.ts` `compileErrorRateCheck`, replace `/(\d+)\s*%/` and `parseInt` (lines 164 and 172) with `/(\d+(?:\.\d+)?)\s*%/` and `Number.parseFloat`
  - In `classifyRequirement`, change the `hasPercentage` regex (line 291) to the same number pattern `\d+(?:\.\d+)?\s*%`
  - Add unit tests in `test/checks/compiler.test.ts`: "0.5%" gives `thresholdPercentage` 0.5 and is asserted not to be 5; "fewer than 1.25% of requests" gives 1.25; "2%" still gives 2
  - _Requirements: 5.3, 6.6, 6.10_

- [x] 13.2 Type-check test/ in npm test
  - Add `tsconfig.test.json`: `extends: "./tsconfig.json"`, `include: ["src/**/*", "test/**/*"]`, `exclude: ["node_modules", "dist"]`, `rootDir: "."`, `noEmit: true`, `types: ["node"]`
  - In `package.json`, add `"typecheck:test": "tsc -p tsconfig.test.json"` and change `test` to `npm run typecheck && npm run typecheck:test && vitest --run`
  - Run `npx tsc -p tsconfig.test.json` and fix every error it reports; known ones:
    - `console` in `test/checks/compiler.test.ts:146` (resolved by Node types, or remove the debug log)
    - `structuredClone` in `test/evaluator/reference.property.test.ts` and `test/evaluator/reference.test.ts:495` (resolved by Node types)
    - two comparisons that can never be true in `test/ears/parser.property.test.ts:30,32` (`unit === 'millisecond'`, `unit === 'second'`); remove them
  - Confirm `npm test` passes end to end
  - _Requirements: 12.10, 12.11_

- [x] 13.3 Write property tests for Properties 22 and 23
  - **Property 22: Error span classification**
  - **Validates: Requirements 14.1, 14.2, 14.3, 14.4, 14.5, 14.6, 14.7, 14.8, 14.9, 14.10**
  - File: `test/evaluator/error-condition.property.test.ts`; generate spans (any status, attributes of string/number/boolean, named attribute present or absent) and optional rules over every operator; assert each bullet of Property 22 against `isErrorSpan`
  - **Property 23: Invalid error condition rules are rejected**
  - **Validates: Requirements 4.7, 4.8, 4.9, 4.10, 4.11**
  - File: `test/checks/bindings.property.test.ts` (append to the existing Property 5 tests); generate a phrase and a malformed `errorCondition` from each case in design.md's validation table; assert `loadBindings` returns a `BindingError` whose message contains the phrase
  - Use fast-check with at least 100 runs per property; tag each test `// Feature: ears-compiler, Property N: ...`
  - _Requirements: 4.7, 4.8, 4.9, 4.10, 4.11, 14.1, 14.2, 14.3, 14.4, 14.5, 14.6, 14.7, 14.8, 14.9, 14.10_

- [x] 13.4 Reject conflicting correlation attributes
  - In `src/checks/compiler.ts` `compileSequenceCheck`, after both bindings resolve, return a compile error when both declare `correlationAttribute` and the values differ; message: `conflicting correlation attributes for requirement <requirementId>: trigger binding uses "<a>", response binding uses "<b>"`
  - Leave equal values, a single declared value, and no declared value compiling as before
  - Add unit tests in `test/checks/compiler.test.ts` for all five rows of design.md's correlation table, including the error message contents
  - Add Property 24 to `test/checks/compiler.property.test.ts`: generate optional trigger/response attribute pairs, assert error exactly when both are present and differ, otherwise a check with at most one distinct name; at least 100 runs
  - **Property 24: Conflicting correlation attributes are rejected**
  - **Validates: Requirements 6.11, 6.12**
  - _Requirements: 6.5, 6.11, 6.12_

- [x] 13.5 Skip FOR ALL property lines in the parser
  - Types: in `src/ears/types.ts` add `SkippedLine { lineNumber: number; text: string; reason: 'property' }` and a required `skipped: SkippedLine[]` field on `ParseResult`
  - Parser: in `src/ears/parser.ts` `parseRequirements`, after stripping the list number, push a `SkippedLine` (trimmed line as `text`) when the statement matches `/^FOR ALL\s/` and contains `/\bSHALL\b/`, and skip the line; otherwise parse as before. Leave `parseRequirementStatement` unchanged; skipped lines take no requirement id; a FOR ALL line without SHALL stays a parse error (see design.md "Property Lines")
  - Unit tests in `test/ears/parser.test.ts`:
    - a single FOR ALL line gives one skipped entry with reason `'property'`, no requirements and no errors
    - a FOR ALL line between normal requirements leaves those requirements parsed as before, and a FOR ALL line containing ", THE X SHALL" is skipped, not parsed
    - line numbers: with blank lines and headings before it, the skipped entry's `lineNumber` is the 1-based source line, and `text` is the trimmed line
    - a FOR ALL line without SHALL is still a parse error; a document with no property lines gives `skipped: []`
  - Own-spec check in `test/ears/parser.test.ts`: read `.kiro/specs/ears-compiler/requirements.md` from disk in the test, parse it, and assert zero parse errors and 12 skipped lines (3.1, 3.2, 3.3, 6.9, 8.1–8.7, 13.1); task 15.2 dogfoods all specs more broadly
  - _Requirements: 1.11, 1.12, 1.13, 1.14, 3.2_

- [x] 13.6 Pair each sequence response with at most one trigger
  - In `src/evaluator/reference.ts` `evaluateSequence`, replace the "any related response in the window" test with the earliest-first pairing in design.md "Sequence Check Evaluation": stable-sort triggers by `endTime`; each takes the earliest-starting unused valid answer (ties by input order); unanswered triggers become the evidence in input order; keep the timestamp and reason format
  - In `test/evaluator/reference.test.ts`, replace `it('lets one response answer several triggers')` with a test that the same input (two triggers, one response) is a violation whose evidence is the trigger ending at 200
  - Add the two-orders-one-email unit test in the cross-trace block of `test/evaluator/reference.test.ts`, using design.md's worked example: one violation, evidence `[B]` (the later order), timestamp 5300
  - Add a unit test that two responses for two triggers pass, and one where earliest-first matters: trigger A's only valid answer is also inside B's window, and B has a second, later answer, so both are answered
  - Check `test/evaluator/sequence.property.test.ts` Property 18 and the sequence arbitraries in `test/evaluator/arbitraries.ts` under one-to-one pairing; Property 18 already gives every trigger its own answer, and all related triggers share one group with equal-length windows, so it should hold; update its comment and `Validates` tag to 7.9, 7.10, and fix the generator if it fails
  - Add Property 25 to `test/evaluator/sequence.property.test.ts` for both modes: generate several related triggers, responses from `timelyStartArb`/`earlyStartArb`/`lateStartArb` anchored on random triggers, and unrelated noise; compute a maximum bipartite matching in the test by brute force (augmenting paths over at most ~8 triggers); assert evidence length = triggers − matching size, pass exactly when that is 0, and every evidence span is a trigger; at least 100 runs, tagged `// Feature: ears-compiler, Property 25: One response per trigger`
  - **Property 25: One response per trigger**
  - **Validates: Requirements 7.6, 7.9, 7.10**
  - _Requirements: 7.6, 7.9, 7.10, 7.11, 8.6_

- [x] 14. Implement Batch Processing
  - [x] 14.1 Implement batch operations
    - Enhance `parseRequirements` to continue on errors and collect all parse errors
    - Enhance `compileRequirements` to continue on errors and collect all compilation errors
    - Return collections of results and errors
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5_
  
  - [x] 14.2 Write unit tests for batch processing
    - Test batch parsing with mix of valid and invalid requirements
    - Test batch compilation with mix of observable, unobservable, and unbound requirements
    - Verify all results and errors are returned
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5_
  
  - [x] 14.3 Write property test for batch processing completeness
    - **Property 20: Batch processing completeness**
    - **Validates: Requirements 1.13, 10.2, 10.5**
    - Generate collections of valid and invalid requirements
    - Verify batch parsing returns all parsed requirements plus all parse errors
    - Use fast-check with minimum 100 iterations
    - File: `test/ears/parser.property.test.ts`
    - _Requirements: 10.2, 10.5_
  
  - [x] 14.4 Write property test for batch compilation completeness
    - **Property 21: Batch compilation completeness**
    - **Validates: Requirements 10.4, 10.5**
    - Generate collections of parsed requirements
    - Verify batch compilation returns all compiled checks, unobservable, unbound, and errors
    - Use fast-check with minimum 100 iterations
    - File: `test/checks/compiler.property.test.ts`
    - _Requirements: 10.4, 10.5_

- [x] 15. Create Test Fixtures
  - [x] 15.1 Create fixture files
    - Create `test/fixtures/requirements.md` with sample EARS requirements
    - Create `test/fixtures/bindings.json` with sample bindings
    - Create `test/fixtures/traces.json` with synthetic trace data
    - Include examples of all EARS patterns
    - Include examples of all check shapes
    - _Requirements: 3.2, 3.3_
  
  - [x] 15.2 Write dogfooding tests
    - Test parser on repository's own `.kiro/specs/**/requirements.md` files
    - Verify all requirements parse successfully
    - Verify round-trip property holds for real data
    - _Requirements: 3.2, 3.3_

- [x] 16. Final Integration and Documentation
  - [x] 16.1 Create main entry point
    - Create `src/index.ts` exporting all public APIs
    - Export parser, compiler, evaluator, and type definitions
    - Document usage patterns
    - _Requirements: 12.7, 12.8, 12.9_
  
  - [x] 16.2 Verify TypeScript strict mode compliance
    - Ensure no `any` types in parser, compiler, or evaluator code
    - Verify all functions have explicit return types
    - Verify all parameters have explicit types
    - Run TypeScript compiler in strict mode and fix any errors
    - _Requirements: 12.10_
  
  - [x] 16.3 Verify purity constraints
    - Review parser code to ensure no I/O operations
    - Review compiler code to ensure no I/O operations
    - Review evaluator code to ensure no I/O operations
    - Verify deterministic behavior in all components
    - _Requirements: 12.1, 12.2, 12.3, 12.4, 12.5, 12.6_

- [x] 17. Final checkpoint - All implementation complete
  - Run all tests: `npm test`
  - Verify all tests pass
  - Make a local commit: `git add -A && git commit -m "Phase 4: Batch processing, fixtures, and final integration"`
  - Report tests passing and credits used

**Compiler gap fixes (17.1–17.9)**

- [x] 17.1 Accept plural and hyphenated error-rate window units
  - In `src/checks/compiler.ts` `compileErrorRateCheck` (about lines 177–194), replace the three-branch window regex and the `windowUnit === 'hour'` test with the single pattern in design.md "Error-rate window parsing": lead-in "over", "over any" or "per"; number; hyphen or whitespace; `second|minute|hour` with optional trailing "s"; optional "window"
  - Normalise the captured unit (lowercase, trailing "s" removed) before mapping: second → `{ value: N, unit: 's' }`, minute → `{ value: N, unit: 'm' }`, hour → `{ value: N * 60, unit: 'm' }`; keep `rawText` as the matched text
  - Any other unit (for example "5-day") no longer falls through to minutes; it returns the existing `Cannot extract time window from error-rate requirement` compile error
  - design.md already describes this change (this spec revision); do not edit it
  - Tests in `test/checks/compiler.test.ts`: a table-driven test over second/minute/hour × singular/plural × hyphen/space × "over any … window"/"per … window"/"over …", asserting value and unit, including "2-hour", "2 hours", "2-hours" (all 120 m, asserted not to be 2), "5-minute" (5 m) and "30 seconds" (30 s); one test that "over any 5-day window" with "seconds" elsewhere in the response returns the time-window compile error
  - _Requirements: 6.2, 6.6, 6.13, 6.14_

- [x] 17.2 Set requirement and criterion numbers
  - Parser: in `src/ears/parser.ts` `parseRequirements`, track the current requirement number as described in design.md "Criterion Numbers": a heading matching `/^#{1,6}\s+Requirement\s+(\d+)\b/` sets N; any other heading of level 1–3 clears it; level 4–6 headings keep it. For each numbered line that becomes a requirement, set `metadata.requirementNumber = "N.M"` (M from the list number) and `metadata.parentRequirement = "N"` when N is set; leave both unset otherwise. `parseRequirementStatement` is unchanged
  - Compiler: in `src/checks/compiler.ts` `buildCheckMetadata`, set `requirementNumber: req.metadata.parentRequirement` and `criterionNumber: req.metadata.requirementNumber` (the current code has them the other way round)
  - Update the tests that relied on the old mapping: the metadata test in `test/checks/compiler.test.ts` (around line 751, `requirementNumber: '3'`) and the Property 10 assertion in `test/checks/compiler.property.test.ts` (around line 422)
  - Extend Property 10 in `test/checks/compiler.property.test.ts`: generate optional `requirementNumber` and `parentRequirement` and assert `check.metadata.criterionNumber === req.metadata.requirementNumber` and `check.metadata.requirementNumber === req.metadata.parentRequirement`; keep at least 100 runs
  - design.md already describes this change (this spec revision); do not edit it
  - Tests in `test/ears/parser.test.ts`: criteria under "### Requirement 3: X" get "3.1", "3.2" and parent "3"; a second heading switches N; "#### Acceptance Criteria" keeps N; a criterion before any requirement heading and one after "## Glossary" get neither field; parse errors and skipped lines are unaffected; update any existing `toEqual` on parsed metadata that now gains the two fields
  - Compiler metadata test in `test/checks/compiler.test.ts`: parse a markdown snippet with "### Requirement 3" and criterion 1, compile it, and assert `requirementNumber: "3"`, `criterionNumber: "3.1"`
  - Dogfood check in `test/dogfood.test.ts`: for `.kiro/specs/ears-compiler/requirements.md`, every parsed requirement has `requirementNumber` matching `/^\d+\.\d+$/` and `parentRequirement` equal to the part before the dot
  - _Requirements: 1.10, 1.16, 1.17, 11.4, 11.6_

- [x] 17.3 Report ambiguous timing as its own unobservable reason
  - In `src/checks/compiler.ts`, add `AMBIGUOUS_TIMING_WORDS` with the list in design.md "Ambiguous timing" (quickly, promptly, fast, as soon as possible, immediately, in a timely manner, reasonable time)
  - In `classifyRequirement`, when `detectShape` returns null, mask double-quoted text in the response clause and test it against the list (case-insensitive, whole words, neighbours not letter/digit/underscore/hyphen, whitespace runs in multi-word entries match any whitespace run); on a match return reason exactly `ambiguous timing constraint`, otherwise keep `No supported check shape matches this requirement`
  - Shape detection is unchanged: a requirement with a timing constraint and an ambiguous word is still compiled
  - design.md already describes this change (this spec revision); do not edit it
  - Tests in `test/checks/compiler.test.ts`: one test per word (seven), case variation ("Quickly"), multi-word entries with extra spaces, and negatives ("breakfast", "fast-check", a quoted "quickly", "respond quickly within 2 seconds" compiling to latency)
  - In `test/fixtures.test.ts`, assert that fixture requirement 2.3 ("tell the shopper quickly") is unobservable with reason `ambiguous timing constraint` and that the state-driven requirement keeps the "No supported check shape" reason
  - _Requirements: 5.6, 9.3_

- [x] 17.4 Put the requirement text on every compile error
  - In `src/checks/types.ts`, add `requirementText: string` to the `CompileError` compile variant
  - In `src/checks/compiler.ts`, add one constructor (for example `compileError(req, message)`) that fills `requirementText` from the same helper as `CheckMetadata.requirementText` (`sourceText`, else the rebuilt text), and use it at every site in design.md's "Compile error text" table: `compileLatencyCheck`, both `compileErrorRateCheck` errors, both `compileSequenceCheck` errors, `resolveOrError` and `ambiguousBindingError`
  - The missing-errorCondition compile error no longer exists (removed in task 7.9), so it needs no test
  - design.md already describes this change (this spec revision); do not edit it
  - Tests in `test/checks/compiler.test.ts`, one per path, each asserting `requirementText` equals the requirement's verbatim `sourceText`: ambiguous binding, conflicting correlation, unresolved phrase (`resolveOrError`), missing percentage, missing time window, latency and sequence without a timing constraint; plus one code-built requirement without `sourceText` that gets the rebuilt text
  - Update any test that compares a whole compile error with `toEqual` (check `test/checks/compiler.test.ts` and `test/batch.test.ts`)
  - _Requirements: 9.5, 9.6_

- [x] 17.5 Report ambiguous and missing bindings together
  - In `src/checks/compiler.ts`, add `missingBindings: string[]` to the `ambiguous` classification result and fill it from `resolveRequirementBindings`
  - In `compileRequirements`, after the existing one-error-per-ambiguous-phrase loop, push one compile error per missing phrase with the message `missing binding: "<phrase>" matches no binding key`, built with the 17.4 constructor so it carries `requirementText`; do not add the requirement to `unbound`
  - A requirement with only missing phrases stays `unbound`; a requirement with only ambiguous phrases is unchanged
  - design.md already describes this change, including the updated Property 21 (this spec revision); do not edit it
  - Tests in `test/checks/compiler.test.ts`: the mixed case (ambiguous trigger, missing response, and the reverse) gives the ambiguity error first and the missing error second with exact messages, no `unbound` entry and no check
  - In `test/checks/compiler.property.test.ts` Property 21, add a mixed item arbitrary (one phrase matching two equal-length keys, the other matching none) to `itemArb`, and assert every compile error has a non-empty `requirementText`; the exclusive-bucket assertions stay as they are
  - In `test/batch.test.ts`, confirm the bucket-count test still passes; change nothing else there unless it fails
  - _Requirements: 4.12, 4.13, 9.6, 10.4_

- [x] 17.6 Make IF without THEN a parse error
  - In `src/ears/parser.ts`, move the double-quote masking used by `extractClauses` into a shared helper, and in `parseRequirementStatement`, after the missing-SHALL check, return a `ParseError` (line number, line as `context`) when the masked statement matches `/^IF\s/` and has no `/\bTHEN\b/`; message as in design.md "IF Without THEN" (contains "requires THEN")
  - A THEN only inside double quotes does not count; lowercase "if" is unaffected; complex statements with a later IF clause are out of scope (design.md Open Question 6)
  - Pre-check done for this task: no numbered IF line without THEN exists in `.kiro/specs/ears-compiler/requirements.md`, `.kiro/steering/*.md` or `test/fixtures/requirements.md`, so no spec line needed rewording and dogfooding should keep 0 errors; requirements 1.5 and 1.8 stay as written and 1.15 covers the case
  - design.md already describes this change (this spec revision); do not edit it
  - Tests in `test/ears/parser.test.ts`: "IF the gateway is down, THE system SHALL retry" is a parse error with the line number and "requires THEN"; the same line with `, THEN THE` parses as unwanted-event; an IF line whose only THEN is inside quotes is an error; lowercase "if …, THE system SHALL …" parses as before; in a batch, the error is collected and later lines still parse
  - In `test/ears/parser.property.test.ts`, extend Property 4 with a generated IF-without-THEN case (lowercase word phrases, optional quoted THEN) that asserts unconditionally that the result is a parse error with line number and "requires THEN"
  - _Requirements: 1.5, 1.8, 1.15, 9.1_

- [x] 17.7 Ignore timing phrases inside double quotes
  - In `src/ears/parser.ts` `extractTimingConstraint`, apply the shared masking helper from 17.6 before matching, so only unquoted timing phrases count; `rawText` is the unquoted match
  - design.md already describes this change (this spec revision); do not edit it
  - Tests in `test/ears/parser.test.ts`: `like "within 2 seconds"` gives null; unquoted "within 2 seconds" still gives 2 s; a statement with a quoted "within 2 seconds" and an unquoted "within 500 ms" gives 500 ms with that `rawText`
  - In `test/dogfood.test.ts`, assert that criteria 1.9 (line 53 today) and 1.18 (line 62 today) of `.kiro/specs/ears-compiler/requirements.md` have no `timingConstraint`; find them by `sourceText` prefix rather than line number so later edits to the file do not break the test
  - _Requirements: 1.9, 1.18, 3.2, 3.3_

- [x] 17.8 Confirm the duplicate-id rule matches the code
  - design.md now documents the rule under "Check ids for repeated requirement ids" (this spec revision): the first check keeps the id, later ones get `#2`, `#3`, …, and `metadata.requirementId` keeps the original; do not edit design.md again
  - Read `uniqueCheckId` in `src/checks/compiler.ts` and confirm the description matches; change no code
  - Tests (existing, no new ones): `test/batch.test.ts` "gives a repeated requirement a #2 check id and keeps the original requirement id in metadata"; `test/checks/compiler.property.test.ts` "assigns a unique id to every compiled check in a compile result" and "handles repeated requirement ids entry by entry and suffixes repeated check ids"; the repeated-requirement case in `test/determinism.property.test.ts`; run them with `npx vitest --run test/batch.test.ts test/checks/compiler.property.test.ts test/determinism.property.test.ts`
  - _Requirements: 11.5_

- [x] 17.9 Remove the leftover console.log
  - In `test/checks/compiler.test.ts` (line 146, in "should compile requirement with "fewer than N% ... over N minutes""), delete the `if (… result.type === 'compile') console.log(…)` block
  - No replacement assertion is needed: the following `toMatchObject` fails with a diff that already shows the compile error's `type` and `message`
  - design.md needs no change for this task
  - Tests: the edited test still passes, and `grep -rn "console\." test/` finds no other debug output
  - _Requirements: 12.11_

- [x] 17.10 Checkpoint - Compiler gaps fixed
  - Run `npm test` three times; all three runs must be green
  - Make a local commit with exactly the message "Fix compiler gaps"
  - Do NOT push
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Each task references specific requirements for traceability
- Checkpoints ensure incremental validation at major milestones
- Property tests validate universal correctness properties from the design document
- Unit tests validate specific examples and edge cases
- All parser, compiler, and evaluator functions are pure (no I/O) enabling direct property testing
- Property test files use `*.property.test.ts` naming pattern for Vitest discovery
- Each property test uses fast-check with minimum 100 iterations
- Zero runtime dependencies - only Node.js standard library is used
- TypeScript strict mode enforced with no `any` types
- Reference evaluator serves as canonical implementation for phase 2 validation
- Commits are made locally at each checkpoint - never pushed

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1"] },
    { "id": 1, "tasks": ["2.1"] },
    { "id": 2, "tasks": ["2.2", "2.3", "2.4", "2.5", "3.1"] },
    { "id": 3, "tasks": ["3.2", "3.3"] },
    { "id": 4, "tasks": ["4"] },
    { "id": 5, "tasks": ["5.1"] },
    { "id": 6, "tasks": ["5.2", "5.3", "6.1"] },
    { "id": 7, "tasks": ["6.2", "6.3", "6.4", "6.5", "6.6", "7.1"] },
    { "id": 8, "tasks": ["7.2", "7.3"] },
    { "id": 9, "tasks": ["7.4", "7.5"] },
    { "id": 10, "tasks": ["7.6", "7.7", "7.8"] },
    { "id": 11, "tasks": ["8"] },
    { "id": 12, "tasks": ["9.1"] },
    { "id": 13, "tasks": ["9.2", "9.3", "10.1"] },
    { "id": 14, "tasks": ["9.4", "10.3"] },
    { "id": 15, "tasks": ["7.9"] },
    { "id": 16, "tasks": ["11.1"] },
    { "id": 17, "tasks": ["11.2", "11.3", "12.1"] },
    { "id": 18, "tasks": ["12.2", "12.3", "12.4", "12.5"] },
    { "id": 19, "tasks": ["13.2"] },
    { "id": 20, "tasks": ["13.1", "13.3", "13.5"] },
    { "id": 21, "tasks": ["13.4", "13.6"] },
    { "id": 22, "tasks": ["14.1"] },
    { "id": 23, "tasks": ["14.2", "14.3", "14.4", "15.1"] },
    { "id": 24, "tasks": ["15.2", "16.1"] },
    { "id": 25, "tasks": ["16.2", "16.3"] },
    { "id": 26, "tasks": ["17.6", "17.8", "17.9"] },
    { "id": 27, "tasks": ["17.1", "17.7"] },
    { "id": 28, "tasks": ["17.3"] },
    { "id": 29, "tasks": ["17.4"] },
    { "id": 30, "tasks": ["17.5"] },
    { "id": 31, "tasks": ["17.2"] },
    { "id": 32, "tasks": ["17.10"] }
  ]
}
```
