import type { CompiledCheck } from '../checks/types.js';
import type { EndTimeRange } from '../store/store.js';
import { matchesBinding, toMilliseconds } from './reference.js';
import type { TraceSpan } from './types.js';

function timeWindowMs(check: CompiledCheck): number {
  return check.type === 'latency' ? 0 : toMilliseconds(check.timeWindow);
}

function closed(from: number, to: number): EndTimeRange {
  return { from, to, fromInclusive: true, toInclusive: true };
}

function inRange(value: number, range: EndTimeRange): boolean {
  const aboveFrom = range.fromInclusive ? value >= range.from : value > range.from;
  const belowTo = range.toInclusive ? value <= range.to : value < range.to;
  return aboveFrom && belowTo;
}

/** The single store query that covers the check's Evaluation_Window at Evaluation_Time `t`. */
export function windowRange(check: CompiledCheck, t: number, lookbackMs: number): EndTimeRange {
  switch (check.type) {
    case 'latency':
      return closed(t - lookbackMs, t);
    case 'error-rate':
      return closed(t - toMilliseconds(check.timeWindow), t);
    case 'sequence':
      return closed(t - lookbackMs - toMilliseconds(check.timeWindow), t);
  }
}

/**
 * `huntStartMs` is Hunt_Start: a sequence trigger that started before it may have had its response
 * exported while the hunt server was down, so judging it would report a restart as a violation.
 * Responses need no such rule: one that starts before Hunt_Start cannot answer a later trigger.
 */
export function inEvaluationWindow(
  check: CompiledCheck,
  t: number,
  lookbackMs: number,
  span: TraceSpan,
  huntStartMs = -Infinity,
): boolean {
  if (check.type !== 'sequence') {
    return inRange(span.endTime, windowRange(check, t, lookbackMs));
  }
  if (span.startTime < huntStartMs && matchesBinding(span, check.triggerEvent)) return false;
  const w = toMilliseconds(check.timeWindow);
  if (inRange(span.endTime, closed(t - lookbackMs - w, t - w))) return true;
  // Triggers ending after T − W have not had their full window yet, so judging them now
  // would report a missing response that may still arrive.
  const recent: EndTimeRange = { from: t - w, to: t, fromInclusive: false, toInclusive: true };
  return (
    inRange(span.endTime, recent) &&
    matchesBinding(span, check.responseEvent) &&
    !matchesBinding(span, check.triggerEvent)
  );
}

export function selectWindowSpans(
  check: CompiledCheck,
  t: number,
  lookbackMs: number,
  spans: readonly TraceSpan[],
  huntStartMs = -Infinity,
): TraceSpan[] {
  return spans.filter((span) => inEvaluationWindow(check, t, lookbackMs, span, huntStartMs));
}

export function longestWindowMs(checks: readonly CompiledCheck[]): number {
  return checks.reduce((longest, check) => Math.max(longest, timeWindowMs(check)), 0);
}

export function effectiveRetentionMs(
  configuredMs: number,
  settleMs: number,
  lookbackMs: number,
  checks: readonly CompiledCheck[],
): number {
  return Math.max(configuredMs, settleMs + lookbackMs + longestWindowMs(checks));
}

/** The span names a check binds; every span the series or the evaluator counts has one of them. */
export function boundSpanNames(check: CompiledCheck): string[] {
  return check.type === 'sequence'
    ? [check.triggerEvent.spanName, check.responseEvent.spanName]
    : [check.spanBinding.spanName];
}

export function affectedChecks(
  checks: readonly CompiledCheck[],
  spanNames: ReadonlySet<string>,
): CompiledCheck[] {
  return checks.filter((check) =>
    check.type === 'sequence'
      ? spanNames.has(check.triggerEvent.spanName) || spanNames.has(check.responseEvent.spanName)
      : spanNames.has(check.spanBinding.spanName),
  );
}
