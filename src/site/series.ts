import type { CompiledCheck, ErrorRateCheck, LatencyCheck, SequenceCheck } from '../checks/types.js';
import {
  calculateDuration,
  evaluateSequence,
  filterByTimeWindow,
  isErrorSpan,
  matchesBinding,
  toMilliseconds,
} from '../evaluator/reference.js';
import type { TraceSpan } from '../evaluator/types.js';
import { boundSpanNames } from '../evaluator/window.js';
import type { HuntStore } from '../store/store.js';

export const CHART_WINDOW_MS = 600_000;
export const CHART_BUCKET_MS = 10_000;
export const CHART_BUCKET_COUNT = CHART_WINDOW_MS / CHART_BUCKET_MS;

export type MeasurementSeries = (number | null)[];

/**
 * Bucket k covers span end times in (start + k·B, start + (k + 1)·B], where start is
 * now − Chart_Window, so the last bucket ends at `now` and the buckets do not overlap.
 */
export function bucketEnds(now: number): number[] {
  const start = now - CHART_WINDOW_MS;
  return Array.from({ length: CHART_BUCKET_COUNT }, (_, k) => start + (k + 1) * CHART_BUCKET_MS);
}

function endsInBucket(span: TraceSpan, bucketEnd: number): boolean {
  return span.endTime > bucketEnd - CHART_BUCKET_MS && span.endTime <= bucketEnd;
}

/**
 * The spans of each bucket, in input order, in one pass. The arithmetic only picks a candidate bucket; membership
 * is decided by endsInBucket on it and its neighbours, so rounding at a bucket edge sorts a span exactly as testing
 * every bucket would.
 */
function spansPerBucket(spans: readonly TraceSpan[], ends: readonly number[]): TraceSpan[][] {
  const buckets: TraceSpan[][] = ends.map(() => []);
  const start = ends[0]! - CHART_BUCKET_MS;
  for (const span of spans) {
    const k = Math.ceil((span.endTime - start) / CHART_BUCKET_MS) - 1;
    for (let j = Math.max(0, k - 1); j <= Math.min(ends.length - 1, k + 1); j++) {
      if (endsInBucket(span, ends[j]!)) buckets[j]!.push(span);
    }
  }
  return buckets;
}

/** How far before the Chart_Window the check's spans must be read, so early buckets see full windows. */
function lookBehindMs(check: CompiledCheck): number {
  return check.type === 'latency' ? 0 : toMilliseconds(check.timeWindow);
}

/**
 * One store query per check, over the spans_by_name_end index, then the series is computed in memory. `huntStartMs`
 * is Hunt_Start: as in the evaluator (telemetry-hunt 7.14), a sequence trigger that started before it is not counted.
 */
export function measurementSeries(
  check: CompiledCheck,
  store: Pick<HuntStore, 'spansByNameAndEndTime'>,
  now: number,
  huntStartMs = -Infinity,
): MeasurementSeries {
  const spans = store.spansByNameAndEndTime(boundSpanNames(check), {
    from: now - CHART_WINDOW_MS - lookBehindMs(check),
    to: now,
    fromInclusive: true,
    toInclusive: true,
  });
  return seriesFromSpans(check, spans, now, huntStartMs);
}

export function seriesFromSpans(
  check: CompiledCheck,
  spans: readonly TraceSpan[],
  now: number,
  huntStartMs = -Infinity,
): MeasurementSeries {
  switch (check.type) {
    case 'latency':
      return latencySeries(check, spans, now);
    case 'error-rate':
      return errorRateSeries(check, spans, now);
    case 'sequence':
      return sequenceSeries(check, spans, now, huntStartMs);
  }
}

function latencySeries(check: LatencyCheck, spans: readonly TraceSpan[], now: number): MeasurementSeries {
  const bound = spans.filter((span) => matchesBinding(span, check.spanBinding));
  return spansPerBucket(bound, bucketEnds(now)).map((inBucket) => {
    if (inBucket.length === 0) return null;
    return Math.max(...inBucket.map(calculateDuration));
  });
}

function errorRateSeries(
  check: ErrorRateCheck,
  spans: readonly TraceSpan[],
  now: number,
): MeasurementSeries {
  const bound = spans.filter((span) => matchesBinding(span, check.spanBinding));
  return bucketEnds(now).map((end) => {
    if (!bound.some((span) => endsInBucket(span, end))) return null;
    const window = filterByTimeWindow(bound, check.timeWindow, end);
    // A window shorter than a bucket can miss every span of a non-empty bucket.
    if (window.length === 0 || window.length < check.minRequestCount) return null;
    const errors = window.filter((span) => isErrorSpan(span, check.errorCondition)).length;
    return (errors / window.length) * 100;
  });
}

function sequenceSeries(
  check: SequenceCheck,
  spans: readonly TraceSpan[],
  now: number,
  huntStartMs: number,
): MeasurementSeries {
  const windowMs = toMilliseconds(check.timeWindow);
  const relevant = spans.filter((span) =>
    matchesBinding(span, check.triggerEvent)
      ? span.startTime >= huntStartMs
      : matchesBinding(span, check.responseEvent),
  );
  const unanswered = unansweredTriggers(check, relevant);
  const triggers = relevant.filter((span) => matchesBinding(span, check.triggerEvent));
  const ends = bucketEnds(now);
  return spansPerBucket(triggers, ends).map((inBucket, k) => {
    if (ends[k]! + windowMs > now) return null;
    if (inBucket.length === 0) return null;
    return inBucket.filter((span) => unanswered.has(span)).length;
  });
}

/**
 * The evaluator's own pairing decides which triggers went unanswered. A response can answer a trigger only when both
 * carry the same correlation value (the same trace without a correlation attribute), so each group of equal values
 * pairs on its own exactly as the whole list would, and the evaluator's quadratic pairing runs per group. A span
 * without the attribute can pair with nothing and forms a group of its own.
 */
function unansweredTriggers(check: SequenceCheck, relevant: readonly TraceSpan[]): Set<TraceSpan> {
  const attribute = check.responseEvent.correlationAttribute ?? check.triggerEvent.correlationAttribute;
  const groups = new Map<unknown, TraceSpan[]>();
  const alone: TraceSpan[][] = [];
  for (const span of relevant) {
    if (attribute !== undefined && !Object.hasOwn(span.attributes, attribute)) {
      alone.push([span]);
      continue;
    }
    const key = attribute === undefined ? span.traceId : span.attributes[attribute];
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [span]);
    else group.push(span);
  }
  const unanswered = new Set<TraceSpan>();
  for (const group of [...groups.values(), ...alone]) {
    for (const span of evaluateSequence(check, group).evidence?.violatingSpans ?? []) unanswered.add(span);
  }
  return unanswered;
}
