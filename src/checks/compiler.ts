import type { Requirement, TimingConstraint } from '../ears/types.js';
import { maskQuoted } from '../ears/parser.js';
import type {
  CompileInput,
  CompileResult,
  CompiledCheck,
  LatencyCheck,
  ErrorRateCheck,
  SequenceCheck,
  UnobservableRequirement,
  UnboundRequirement,
  CompileError,
  BindingFile,
  SpanBinding,
  CheckMetadata,
} from './types.js';
import { DEFAULT_COMPLETION_VERBS, normalizePhrase, resolveBinding } from './bindings.js';

type CheckShape = 'latency' | 'error-rate' | 'sequence';

interface ObservableClassification {
  observable: true;
  shape: CheckShape;
}

interface UnobservableClassification {
  observable: false;
  reason: string;
}

interface UnboundClassification {
  unbound: true;
  missingBindings: string[];
}

export interface AmbiguousBinding {
  phrase: string;
  keys: string[];
}

interface AmbiguousClassification {
  ambiguous: true;
  ambiguousBindings: AmbiguousBinding[];
  missingBindings: string[];
}

type Classification =
  | ObservableClassification
  | UnobservableClassification
  | UnboundClassification
  | AmbiguousClassification;

export const AMBIGUOUS_TIMING_WORDS: readonly string[] = [
  'quickly',
  'promptly',
  'fast',
  'as soon as possible',
  'immediately',
  'in a timely manner',
  'reasonable time',
];

// Hyphen counts as a word character so "fast-check" is not the word "fast".
const AMBIGUOUS_TIMING_PATTERN = new RegExp(
  `(?<![\\p{L}\\p{N}_-])(?:${AMBIGUOUS_TIMING_WORDS.map(w => w.split(' ').join('\\s+')).join('|')})(?![\\p{L}\\p{N}_-])`,
  'iu',
);

export function hasAmbiguousTimingWord(response: string): boolean {
  return AMBIGUOUS_TIMING_PATTERN.test(maskQuoted(response).text);
}

export const PERCENTILE_LATENCY_REASON = 'percentile latency is not supported';

// "p99", "p99.9"; "95th percentile"; "99% of requests", "99.9 percent of calls".
const PERCENTILE_PATTERN =
  /(?<![\p{L}\p{N}_-])(?:p\d{1,2}(?:\.\d+)?(?![\p{L}\p{N}_-])|percentiles?(?![\p{L}\p{N}_-])|\d+(?:\.\d+)?\s*(?:%|percent\b)\s+of\b)/iu;

/**
 * A latency check bounds every call, so a requirement that bounds only a share of them ("99% of requests", "p99",
 * "95th percentile") would be judged too strictly. Every clause is searched; double-quoted text is masked.
 */
export function hasPercentilePhrase(req: Requirement): boolean {
  const { where, while: whileClause, when, if: ifClause, response } = req.clauses;
  return [where, whileClause, when, ifClause, response].some(
    (clause) => clause !== undefined && PERCENTILE_PATTERN.test(maskQuoted(clause).text),
  );
}

export const GENERIC_SYSTEM_NAMES: readonly string[] = ['system', 'service', 'application', 'app'];

export function isGenericSystemName(system: string): boolean {
  const name = normalizePhrase(system).replace(/^the /, '');
  return GENERIC_SYSTEM_NAMES.includes(name);
}

export function compileRequirements(input: CompileInput): CompileResult {
  const checks: CompiledCheck[] = [];
  const unobservable: UnobservableRequirement[] = [];
  const unbound: UnboundRequirement[] = [];
  const errors: CompileError[] = [];
  const usedCheckIds = new Set<string>();

  for (const req of input.requirements) {
    const classification = classifyRequirement(req, input.bindings);

    if ('ambiguous' in classification) {
      for (const ambiguity of classification.ambiguousBindings) {
        errors.push(ambiguousBindingError(req, ambiguity));
      }
      // Errors only, not also unbound, so each requirement stays in exactly one bucket.
      for (const phrase of classification.missingBindings) {
        errors.push(missingBindingError(req, phrase));
      }
    } else if ('unbound' in classification) {
      unbound.push({
        requirement: req,
        missingBindings: classification.missingBindings,
      });
    } else if (!classification.observable) {
      unobservable.push({
        requirement: req,
        reason: classification.reason,
      });
    } else {
      let checkResult: CompiledCheck | CompileError;
      
      switch (classification.shape) {
        case 'latency':
          checkResult = compileLatencyCheck(req, input.bindings);
          break;
        case 'error-rate':
          checkResult = compileErrorRateCheck(req, input.bindings);
          break;
        case 'sequence':
          checkResult = compileSequenceCheck(req, input.bindings);
          break;
      }

      if (checkResult.type === 'compile') {
        errors.push(checkResult);
      } else {
        checks.push({ ...checkResult, id: uniqueCheckId(checkResult.id, usedCheckIds) });
      }
    }
  }

  return { checks, unobservable, unbound, errors };
}

// Requirement ids come from the caller and can repeat (the same requirement listed
// twice, or ids built from requirement numbers that recur across files), so the
// check id is made unique within the result; metadata.requirementId keeps the original.
function uniqueCheckId(base: string, used: Set<string>): string {
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}#${n}`;
  used.add(id);
  return id;
}

export function classifyRequirement(req: Requirement, bindings: BindingFile): Classification {
  const shape = detectShape(req, bindings);
  if (shape === null) {
    return {
      observable: false,
      reason: hasAmbiguousTimingWord(req.clauses.response)
        ? 'ambiguous timing constraint'
        : 'No supported check shape matches this requirement',
    };
  }
  if (shape === 'latency' && hasPercentilePhrase(req)) {
    return { observable: false, reason: PERCENTILE_LATENCY_REASON };
  }

  const bindingResult = resolveRequirementBindings(req, bindings);
  if (!bindingResult.bound) {
    if (bindingResult.ambiguousBindings.length > 0) {
      return {
        ambiguous: true,
        ambiguousBindings: bindingResult.ambiguousBindings,
        missingBindings: bindingResult.missingBindings,
      };
    }
    return { unbound: true, missingBindings: bindingResult.missingBindings };
  }

  return { observable: true, shape };
}

export function compileLatencyCheck(req: Requirement, bindings: BindingFile): LatencyCheck | CompileError {
  if (!req.clauses.timingConstraint) {
    return compileError(req, 'Latency check requires a timing constraint');
  }

  const operationPhrase = latencyOperationPhrase(req);
  const spanBinding = resolveOrError(req, operationPhrase, 'operation', bindings);
  if ('type' in spanBinding) return spanBinding;

  return {
    type: 'latency',
    id: req.id,
    threshold: req.clauses.timingConstraint,
    spanBinding,
    metadata: buildCheckMetadata(req),
  };
}

export function compileErrorRateCheck(req: Requirement, bindings: BindingFile): ErrorRateCheck | CompileError {
  const responseText = req.clauses.response;

  // Extract threshold percentage
  const percentMatch = responseText.match(/(\d+(?:\.\d+)?)\s*%/);
  if (!percentMatch) {
    return compileError(req, 'Cannot extract threshold percentage from error-rate requirement');
  }
  const thresholdPercentage = Number.parseFloat(percentMatch[1]);

  // Extract time window
  // The unit is restricted to second/minute/hour so that "5-day" fails instead of silently becoming minutes.
  const timeWindowMatch = responseText.match(
    /\b(?:over\s+(?:any\s+)?|per\s+)(\d+)(?:\s*-\s*|\s+)(second|minute|hour)s?\b(?:\s+window)?/i,
  );
  if (!timeWindowMatch) {
    return compileError(req, 'Cannot extract time window from error-rate requirement');
  }

  const windowValue = parseInt(timeWindowMatch[1], 10);
  const windowUnit = timeWindowMatch[2].toLowerCase().replace(/s$/, '');

  // Hours are stored as minutes because TimingConstraint has no hour unit.
  const timeWindow: TimingConstraint =
    windowUnit === 'second'
      ? { value: windowValue, unit: 's', rawText: timeWindowMatch[0] }
      : windowUnit === 'minute'
        ? { value: windowValue, unit: 'm', rawText: timeWindowMatch[0] }
        : { value: windowValue * 60, unit: 'm', rawText: timeWindowMatch[0] };

  const operationPhrase = errorRateOperationPhrase(req);
  const spanBinding = resolveOrError(req, operationPhrase, 'operation', bindings);
  if ('type' in spanBinding) return spanBinding;

  const metadata = buildCheckMetadata(req);

  const check: ErrorRateCheck = {
    type: 'error-rate',
    id: req.id,
    thresholdPercentage,
    timeWindow,
    minRequestCount: 20, // Default minimum request count
    spanBinding,
    metadata,
  };
  // Left absent without a rule so the evaluator falls back to span status.
  if (spanBinding.errorCondition !== undefined) check.errorCondition = spanBinding.errorCondition;
  return check;
}

export function compileSequenceCheck(req: Requirement, bindings: BindingFile): SequenceCheck | CompileError {
  if (!req.clauses.timingConstraint) {
    return compileError(req, 'Sequence check requires a timing constraint');
  }

  const triggerBinding = resolveOrError(req, triggerPhrase(req), 'trigger', bindings);
  if ('type' in triggerBinding) return triggerBinding;

  const responseBinding = resolveOrError(req, responsePhrase(req), 'response', bindings);
  if ('type' in responseBinding) return responseBinding;

  const triggerCorrelation = triggerBinding.correlationAttribute;
  const responseCorrelation = responseBinding.correlationAttribute;
  if (
    triggerCorrelation !== undefined &&
    responseCorrelation !== undefined &&
    triggerCorrelation !== responseCorrelation
  ) {
    return compileError(
      req,
      `conflicting correlation attributes for requirement ${req.id}: trigger binding uses "${triggerCorrelation}", response binding uses "${responseCorrelation}"`,
    );
  }

  return {
    type: 'sequence',
    id: req.id,
    triggerEvent: triggerBinding,
    responseEvent: responseBinding,
    timeWindow: req.clauses.timingConstraint,
    metadata: buildCheckMetadata(req),
  };
}

export function resolveRequirementBindings(
  req: Requirement,
  bindings: BindingFile
):
  | { bound: true; bindings: SpanBinding[] }
  | { bound: false; missingBindings: string[]; ambiguousBindings: AmbiguousBinding[] } {
  const missingBindings: string[] = [];
  const ambiguousBindings: AmbiguousBinding[] = [];
  const resolvedBindings: SpanBinding[] = [];

  for (const phrase of requiredPhrases(req, bindings)) {
    const resolution = resolveBinding(phrase, bindings);
    if (resolution.status === 'bound') {
      resolvedBindings.push(resolution.binding);
    } else if (resolution.status === 'ambiguous') {
      ambiguousBindings.push({ phrase, keys: resolution.keys });
    } else {
      missingBindings.push(phrase);
    }
  }

  if (missingBindings.length > 0 || ambiguousBindings.length > 0) {
    return { bound: false, missingBindings, ambiguousBindings };
  }

  return { bound: true, bindings: resolvedBindings };
}

// Helper functions

function hasTrigger(req: Requirement): boolean {
  return Boolean(req.clauses.when || req.clauses.if);
}

function detectShape(req: Requirement, bindings: BindingFile): CheckShape | null {
  if (req.clauses.timingConstraint) {
    if (hasTrigger(req) && !isCompletionResponse(req, bindings)) {
      return 'sequence';
    }
    return 'latency';
  }

  const responseText = req.clauses.response.toLowerCase();
  const hasPercentage = /\b\d+(?:\.\d+)?\s*%/.test(responseText) || /fewer than|below|less than/.test(responseText);
  const hasTimeWindow = /over|per|within/.test(responseText) && /minute|hour|second/.test(responseText);
  const hasFailureLanguage = /fail|error|unsuccessful/.test(responseText);
  if (hasPercentage && hasTimeWindow && hasFailureLanguage) {
    return 'error-rate';
  }

  return null;
}

function requiredPhrases(req: Requirement, bindings: BindingFile): string[] {
  switch (detectShape(req, bindings)) {
    case 'latency':
      return [latencyOperationPhrase(req)];
    case 'error-rate':
      return [errorRateOperationPhrase(req)];
    case 'sequence':
      return [triggerPhrase(req), responsePhrase(req)];
    case null:
      return [];
  }
}

export function isCompletionResponse(req: Requirement, bindings: BindingFile): boolean {
  const firstWord = normalizePhrase(responsePhrase(req)).split(' ')[0] ?? '';
  const verbs = [...DEFAULT_COMPLETION_VERBS, ...(bindings.completionVerbs ?? [])];
  return verbs.some(verb => normalizePhrase(verb) === firstWord);
}

function latencyOperationPhrase(req: Requirement): string {
  if (hasTrigger(req)) return triggerPhrase(req);
  return systemOrResponsePhrase(req);
}

function errorRateOperationPhrase(req: Requirement): string {
  return systemOrResponsePhrase(req);
}

function systemOrResponsePhrase(req: Requirement): string {
  return isGenericSystemName(req.clauses.system) ? responsePhrase(req) : req.clauses.system.trim();
}

function triggerPhrase(req: Requirement): string {
  return (req.clauses.when || req.clauses.if || '').trim();
}

// Same timing pattern the parser extracts; rawText is not trusted to be a
// substring of the response.
const TIMING_PATTERN = /within\s+\d+(?:\.\d+)?\s*(?:milliseconds?|seconds?|minutes?|ms|s|m)\b/gi;

function responsePhrase(req: Requirement): string {
  return req.clauses.response.replace(TIMING_PATTERN, ' ').trim().replace(/\s+/g, ' ');
}

function resolveOrError(
  req: Requirement,
  phrase: string,
  role: 'operation' | 'trigger' | 'response',
  bindings: BindingFile
): SpanBinding | CompileError {
  const resolution = resolveBinding(phrase, bindings);
  if (resolution.status === 'bound') return resolution.binding;
  if (resolution.status === 'ambiguous') {
    return ambiguousBindingError(req, { phrase, keys: resolution.keys });
  }
  return compileError(req, `Cannot resolve ${role} phrase "${phrase}" to a span binding`);
}

function ambiguousBindingError(req: Requirement, ambiguity: AmbiguousBinding): CompileError {
  const keys = ambiguity.keys.map(k => `"${k}"`).join(', ');
  return compileError(req, `ambiguous binding: "${ambiguity.phrase}" matches keys ${keys} of equal length`);
}

function missingBindingError(req: Requirement, phrase: string): CompileError {
  return compileError(req, `missing binding: "${phrase}" matches no binding key`);
}

// Every compile error goes through here so none is built without requirementText.
function compileError(req: Requirement, message: string): CompileError {
  return { type: 'compile', requirementId: req.id, requirementText: requirementText(req), message };
}

function requirementText(req: Requirement): string {
  return req.metadata.sourceText ?? rebuildRequirementText(req);
}

function buildCheckMetadata(req: Requirement): CheckMetadata {
  return {
    requirementId: req.id,
    requirementText: requirementText(req),
    filePath: req.metadata.filePath,
    lineNumber: req.metadata.lineNumber,
    requirementNumber: req.metadata.parentRequirement,
    criterionNumber: req.metadata.requirementNumber,
  };
}

// Only for requirements built in code rather than parsed from a spec file.
function rebuildRequirementText(req: Requirement): string {
  const clauses = req.clauses;
  let text = '';

  if (clauses.where) text += `WHERE ${clauses.where}, `;
  if (clauses.while) text += `WHILE ${clauses.while}, `;
  if (clauses.when) text += `WHEN ${clauses.when}, `;
  if (clauses.if) text += `IF ${clauses.if}, THEN `;

  return text + `THE ${clauses.system} SHALL ${clauses.response}`;
}
