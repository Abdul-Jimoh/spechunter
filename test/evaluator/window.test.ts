import { describe, expect, it } from 'vitest';
import type {
  ErrorRateCheck,
  LatencyCheck,
  SequenceCheck,
} from '../../src/checks/types.js';
import type { TraceSpan } from '../../src/evaluator/types.js';
import {
  effectiveRetentionMs,
  selectWindowSpans,
  windowRange,
} from '../../src/evaluator/window.js';

const T = 1_000_000;
const LOOKBACK = 300_000;
const SETTLE = 10_000;

const metadata = { requirementId: 'r', requirementText: 'r' };

const latency: LatencyCheck = {
  type: 'latency',
  id: 'latency-1',
  threshold: { value: 2, unit: 's', rawText: 'within 2 seconds' },
  spanBinding: { spanName: 'checkout' },
  metadata,
};

const errorRate: ErrorRateCheck = {
  type: 'error-rate',
  id: 'error-rate-1',
  thresholdPercentage: 1,
  timeWindow: { value: 1, unit: 'minutes', rawText: '1 minute' },
  minRequestCount: 10,
  spanBinding: { spanName: 'checkout' },
  metadata,
};

const sequence: SequenceCheck = {
  type: 'sequence',
  id: 'sequence-1',
  triggerEvent: { spanName: 'order.placed' },
  responseEvent: { spanName: 'email.sent' },
  timeWindow: { value: 5, unit: 's', rawText: '5 seconds' },
  metadata,
};

function span(spanId: string, spanName: string, endTime: number): TraceSpan {
  return {
    traceId: '0123456789abcdef0123456789abcdef',
    spanId,
    spanName,
    startTime: endTime,
    endTime,
    attributes: {},
    status: 'UNSET',
  };
}

describe('windowRange', () => {
  it('covers [T − Lookback, T] for a latency check', () => {
    expect(windowRange(latency, T, LOOKBACK)).toEqual({
      from: T - LOOKBACK,
      to: T,
      fromInclusive: true,
      toInclusive: true,
    });
  });

  it('covers [T − W, T] for an error-rate check', () => {
    expect(windowRange(errorRate, T, LOOKBACK)).toEqual({
      from: T - 60_000,
      to: T,
      fromInclusive: true,
      toInclusive: true,
    });
  });

  it('covers [T − Lookback − W, T] for a sequence check', () => {
    expect(windowRange(sequence, T, LOOKBACK)).toEqual({
      from: T - LOOKBACK - 5_000,
      to: T,
      fromInclusive: true,
      toInclusive: true,
    });
  });
});

describe('selectWindowSpans for a sequence check', () => {
  it('keeps a response inside (T − W, T] and drops a trigger there', () => {
    const settledTrigger = span('0000000000000001', 'order.placed', T - 5_000);
    const recentResponse = span('0000000000000002', 'email.sent', T - 1_000);
    const recentTrigger = span('0000000000000003', 'order.placed', T - 1_000);

    const selected = selectWindowSpans(sequence, T, LOOKBACK, [
      settledTrigger,
      recentResponse,
      recentTrigger,
    ]);

    expect(selected).toEqual([settledTrigger, recentResponse]);
  });
});

describe('effectiveRetentionMs', () => {
  const checks = [latency, errorRate, sequence];
  // Settle_Delay + Lookback + longest window (the 1-minute error-rate window).
  const floor = SETTLE + LOOKBACK + 60_000;

  it('raises a configured retention below the floor to the floor', () => {
    expect(effectiveRetentionMs(100_000, SETTLE, LOOKBACK, checks)).toBe(floor);
  });

  it('keeps a configured retention above the floor', () => {
    expect(effectiveRetentionMs(86_400_000, SETTLE, LOOKBACK, checks)).toBe(86_400_000);
  });

  it('counts no window for latency checks', () => {
    expect(effectiveRetentionMs(1_000, SETTLE, LOOKBACK, [latency])).toBe(SETTLE + LOOKBACK);
  });
});
