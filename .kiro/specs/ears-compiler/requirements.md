# Requirements Document

## Introduction

The EARS Compiler is the foundation component of SpecHunter that transforms EARS (Easy Approach to Requirements Syntax) requirements into executable runtime checks over OpenTelemetry telemetry. It consists of two major subsystems: the EARS Parser, which extracts structured requirement data from markdown files, and the Check Compiler, which determines observability and produces intermediate check representations for later evaluation against live traces.

This component enables SpecHunter to bridge the gap between aerospace-grade requirements notation and production observability, making requirements written during development enforceable in running systems.

## Glossary

- **EARS**: Easy Approach to Requirements Syntax, a structured requirements notation from aerospace (Rolls-Royce)
- **EARS_Parser**: The subsystem that parses EARS requirements from markdown text into structured requirement objects
- **Check_Compiler**: The subsystem that analyzes parsed requirements and generates executable check definitions
- **Requirement**: A single EARS statement following one of six patterns (ubiquitous, event-driven, state-driven, unwanted event, optional feature, complex)
- **Check**: An executable representation of an observable requirement that can be evaluated against telemetry spans
- **Observable_Requirement**: A requirement whose satisfaction can be determined from OpenTelemetry span attributes and timing
- **Unobservable_Requirement**: A requirement that cannot be verified from available telemetry data
- **Check_Shape**: A category of runtime check (latency, error rate, sequence)
- **Binding_File**: A configuration file that maps requirement phrases to specific OpenTelemetry span names and attributes
- **Unbound_Requirement**: A requirement that references systems or events not defined in the binding file
- **Reference_Evaluator**: A pure function that evaluates checks against synthetic trace data, defining canonical check semantics
- **Intermediate_Form**: The compiled check representation consumed by the evaluator in later phases
- **Round_Trip**: The property that parse(print(requirement)) produces an equivalent requirement
- **Pretty_Printer**: A function that formats a parsed requirement back into valid EARS markdown text
- **Span_Status**: The OpenTelemetry status code of a span: UNSET, OK or ERROR. A span with no recorded status has Span_Status UNSET
- **Error_Condition_Rule**: An optional object on a span binding that names one span attribute and exactly one comparison operator (equals, notEquals, gte or lte) with an operand; when present, the Error_Condition_Rule replaces Span_Status as the test for an error span
- **Error_Span**: A span that counts as a failure when the Reference_Evaluator computes an error rate
- **Test_Command**: The repository's `npm test` script, which runs the type-checks and the Vitest suite
- **Property_Line**: A numbered acceptance-criterion line whose statement, after the list number, starts with the uppercase words "FOR ALL" and contains the keyword "SHALL"; such a line states a correctness property rather than an EARS requirement
- **Skipped_Entry**: An item in the `skipped` list of a ParseResult, holding the 1-based line number, the trimmed line text and the reason a line was neither parsed nor reported as an error (reason "property" for a Property_Line)
- **Related_Response**: For a trigger span of a sequence check, a span matching the response binding that is a different span from the trigger and is in the same trace as the trigger (no correlation attribute) or carries the same correlation attribute value as the trigger
- **Streaming evaluator**: The phase 2 component that evaluates checks over incoming spans in rolling windows
- **Requirement_Heading**: A markdown heading whose text starts with the word "Requirement" followed by a whole number N, such as "### Requirement 3: Payments"
- **Required_Phrase**: A clause phrase that decides what a check measures (the operation, the trigger event or the response event) and therefore needs a binding
- **Ambiguous_Timing_Word**: One of the words or phrases quickly, promptly, fast, as soon as possible, immediately, in a timely manner and reasonable time, matched case-insensitively as whole words
- **Percentile_Phrase**: A phrase that bounds only a share of the calls: "p" followed by a one- or two-digit number with an optional decimal part ("p99", "P99.9"), the word "percentile" or "percentiles", or a whole or decimal number followed by "%" or "percent" and the word "of" ("99% of requests"), matched case-insensitively as whole words outside double-quoted text

## Requirements

### Requirement 1: Parse EARS Requirements from Markdown

**User Story:** As a SpecHunter user, I want the system to parse EARS requirements from my Kiro spec files, so that my requirements can be evaluated against production telemetry.

#### Acceptance Criteria

1. WHEN a markdown file containing EARS requirements is provided, THE EARS_Parser SHALL extract all requirement statements
2. WHEN a requirement follows the ubiquitous pattern "THE <system> SHALL <response>", THE EARS_Parser SHALL parse it into a structured requirement object with pattern type "ubiquitous"
3. WHEN a requirement follows the event-driven pattern "WHEN <trigger>, THE <system> SHALL <response>", THE EARS_Parser SHALL parse it into a structured requirement object with pattern type "event-driven"
4. WHEN a requirement follows the state-driven pattern "WHILE <condition>, THE <system> SHALL <response>", THE EARS_Parser SHALL parse it into a structured requirement object with pattern type "state-driven"
5. WHEN a requirement follows the unwanted event pattern "IF <condition>, THEN THE <system> SHALL <response>", THE EARS_Parser SHALL parse it into a structured requirement object with pattern type "unwanted-event"
6. WHEN a requirement follows the optional feature pattern "WHERE <option>, THE <system> SHALL <response>", THE EARS_Parser SHALL parse it into a structured requirement object with pattern type "optional-feature"
7. WHEN a requirement follows the complex pattern with multiple clauses, THE EARS_Parser SHALL parse it into a structured requirement object preserving the clause order WHERE → WHILE → WHEN/IF → THE → SHALL
8. WHEN a requirement statement contains malformed EARS syntax, THE EARS_Parser SHALL return a descriptive parse error with line number and position
9. WHEN a requirement contains timing constraints like "within 2 seconds" or "within 200ms", THE EARS_Parser SHALL extract the numeric value and time unit
10. WHEN acceptance criteria are numbered under a requirement heading, THE EARS_Parser SHALL associate each criterion with its parent requirement
11. WHEN a markdown file contains a Property_Line, THE EARS_Parser SHALL add a Skipped_Entry with reason "property" for that line to the ParseResult's skipped list
12. WHEN the EARS_Parser adds a Skipped_Entry, THE EARS_Parser SHALL set the entry's line number to the 1-based line of the Property_Line in the markdown file and the entry's text to the trimmed line
13. WHEN the EARS_Parser skips a Property_Line, THE EARS_Parser SHALL leave the Property_Line out of the ParseResult's requirements list and errors list
14. WHEN a markdown file contains no Property_Line, THE EARS_Parser SHALL return an empty skipped list
15. IF a requirement statement starts with the keyword "IF" and contains no "THEN" keyword outside double-quoted text, THEN THE EARS_Parser SHALL return a parse error with the line number whose message contains "requires THEN"
16. WHEN a numbered criterion with list number M appears under a Requirement_Heading for requirement N, THE EARS_Parser SHALL set the criterion's requirementNumber to "N.M" and the criterion's parentRequirement to "N"
17. WHEN a numbered criterion appears before the first Requirement_Heading or after a heading of level 1 to 3 that is not a Requirement_Heading, THE EARS_Parser SHALL leave the criterion's requirementNumber and parentRequirement unset
18. WHEN a timing phrase such as "within 2 seconds" appears only inside double-quoted text, THE EARS_Parser SHALL leave the requirement without a timing constraint
19. WHEN a requirement statement holds the word "where" or "while" in lowercase, THE EARS_Parser SHALL read the word as clause text and not as the "WHERE" or "WHILE" keyword, matching those keywords in capitals only as it matches "WHEN", "IF" and "THE"

### Requirement 2: Pretty Print Requirements

**User Story:** As a developer, I want to format parsed requirements back into valid EARS markdown, so that I can verify parsing correctness and regenerate requirement documents.

#### Acceptance Criteria

1. WHEN a parsed requirement object is provided, THE Pretty_Printer SHALL format it into valid EARS markdown text
2. WHEN a requirement with the ubiquitous pattern is printed, THE Pretty_Printer SHALL produce the format "THE <system> SHALL <response>"
3. WHEN a requirement with the event-driven pattern is printed, THE Pretty_Printer SHALL produce the format "WHEN <trigger>, THE <system> SHALL <response>"
4. WHEN a requirement with the state-driven pattern is printed, THE Pretty_Printer SHALL produce the format "WHILE <condition>, THE <system> SHALL <response>"
5. WHEN a requirement with the unwanted event pattern is printed, THE Pretty_Printer SHALL produce the format "IF <condition>, THEN THE <system> SHALL <response>"
6. WHEN a requirement with the optional feature pattern is printed, THE Pretty_Printer SHALL produce the format "WHERE <option>, THE <system> SHALL <response>"
7. WHEN a requirement with the complex pattern is printed, THE Pretty_Printer SHALL preserve the clause order WHERE → WHILE → WHEN/IF → THE → SHALL
8. WHEN timing constraints are present in a requirement, THE Pretty_Printer SHALL format them with the original time unit

### Requirement 3: Round-Trip Property

**User Story:** As a developer, I want parsing and printing to be perfectly reversible, so that I can trust the parser's correctness.

#### Acceptance Criteria

1. FOR ALL valid EARS requirement objects, parsing then printing then parsing SHALL produce an equivalent requirement object (structural round-trip property)
2. FOR ALL EARS requirements in this repository's specs, THE EARS_Parser SHALL successfully parse them without errors (dogfooding property)
3. FOR ALL successfully parsed requirements from this repository's specs, printing then parsing SHALL produce an equivalent object (round-trip on real data)

### Requirement 4: Load and Validate Binding Files

**User Story:** As a SpecHunter user, I want to explicitly define how requirement phrases map to telemetry, so that checks operate on the correct spans and attributes without guessing.

#### Acceptance Criteria

1. WHEN a binding file is provided, THE Check_Compiler SHALL parse it into a mapping of phrase names to span names and attributes
2. WHEN a binding file contains a phrase mapping with span name and optional attribute filters, THE Check_Compiler SHALL store the complete binding
3. WHEN a binding file is syntactically invalid, THE Check_Compiler SHALL return a descriptive error with line number
4. WHEN a requirement references a phrase not defined in the binding file, THE Check_Compiler SHALL classify the requirement as unbound
5. THE Check_Compiler SHALL require an explicit binding for every phrase that decides what a check measures (the operation, trigger event or response event), and SHALL NOT require a binding for a generic system name ("system", "service", "application", "app", with or without a leading "the")
6. THE binding file format SHALL be simple, deterministic, and human-readable (JSON or YAML)
7. IF a binding's errorCondition is present and is not a JSON object, THEN THE Check_Compiler SHALL return a binding error whose message names the phrase
8. IF a binding's errorCondition lacks an `attribute` field holding a non-empty string, THEN THE Check_Compiler SHALL return a binding error whose message names the phrase
9. IF a binding's errorCondition contains zero operators or more than one operator from equals, notEquals, gte and lte, THEN THE Check_Compiler SHALL return a binding error whose message names the phrase and the operators found
10. IF a binding's errorCondition contains a key other than attribute, equals, notEquals, gte and lte, THEN THE Check_Compiler SHALL return a binding error whose message names the phrase and the unknown key
11. IF a binding's errorCondition has a gte or lte operand that is not a number, or an equals or notEquals operand that is not a string, number or boolean, THEN THE Check_Compiler SHALL return a binding error whose message names the phrase and the operator
12. WHEN a requirement has at least one ambiguous Required_Phrase and at least one Required_Phrase with no matching binding key, THE Check_Compiler SHALL return one compile error per ambiguous phrase followed by one compile error per missing phrase
13. WHEN the Check_Compiler returns one or more compile errors for a requirement, THE Check_Compiler SHALL leave the requirement out of the checks list, the unobservable list and the unbound list

### Requirement 5: Classify Requirement Observability

**User Story:** As a SpecHunter user, I want to know which requirements can be checked in production, so that I have realistic expectations about coverage.

#### Acceptance Criteria

1. WHEN a parsed requirement is provided, THE Check_Compiler SHALL classify it as observable or unobservable
2. WHEN a requirement contains latency constraints like "within N seconds" or "within N milliseconds", THE Check_Compiler SHALL classify it as observable with shape "latency"
3. WHEN a requirement specifies aggregate failure thresholds like "fewer than N% of <operation> fail over <window>", THE Check_Compiler SHALL classify it as observable with shape "error-rate"
4. WHEN a requirement specifies a sequence like "WHEN <event X>, THE System SHALL <produce event Y> within <time T>", THE Check_Compiler SHALL classify it as observable with shape "sequence"
5. WHEN a requirement cannot be mapped to any supported check shape, THE Check_Compiler SHALL classify it as unobservable
6. WHEN a requirement is classified as unobservable, THE Check_Compiler SHALL provide a reason explaining why it cannot be observed
7. WHEN a requirement references systems or events not defined in the binding file, THE Check_Compiler SHALL classify it as unbound and provide the missing bindings

### Requirement 6: Compile Observable Requirements into Checks

**User Story:** As a SpecHunter developer, I want observable requirements compiled into an intermediate form, so that the evaluator can execute them against telemetry.

#### Acceptance Criteria

1. WHEN a requirement is classified as observable with shape "latency", THE Check_Compiler SHALL produce a latency check with threshold value, time unit, and bound span name
2. WHEN a requirement is classified as observable with shape "error-rate", THE Check_Compiler SHALL produce an error-rate check with threshold percentage, time window, operation name, and the bound span's Error_Condition_Rule when the binding defines one
3. WHEN a requirement is classified as observable with shape "sequence", THE Check_Compiler SHALL produce a sequence check with event X name, event Y name, and time window
4. WHEN a latency check is compiled, THE Check_Compiler SHALL extract the operation name from the requirement and resolve it using the binding file
5. WHEN a sequence check is compiled, THE Check_Compiler SHALL extract the trigger event, response event, and timing constraint, resolving both events using the binding file
6. WHEN an error-rate check is compiled, THE Check_Compiler SHALL extract the threshold percentage and time window from the requirement and take the Error_Condition_Rule, if any, from the operation's binding
7. THE Check_Compiler SHALL produce intermediate form checks as serializable JSON objects
8. WHEN an error-rate check is compiled from a binding with no errorCondition, THE Check_Compiler SHALL produce the error-rate check without an Error_Condition_Rule instead of reporting a compile error
9. FOR ALL compiled checks with or without an Error_Condition_Rule, serializing then deserializing SHALL produce an equivalent check, including the rule's attribute, operator and operand (round-trip property)
10. WHEN an error-rate requirement states its threshold as a percentage such as "2%" or "0.5%" or "1.25%", THE Check_Compiler SHALL set the error-rate check's threshold percentage to the full number written before the percent sign including any decimal part (2 or 0.5 or 1.25)
11. IF the trigger binding and the response binding of a sequence requirement both declare a correlationAttribute and the two values differ, THEN THE Check_Compiler SHALL return a compile error whose message contains "conflicting correlation attributes" and names both attribute values and the requirement id
12. WHEN the trigger binding and the response binding of a sequence requirement declare equal correlationAttribute values or at most one of the two bindings declares a correlationAttribute, THE Check_Compiler SHALL compile the sequence check with at most one distinct correlation attribute name
13. WHEN an error-rate requirement states its window as a whole number N followed by the unit second, minute or hour in singular or plural form and joined to N by a space or a hyphen (as in "2-hour", "2 hours", "2-hours", "5-minute" or "30 seconds"), THE Check_Compiler SHALL set the error-rate check's time window to N seconds, N minutes or N × 60 minutes respectively
14. IF the Check_Compiler compiles an error-rate check and the response clause contains no window phrase in the form given by criterion 6.13, THEN THE Check_Compiler SHALL return a compile error whose message contains "Cannot extract time window"

### Requirement 7: Implement Reference Evaluator

**User Story:** As a developer, I want a pure reference implementation that defines correct check evaluation, so that property tests can verify compiler output and the streaming evaluator can be validated against it.

#### Acceptance Criteria

1. THE Reference_Evaluator SHALL accept a compiled check and a collection of synthetic trace spans as input
2. THE Reference_Evaluator SHALL perform no I/O operations (no file system access, no network calls, no environment variable reads)
3. THE Reference_Evaluator SHALL be deterministic (same check and traces always produce same result)
4. WHEN evaluating a latency check against a trace, THE Reference_Evaluator SHALL return violation if any span exceeds the threshold
5. WHEN evaluating an error-rate check against a collection of traces within the time window, THE Reference_Evaluator SHALL return violation if the percentage of error spans exceeds the threshold
6. WHEN evaluating a sequence check against traces, THE Reference_Evaluator SHALL return violation if event Y does not occur within the time window after event X, or if event Y is missing
7. WHEN a check evaluation succeeds without violations, THE Reference_Evaluator SHALL return a success result
8. WHEN a check evaluation finds a violation, THE Reference_Evaluator SHALL return the violating trace spans as evidence
9. WHEN evaluating a sequence check, THE Reference_Evaluator SHALL count each response span as the answer to at most one trigger span
10. WHEN evaluating a sequence check, THE Reference_Evaluator SHALL take trigger spans in ascending endTime order, breaking endTime ties by input order, and pair each trigger span with the earliest-starting unpaired Related_Response whose startTime lies in the inclusive range [trigger endTime, trigger endTime + time window], breaking startTime ties by input order
11. WHEN two "order placed" trigger spans with the same correlation value are followed by one "confirmation email" response span with that correlation value starting within the time window of both triggers, THE Reference_Evaluator SHALL return a violation whose evidence is the later-ending "order placed" span alone
12. WHEN evaluating an error-rate check finds a violation, THE Reference_Evaluator SHALL write the first and last span end of the violating window into the reason as ISO 8601 UTC times, or as Unix milliseconds for a time outside the range of an ISO 8601 date

### Requirement 8: Validate Compiled Checks with Property-Based Tests

**User Story:** As a developer, I want property-based tests that prove check correctness, so that I can trust the compiler output.

#### Acceptance Criteria

1. FOR ALL generated latency checks, a synthetic trace violating the latency threshold SHALL be detected as a violation by the Reference_Evaluator
2. FOR ALL generated latency checks, a synthetic trace satisfying the latency threshold SHALL NOT be detected as a violation by the Reference_Evaluator
3. FOR ALL generated error-rate checks, a synthetic collection of traces where the error percentage exceeds the threshold over the time window SHALL be detected as a violation by the Reference_Evaluator
4. FOR ALL generated error-rate checks, a synthetic collection of traces where the error percentage is below the threshold over the time window SHALL NOT be detected as a violation by the Reference_Evaluator
5. FOR ALL generated sequence checks, a synthetic trace where event Y occurs after the time window SHALL be detected as a violation by the Reference_Evaluator
6. FOR ALL generated sequence checks, a synthetic trace where event Y occurs within the time window SHALL NOT be detected as a violation by the Reference_Evaluator
7. FOR ALL generated sequence checks, a synthetic trace missing event Y SHALL be detected as a violation by the Reference_Evaluator

### Requirement 9: Handle Invalid or Ambiguous Requirements

**User Story:** As a SpecHunter user, I want clear error messages when requirements cannot be processed, so that I can fix them.

#### Acceptance Criteria

1. WHEN a requirement statement is syntactically invalid, THE EARS_Parser SHALL return an error with the line number and specific syntax issue
2. WHEN a requirement is missing required EARS keywords like "SHALL", THE EARS_Parser SHALL return an error indicating the missing keyword
3. WHEN a requirement matches no supported Check_Shape and the requirement's response clause contains an Ambiguous_Timing_Word outside double-quoted text, THE Check_Compiler SHALL classify the requirement as unobservable with reason "ambiguous timing constraint"
4. WHEN a requirement references systems or events not defined in the binding file, THE Check_Compiler SHALL report the requirement as unbound and SHALL NOT compile a check for it
5. WHEN the Check_Compiler encounters an internal error during compilation, THE Check_Compiler SHALL return a descriptive error message with the requirement text
6. WHEN the Check_Compiler returns a compile error for a requirement, THE Check_Compiler SHALL set the error's requirementText to the requirement's verbatim source text, or to the text rebuilt from the requirement's clauses when the requirement has no source text
7. WHEN a requirement matches the latency Check_Shape and any of its clauses contains a Percentile_Phrase, THE Check_Compiler SHALL classify the requirement as unobservable with reason "percentile latency is not supported" and SHALL NOT compile a check for it

### Requirement 10: Support Batch Processing

**User Story:** As a SpecHunter system, I want to process all requirements from a spec file in one operation, so that I can efficiently compile checks for an entire project.

#### Acceptance Criteria

1. WHEN a complete requirements.md file is provided, THE EARS_Parser SHALL parse all requirements in a single operation
2. WHEN batch parsing completes, THE EARS_Parser SHALL return a collection of all parsed requirements and any parse errors
3. WHEN a collection of parsed requirements is provided, THE Check_Compiler SHALL compile all observable requirements into checks
4. WHEN batch compilation completes, THE Check_Compiler SHALL return all compiled checks, unobservable requirements with reasons, and any compilation errors
5. WHEN parsing or compilation errors occur in batch mode, THE system SHALL continue processing remaining requirements rather than stopping at the first error

### Requirement 11: Maintain Traceability

**User Story:** As a SpecHunter user, I want each compiled check linked to its source requirement, so that violations can reference the original requirement.

#### Acceptance Criteria

1. WHEN a check is compiled from a requirement, THE Check_Compiler SHALL include the original requirement text in the check metadata
2. WHEN a check is compiled from a requirement, THE Check_Compiler SHALL include the requirement's file path in the check metadata
3. WHEN a check is compiled from a requirement, THE Check_Compiler SHALL include the requirement's line number in the check metadata
4. WHEN a check is compiled from a numbered acceptance criterion, THE Check_Compiler SHALL include the requirement number and criterion number in the check metadata
5. THE Check_Compiler SHALL assign a unique identifier to each compiled check
6. WHEN a check is compiled from a requirement, THE Check_Compiler SHALL set the check metadata's requirementNumber to the requirement's parentRequirement and the check metadata's criterionNumber to the requirement's requirementNumber, leaving each field unset when its source is unset

### Requirement 12: Ensure Type Safety and Purity

**User Story:** As a developer, I want the parser and compiler to be pure functions, so that they can be property-tested and reasoned about easily.

#### Acceptance Criteria

1. THE EARS_Parser SHALL perform no I/O operations (no file system access, no network calls, no environment variable reads)
2. THE Check_Compiler SHALL perform no I/O operations (no file system access, no network calls, no environment variable reads)
3. THE Reference_Evaluator SHALL perform no I/O operations (no file system access, no network calls, no environment variable reads)
4. THE EARS_Parser SHALL be deterministic (same input always produces same output)
5. THE Check_Compiler SHALL be deterministic (same input always produces same output)
6. THE Reference_Evaluator SHALL be deterministic (same input always produces same output)
7. THE EARS_Parser SHALL operate on string input and return structured data or errors
8. THE Check_Compiler SHALL operate on parsed requirement objects and return check objects or errors
9. THE Reference_Evaluator SHALL operate on check objects and trace data and return evaluation results
10. THE system SHALL enforce strict TypeScript typing with no use of `any` types in parser, compiler, or evaluator code
11. WHEN the Test_Command runs, THE Test_Command SHALL type-check every TypeScript file under `src/` and `test/` in strict mode and fail if the type-check reports any error

### Requirement 13: Define Canonical Evaluation Semantics

**User Story:** As a developer, I want the reference evaluator to define the correct behavior for check evaluation, so that the streaming evaluator in phase 2 can be validated against it.

#### Acceptance Criteria

1. FOR ALL compiled checks and synthetic trace collections, THE Reference_Evaluator SHALL produce a deterministic evaluation result
2. WHEN the phase 2 streaming evaluator is implemented, THE streaming evaluator SHALL agree with the Reference_Evaluator on all synthetic trace collections (consistency property)
3. THE Reference_Evaluator SHALL serve as the source of truth for check evaluation semantics
4. THE Reference_Evaluator SHALL be simple and obviously correct, prioritizing clarity over performance
5. THE system SHALL include property-based tests that generate random traces and verify streaming evaluator consistency with the Reference_Evaluator

### Requirement 14: Detect Error Spans

**User Story:** As a SpecHunter user, I want error-rate checks to count failures by OpenTelemetry span status unless I give an explicit rule, so that error rates match what my instrumentation reports without guessing from attribute values.

#### Acceptance Criteria

1. WHERE an error-rate check has no Error_Condition_Rule, WHEN a span's Span_Status is ERROR, THE Reference_Evaluator SHALL count the span as an Error_Span
2. WHERE an error-rate check has no Error_Condition_Rule, WHEN a span's Span_Status is UNSET or OK, THE Reference_Evaluator SHALL count the span as a non-error span
3. WHERE an error-rate check has an Error_Condition_Rule, THE Reference_Evaluator SHALL decide whether a span is an Error_Span from the Error_Condition_Rule alone and SHALL ignore the span's Span_Status
4. WHERE the Error_Condition_Rule uses equals, WHEN the named attribute's value has the same type as the operand and equals the operand, THE Reference_Evaluator SHALL count the span as an Error_Span
5. WHERE the Error_Condition_Rule uses equals, WHEN the named attribute's value differs from the operand in type or in value, THE Reference_Evaluator SHALL count the span as a non-error span
6. WHERE the Error_Condition_Rule uses notEquals, WHEN the named attribute's value differs from the operand in type or in value, THE Reference_Evaluator SHALL count the span as an Error_Span
7. WHERE the Error_Condition_Rule uses gte, WHEN the named attribute's value is a number greater than or equal to the operand, THE Reference_Evaluator SHALL count the span as an Error_Span
8. WHERE the Error_Condition_Rule uses lte, WHEN the named attribute's value is a number less than or equal to the operand, THE Reference_Evaluator SHALL count the span as an Error_Span
9. WHERE the Error_Condition_Rule uses gte or lte, IF the named attribute's value is not a number, THEN THE Reference_Evaluator SHALL count the span as a non-error span
10. WHERE an error-rate check has an Error_Condition_Rule, IF a span lacks the attribute named by the Error_Condition_Rule, THEN THE Reference_Evaluator SHALL count the span as a non-error span
11. WHERE the Error_Condition_Rule is `{ "attribute": "http.status_code", "gte": 500 }`, WHEN a span has http.status_code 200, THE Reference_Evaluator SHALL count the span as a non-error span
