/**
 * SpecHunter EARS compiler: parse EARS requirements from Kiro spec markdown, compile the observable ones into
 * checks using an explicit binding file, and evaluate those checks against trace spans. Every function here is
 * pure: strings and plain objects in, plain objects out, no I/O.
 *
 * @example
 * ```ts
 * import { parseRequirements, loadBindings, compileRequirements, evaluate } from 'spechunter';
 *
 * const parsed = parseRequirements({
 *   markdown: '1. WHEN a customer loads the product page, THE system SHALL respond within 2 seconds',
 *   filePath: '.kiro/specs/shop/requirements.md',
 * });
 * // parsed.errors lists lines that are not valid EARS; parsed.skipped lists FOR ALL … SHALL property lines.
 *
 * const bindings = loadBindings('{"version":"1.0","bindings":{"product page":{"spanName":"GET /product"}}}');
 * if ('type' in bindings) throw new Error(bindings.message); // BindingError
 *
 * const compiled = compileRequirements({ requirements: parsed.requirements, bindings });
 * // compiled.unobservable and compiled.unbound list requirements that produced no check, with reasons.
 *
 * for (const check of compiled.checks) {
 *   const result = evaluate({ check, traces: spans }); // spans: TraceSpan[]
 *   if (result.status === 'violation') console.log(result.evidence?.reason, result.evidence?.violatingSpans);
 * }
 * ```
 *
 * Compiled checks can be stored with `serializeCheck` and read back with `deserializeCheck`.
 *
 * `encodeSpans(spans, 'protobuf')` reads the vendored `.proto` files on its first call; importing this module
 * reads nothing. The OTLP receiver, the store, the runner and the hunt server open sockets or files and are
 * imported from their own modules.
 */

export { parseRequirements, parseRequirementStatement } from './ears/parser.js';
export { prettyPrint, prettyPrintAll } from './ears/pretty-printer.js';
export { loadBindings, resolveBinding } from './checks/bindings.js';
export { compileRequirements, classifyRequirement } from './checks/compiler.js';
export { CHECK_SHAPES } from './checks/shapes.js';
export { serializeCheck, deserializeCheck } from './checks/serializer.js';
export { evaluate, isErrorSpan } from './evaluator/reference.js';
export { mapExport } from './otlp/mapper.js';
export { toDecodedExport, encodeSpans } from './otlp/encoder.js';
export { selectWindowSpans } from './evaluator/window.js';
export { nextViolationAction } from './evaluator/violations.js';
export { renderBugfixSpec } from './bugfix/writer.js';
export { buildViolationReport, UnknownCheckError } from './bugfix/report.js';
export { evidenceJson } from './evidence/literal.js';

export type {
  EARSPattern,
  TimeUnit,
  TimingConstraint,
  RequirementClauses,
  RequirementMetadata,
  Requirement,
  ParseError,
  ParseInput,
  SkippedLine,
  ParseResult,
} from './ears/types.js';
export type {
  AttributeFilter,
  AttributeValue,
  ErrorConditionRule,
  SpanBinding,
  BindingMap,
  BindingFile,
  BindingResolution,
  BindingError,
  CheckMetadata,
  LatencyCheck,
  ErrorRateCheck,
  SequenceCheck,
  CompiledCheck,
  UnobservableRequirement,
  UnboundRequirement,
  CompileError,
  CompileResult,
  CompileInput,
} from './checks/types.js';
export type { AmbiguousBinding } from './checks/compiler.js';
export type { SerializedCheck } from './checks/serializer.js';
export type { TraceSpan, ViolationEvidence, EvaluationResult, EvaluateInput } from './evaluator/types.js';
export type { MapResult } from './otlp/mapper.js';
export type { OtlpEncoding } from './otlp/encoder.js';
export type {
  DecodedExport,
  DecodedResourceSpans,
  DecodedScopeSpans,
  DecodedSpan,
  DecodedKeyValue,
  DecodedAnyValue,
  DecodeError,
} from './otlp/decoded.js';
export type { ViolationAction, OpenViolationView } from './evaluator/violations.js';
export type { EndTimeRange, SpanKey } from './store/store.js';
export type { RenderedBugfixSpec } from './bugfix/writer.js';
export type { ViolationReport, AreaResult, AreaFile, OtherCheck } from './bugfix/report.js';
export type { EvidenceValue } from './evidence/literal.js';
export type {
  TelemetryString,
  TelemetryValue,
  CheckShape,
  CheckStatus,
  CheckItem,
  ViolationItem,
  BindingView,
  ThresholdView,
  CheckDetail,
  SpanView,
  UnknownCheckDetail,
  ViolationDetail,
} from './api/types.js';
