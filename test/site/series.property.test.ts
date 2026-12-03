import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { ErrorRateCheck, LatencyCheck, SequenceCheck } from '../../src/checks/types.js';
import {
  calculateDuration,
  evaluateSequence,
  filterByTimeWindow,
  isErrorSpan,
  matchesBinding,
  toMilliseconds,
} from '../../src/evaluator/reference.js';
import type { TraceSpan } from '../../src/evaluator/types.js';
import { CHART_BUCKET_MS, CHART_WINDOW_MS, bucketEnds, seriesFromSpans } from '../../src/site/series.js';

const metadata = { requirementId: 'r', requirementText: 'r' };
const latency: LatencyCheck = {
  type: 'latency',
  id: 'lat',
  threshold: { value: 2, unit: 's', rawText: '2 s' },
  spanBinding: { spanName: 'page' },
  metadata,
};
const errorRate: ErrorRateCheck = {
  type: 'error-rate',
  id: 'err',
  thresholdPercentage: 5,
  timeWindow: { value: 30, unit: 's', rawText: '30 s' },
  minRequestCount: 2,
  spanBinding: { spanName: 'charge' },
  metadata,
};
const correlated: SequenceCheck = {
  type: 'sequence',
  id: 'seq',
  triggerEvent: { spanName: 'order', correlationAttribute: 'order.id' },
  responseEvent: { spanName: 'email', correlationAttribute: 'order.id' },
  timeWindow: { value: 30, unit: 's', rawText: '30 s' },
  metadata,
};
const byTrace: SequenceCheck = {
  ...correlated,
  id: 'seq-trace',
  triggerEvent: { spanName: 'order' },
  responseEvent: { spanName: 'email' },
};

/**
 * The direct reference: every bucket tests every span, and the sequence pairing runs once over the whole list.
 * This is the series as first written, before it was bucketed in one pass and paired per correlation group.
 */
function referenceSeries(check: LatencyCheck | ErrorRateCheck | SequenceCheck, spans: TraceSpan[], now: number, huntStartMs: number): (number | null)[] {
  const inBucket = (s: TraceSpan, end: number): boolean => s.endTime > end - CHART_BUCKET_MS && s.endTime <= end;
  const ends = bucketEnds(now);
  switch (check.type) {
    case 'latency': {
      const bound = spans.filter((s) => matchesBinding(s, check.spanBinding));
      return ends.map((end) => {
        const b = bound.filter((s) => inBucket(s, end));
        return b.length === 0 ? null : Math.max(...b.map(calculateDuration));
      });
    }
    case 'error-rate': {
      const bound = spans.filter((s) => matchesBinding(s, check.spanBinding));
      return ends.map((end) => {
        if (!bound.some((s) => inBucket(s, end))) return null;
        const w = filterByTimeWindow(bound, check.timeWindow, end);
        if (w.length === 0 || w.length < check.minRequestCount) return null;
        return (w.filter((s) => isErrorSpan(s, check.errorCondition)).length / w.length) * 100;
      });
    }
    case 'sequence': {
      const windowMs = toMilliseconds(check.timeWindow);
      const relevant = spans.filter((s) =>
        matchesBinding(s, check.triggerEvent) ? s.startTime >= huntStartMs : matchesBinding(s, check.responseEvent),
      );
      const unanswered = new Set(evaluateSequence(check, relevant).evidence?.violatingSpans ?? []);
      const triggers = relevant.filter((s) => matchesBinding(s, check.triggerEvent));
      return ends.map((end) => {
        if (end + windowMs > now) return null;
        const b = triggers.filter((s) => inBucket(s, end));
        return b.length === 0 ? null : b.filter((s) => unanswered.has(s)).length;
      });
    }
  }
}

// `now` may be fractional, and end times sit on bucket edges, just beside them, or anywhere in the window.
const nowArb = fc.oneof(fc.constant(1_000_000_000), fc.double({ min: 1_000_000_000, max: 1_000_100_000, noNaN: true }));

function spansArb(now: number): fc.Arbitrary<TraceSpan[]> {
  const start = now - CHART_WINDOW_MS - 30_000;
  const edge = fc
    .tuple(fc.integer({ min: 0, max: 63 }), fc.constantFrom(-1, -0.5, 0, 0.5, 1))
    .map(([k, d]) => now - CHART_WINDOW_MS + k * CHART_BUCKET_MS - 30_000 + d);
  const endArb = fc.oneof(edge, fc.double({ min: start, max: now, noNaN: true }));
  const spanArb = fc.record({
    spanName: fc.constantFrom('page', 'charge', 'order', 'email', 'other'),
    endTime: endArb,
    duration: fc.double({ min: 0, max: 40_000, noNaN: true }),
    trace: fc.integer({ min: 0, max: 5 }),
    orderId: fc.option(fc.constantFrom('a', 'b', 'c', 1, true), { nil: undefined }),
    failed: fc.boolean(),
  });
  return fc.array(spanArb, { maxLength: 40 }).map((raw) =>
    raw.map((r, i): TraceSpan => ({
      traceId: `t${r.trace}`,
      spanId: `s${i}`,
      spanName: r.spanName,
      startTime: r.endTime - r.duration,
      endTime: r.endTime,
      status: r.failed ? 'ERROR' : 'OK',
      attributes: r.orderId === undefined ? {} : { 'order.id': r.orderId },
    })),
  );
}

describe('measurement series', () => {
  // Feature: interface, Property 6: Each measurement value equals a direct reference
  it('Property 6: each measurement value equals a direct reference', () => {
    // **Validates: Requirements 5.5**
    fc.assert(
      fc.property(
        nowArb.chain((now) => fc.record({ now: fc.constant(now), spans: spansArb(now), huntStartBack: fc.integer({ min: 0, max: 700_000 }) })),
        ({ now, spans, huntStartBack }) => {
          const huntStartMs = now - huntStartBack;
          for (const check of [latency, errorRate, correlated, byTrace]) {
            expect(seriesFromSpans(check, spans, now, huntStartMs)).toEqual(referenceSeries(check, spans, now, huntStartMs));
          }
        },
      ),
      { numRuns: 300 },
    );
  });
});
