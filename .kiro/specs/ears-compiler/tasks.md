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

- [-] 17. Final checkpoint - All implementation complete
  - Run all tests: `npm test`
  - Verify all tests pass
  - Make a local commit: `git add -A && git commit -m "Phase 4: Batch processing, fixtures, and final integration"`
  - Report tests passing and credits used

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
    { "id": 26, "tasks": ["17"] }
  ]
}
```
