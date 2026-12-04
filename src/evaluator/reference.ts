import type { TimingConstraint } from '../ears/types.js';
import type {
  CompiledCheck,
  ErrorConditionRule,
  ErrorRateCheck,
  LatencyCheck,
  SequenceCheck,
  SpanBinding,
} from '../checks/types.js';
import type { EvaluateInput, EvaluationResult, TraceSpan } from './types.js';

export function evaluate(input: EvaluateInput): EvaluationResult {
  const { check, traces } = input;
  switch (check.type) {
    case 'latency':
      return evaluateLatency(check, traces);
    case 'error-rate':
      return evaluateErrorRate(check, traces);
    case 'sequence':
      return evaluateSequence(check, traces);
    default:
      return assertNever(check);
  }
}

export function evaluateLatency(check: LatencyCheck, traces: TraceSpan[]): EvaluationResult {
  const thresholdMs = toMilliseconds(check.threshold);
  const slow = traces.filter(
    (span) => matchesBinding(span, check.spanBinding) && calculateDuration(span) > thresholdMs,
  );
  if (slow.length === 0) return pass(check);

  const worst = slow.reduce((a, b) => (calculateDuration(b) > calculateDuration(a) ? b : a));
  return {
    check,
    status: 'violation',
    evidence: {
      violatingSpans: slow,
      reason:
        `${slow.length} "${check.spanBinding.spanName}" span(s) exceeded ${formatDuration(thresholdMs)}; ` +
        `slowest took ${formatDuration(calculateDuration(worst))}`,
      timestamp: Math.min(...slow.map((span) => span.endTime)),
    },
  };
}

export function evaluateErrorRate(check: ErrorRateCheck, traces: TraceSpan[]): EvaluationResult {
  const windowMs = toMilliseconds(check.timeWindow);
  const ceiling = toDecimalFraction(check.thresholdPercentage);
  const matching = traces.filter((span) => matchesBinding(span, check.spanBinding));
  const ends = [...new Set(matching.map((span) => span.endTime))].sort((a, b) => a - b);

  // prefix[i] counts spans ending before ends[i].
  const totalPrefix = [0];
  const errorPrefix = [0];
  for (const end of ends) {
    const atEnd = matching.filter((span) => span.endTime === end);
    totalPrefix.push(totalPrefix.at(-1)! + atEnd.length);
    errorPrefix.push(
      errorPrefix.at(-1)! + atEnd.filter((span) => isErrorSpan(span, check.errorCondition)).length,
    );
  }

  // Windows anchored only at span endTimes are not enough: the set ending at ends[j] can
  // also hold earlier spans that a later-ending window drops. A window [a, a + W] holds
  // exactly the spans ending in [ends[i], ends[j]] when that range fits in W and some a
  // excludes both neighbours, which needs ends[j + 1] - ends[i - 1] > W.
  for (let j = 0; j < ends.length; j++) {
    for (let i = 0; i <= j; i++) {
      if (ends[j] - ends[i] > windowMs) continue;
      if (i > 0 && j < ends.length - 1 && ends[j + 1] - ends[i - 1] <= windowMs) continue;

      const total = totalPrefix[j + 1] - totalPrefix[i];
      if (total < check.minRequestCount) continue;
      const errorCount = errorPrefix[j + 1] - errorPrefix[i];
      if (!exceedsCeiling(errorCount, total, ceiling)) continue;
      const percentage = (errorCount / total) * 100;

      const errors = matching.filter(
        (span) =>
          span.endTime >= ends[i] &&
          span.endTime <= ends[j] &&
          isErrorSpan(span, check.errorCondition),
      );
      return {
        check,
        status: 'violation',
        evidence: {
          violatingSpans: errors,
          reason:
            `${errorCount} of ${total} "${check.spanBinding.spanName}" spans failed ` +
            `(${formatPercentage(percentage)}%) in a ${formatDuration(windowMs)} window ` +
            `covering span ends ${formatInstant(ends[i])} to ${formatInstant(ends[j])}, ` +
            `above the ${check.thresholdPercentage}% ceiling`,
          timestamp: ends[j],
        },
      };
    }
  }
  return pass(check);
}

export function evaluateSequence(check: SequenceCheck, traces: TraceSpan[]): EvaluationResult {
  const windowMs = toMilliseconds(check.timeWindow);
  const correlationAttribute =
    check.responseEvent.correlationAttribute ?? check.triggerEvent.correlationAttribute;
  const triggers = traces.filter((span) => matchesBinding(span, check.triggerEvent));
  const responses = traces.filter((span) => matchesBinding(span, check.responseEvent));

  const isValidAnswer = (trigger: TraceSpan, response: TraceSpan): boolean =>
    !isSameSpan(trigger, response) &&
    (correlationAttribute === undefined
      ? response.traceId === trigger.traceId
      : sharesCorrelation(trigger, response, correlationAttribute)) &&
    response.startTime >= trigger.endTime &&
    response.startTime - trigger.endTime <= windowMs;

  // Each response answers at most one trigger. Within a related group every window has the
  // same length, so pairing by trigger endTime with the earliest-starting free answer
  // answers as many triggers as any one-to-one assignment (see design.md).
  const order = triggers.map((_, i) => i).sort((a, b) => triggers[a].endTime - triggers[b].endTime || a - b);
  const used = new Array<boolean>(responses.length).fill(false);
  const answered = new Array<boolean>(triggers.length).fill(false);
  for (const t of order) {
    let best = -1;
    for (let r = 0; r < responses.length; r++) {
      if (used[r] || !isValidAnswer(triggers[t], responses[r])) continue;
      // Strict comparison keeps the earliest input position on startTime ties.
      if (best === -1 || responses[r].startTime < responses[best].startTime) best = r;
    }
    if (best === -1) continue;
    used[best] = true;
    answered[t] = true;
  }

  const unanswered = triggers.filter((_, i) => !answered[i]);
  if (unanswered.length === 0) return pass(check);

  return {
    check,
    status: 'violation',
    evidence: {
      violatingSpans: unanswered,
      reason:
        `${unanswered.length} "${check.triggerEvent.spanName}" span(s) had no ` +
        `"${check.responseEvent.spanName}" span within ${formatDuration(windowMs)}` +
        (correlationAttribute === undefined ? ' in the same trace' : ` sharing ${correlationAttribute}`),
      timestamp: Math.min(...unanswered.map((span) => span.endTime)) + windowMs,
    },
  };
}

export function matchesBinding(span: TraceSpan, binding: SpanBinding): boolean {
  if (span.spanName !== binding.spanName) return false;
  return (binding.attributes ?? []).every((filter) => {
    if (!Object.hasOwn(span.attributes, filter.key)) return false;
    return filter.value === undefined || span.attributes[filter.key] === filter.value;
  });
}

export function calculateDuration(span: TraceSpan): number {
  return span.endTime - span.startTime;
}

/** Spans whose endTime falls in the inclusive range [endTime - window, endTime]. */
export function filterByTimeWindow(
  spans: TraceSpan[],
  window: TimingConstraint,
  endTime: number,
): TraceSpan[] {
  const startTime = endTime - toMilliseconds(window);
  return spans.filter((span) => span.endTime >= startTime && span.endTime <= endTime);
}

export function toMilliseconds(constraint: TimingConstraint): number {
  switch (constraint.unit) {
    case 'ms':
    case 'milliseconds':
      return constraint.value;
    case 's':
    case 'seconds':
      return constraint.value * 1000;
    case 'm':
    case 'minutes':
      return constraint.value * 60_000;
    default:
      return assertNever(constraint.unit);
  }
}

export function formatDuration(ms: number): string {
  if (Math.abs(ms) < 1000) return `${ms} ms`;
  // Round to whole milliseconds so values like 1234.5678 / 1000 don't print float noise.
  return `${Number((ms / 1000).toFixed(3))} s`;
}

/**
 * A Unix-ms time as ISO 8601 UTC, such as 2026-11-28T21:04:00.000Z. Date keeps whole milliseconds, so a fractional
 * time loses its sub-millisecond part; a time outside Date's range prints as the plain number.
 */
export function formatInstant(ms: number): string {
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? String(ms) : date.toISOString();
}

/**
 * Without a rule, a span is an error when its OpenTelemetry status is ERROR. A rule
 * replaces the status test entirely; a span lacking the rule's attribute is never an
 * error, and comparisons are strict, so 500 and "500" are different values.
 */
export function isErrorSpan(span: TraceSpan, rule?: ErrorConditionRule): boolean {
  if (rule === undefined) return span.status === 'ERROR';
  // hasOwn so inherited names such as "toString" don't count as present.
  if (!Object.hasOwn(span.attributes, rule.attribute)) return false;
  const value = span.attributes[rule.attribute];
  if (rule.equals !== undefined) return value === rule.equals;
  if (rule.notEquals !== undefined) return value !== rule.notEquals;
  if (typeof value !== 'number') return false;
  if (rule.gte !== undefined) return value >= rule.gte;
  return value <= rule.lte;
}

function sharesCorrelation(trigger: TraceSpan, response: TraceSpan, attribute: string): boolean {
  if (!Object.hasOwn(trigger.attributes, attribute) || !Object.hasOwn(response.attributes, attribute)) {
    return false;
  }
  return trigger.attributes[attribute] === response.attributes[attribute];
}

// A zero-duration span matching both bindings would otherwise answer itself. OpenTelemetry
// identifies a span by traceId and spanId, so a re-delivered copy is the same span too.
function isSameSpan(a: TraceSpan, b: TraceSpan): boolean {
  return a.traceId === b.traceId && a.spanId === b.spanId;
}

interface DecimalFraction {
  numerator: bigint;
  denominator: bigint;
}

/**
 * The decimal a threshold was written as, e.g. 27.5 as 275/10. String(value) gives the
 * shortest decimal that round-trips, so this recovers what the spec or check file said
 * rather than the nearest binary double.
 */
function toDecimalFraction(value: number): DecimalFraction {
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(value));
  if (match === null) throw new Error(`Threshold is not a finite number: ${value}`);
  const [, sign, whole, fraction = '', exponent = '0'] = match;
  const shift = Number(exponent) - fraction.length;
  let numerator = BigInt(sign + whole + fraction);
  let denominator = 1n;
  if (shift >= 0) numerator *= 10n ** BigInt(shift);
  else denominator = 10n ** BigInt(-shift);
  return { numerator, denominator };
}

/** errorCount / total * 100 > P, compared in integers so boundary rates are not rounded over P. */
function exceedsCeiling(errorCount: number, total: number, ceiling: DecimalFraction): boolean {
  return BigInt(errorCount) * 100n * ceiling.denominator > ceiling.numerator * BigInt(total);
}

function formatPercentage(value: number): string {
  return String(Number(value.toFixed(2)));
}

function pass(check: CompiledCheck): EvaluationResult {
  return { check, status: 'pass' };
}

function assertNever(value: never): never {
  throw new Error(`Unhandled value: ${JSON.stringify(value)}`);
}
