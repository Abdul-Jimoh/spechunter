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

/** How far before the Chart_Window the check's spans must be read, so early buckets see full windows. */
function lookBehindMs(check: CompiledCheck): number {
  return check.type === 'latency' ? 0 : toMilliseconds(check.timeWindow);
}

/**
 * One store query per check, then the series is computed in memory. `huntStartMs` is Hunt_Start: as in the
 * evaluator (telemetry-hunt 7.14), a sequence trigger that started before it is not counted.
 */
export function measurementSeries(
  check: CompiledCheck,
  store: Pick<HuntStore, 'spansByEndTime'>,
  now: number,
  huntStartMs = -Infinity,
): MeasurementSeries {
  const spans = store.spansByEndTime({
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
  return bucketEnds(now).map((end) => {
    const inBucket = bound.filter((span) => endsInBucket(span, end));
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
  // The evaluator's own pairing decides which triggers went unanswered.
  const unanswered = new Set(evaluateSequence(check, relevant).evidence?.violatingSpans ?? []);
  const triggers = relevant.filter((span) => matchesBinding(span, check.triggerEvent));
  return bucketEnds(now).map((end) => {
    if (end + windowMs > now) return null;
    const inBucket = triggers.filter((span) => endsInBucket(span, end));
    if (inBucket.length === 0) return null;
    return inBucket.filter((span) => unanswered.has(span)).length;
  });
}
