import { describe, expect, it } from 'vitest';
import type { TimingConstraint } from '../../src/ears/types.js';
import type { ErrorRateCheck, LatencyCheck, SequenceCheck } from '../../src/checks/types.js';
import type { TraceSpan } from '../../src/evaluator/types.js';
import {
  CHART_BUCKET_COUNT,
  CHART_BUCKET_MS,
  CHART_WINDOW_MS,
  bucketEnds,
  measurementSeries,
  seriesFromSpans,
} from '../../src/site/series.js';
import { openHuntStore } from '../../src/store/store.js';

const metadata = { requirementId: 'req-1', requirementText: 'test requirement' };
const NOW = 1_000_000_000;
const START = NOW - CHART_WINDOW_MS;

/** End time of bucket k. */
const end = (k: number): number => START + (k + 1) * CHART_BUCKET_MS;

let counter = 0;
function span(spanName: string, endTime: number, overrides: Partial<TraceSpan> = {}): TraceSpan {
  counter += 1;
  return {
    spanId: `span-${counter}`,
    traceId: `trace-${counter}`,
    spanName,
    startTime: endTime - 100,
    endTime,
    attributes: {},
    ...overrides,
  };
}

function t(value: number, unit: TimingConstraint['unit']): TimingConstraint {
  return { value, unit, rawText: `${value} ${unit}` };
}

const latency: LatencyCheck = {
  type: 'latency',
  id: 'lat-1',
  threshold: t(2, 's'),
  spanBinding: { spanName: 'db.query', attributes: [{ key: 'db.system', value: 'sqlite' }] },
  metadata,
};

const errorRate: ErrorRateCheck = {
  type: 'error-rate',
  id: 'err-1',
  thresholdPercentage: 10,
  timeWindow: t(30, 's'),
  minRequestCount: 3,
  spanBinding: { spanName: 'payment.charge' },
  metadata,
};

const sequence: SequenceCheck = {
  type: 'sequence',
  id: 'seq-1',
  triggerEvent: { spanName: 'order.place' },
  responseEvent: { spanName: 'email.send' },
  timeWindow: t(5, 's'),
  metadata,
};

describe('bucketEnds', () => {
  it('gives 60 buckets of 10000 ms ending at now', () => {
    const ends = bucketEnds(NOW);
    expect(CHART_BUCKET_COUNT).toBe(60);
    expect(ends).toHaveLength(60);
    expect(ends[0]).toBe(START + CHART_BUCKET_MS);
    expect(ends.at(-1)).toBe(NOW);
  });
});

describe('latency series', () => {
  it('takes the longest bound duration per bucket and leaves empty buckets null', () => {
    const sqlite = { attributes: { 'db.system': 'sqlite' } };
    const spans = [
      span('db.query', end(3), { ...sqlite, startTime: end(3) - 400 }),
      span('db.query', end(3) - 5000, { ...sqlite, startTime: end(3) - 7500 }),
      // Unbound: wrong attribute value, wrong name.
      span('db.query', end(3) - 1, { attributes: { 'db.system': 'pg' }, startTime: end(3) - 9000 }),
      span('http.get', end(3) - 2, { startTime: end(3) - 9000 }),
      // A span ending exactly at a bucket's start belongs to the bucket before.
      span('db.query', end(9), { ...sqlite, startTime: end(9) - 3000 }),
      // Before the Chart_Window.
      span('db.query', START, { ...sqlite, startTime: START - 9000 }),
    ];
    const series = seriesFromSpans(latency, spans, NOW);
    expect(series).toHaveLength(60);
    expect(series[3]).toBe(2500);
    expect(series[9]).toBe(3000);
    expect(series[10]).toBeNull();
    expect(series[0]).toBeNull();
    expect(series.filter((v) => v !== null)).toHaveLength(2);
  });
});

describe('error-rate series', () => {
  it('gives the failure percentage of the window ending at each bucket end', () => {
    const spans = [
      span('payment.charge', end(10) - 100, { status: 'ERROR' }),
      span('payment.charge', end(10) - 200),
      span('payment.charge', end(10) - 300),
      span('payment.charge', end(10) - 400),
      // Bucket 11: its 30 s window still holds the four above plus this error.
      span('payment.charge', end(11), { status: 'ERROR' }),
      span('other.op', end(11) - 1, { status: 'ERROR' }),
    ];
    const series = seriesFromSpans(errorRate, spans, NOW);
    expect(series[10]).toBe(25);
    expect(series[11]).toBe(40);
    // Buckets 12–13 still have the spans in their window but hold no bound span themselves.
    expect(series[12]).toBeNull();
    expect(series[13]).toBeNull();
  });

  it('gives no value when the window holds fewer spans than the minimum request count', () => {
    const spans = [
      span('payment.charge', end(20), { status: 'ERROR' }),
      span('payment.charge', end(20) - 10, { status: 'ERROR' }),
    ];
    expect(seriesFromSpans(errorRate, spans, NOW)[20]).toBeNull();
  });

  it('uses the error condition of the check instead of the span status', () => {
    const check: ErrorRateCheck = {
      ...errorRate,
      minRequestCount: 1,
      errorCondition: { attribute: 'http.status_code', gte: 500 },
    };
    const spans = [
      span('payment.charge', end(5), { status: 'ERROR', attributes: { 'http.status_code': 200 } }),
      span('payment.charge', end(5) - 1, { attributes: { 'http.status_code': 503 } }),
    ];
    expect(seriesFromSpans(check, spans, NOW)[5]).toBe(50);
  });
});

describe('sequence series', () => {
  it('counts triggers with no response within the window', () => {
    const answered = span('order.place', end(5) - 2000, { traceId: 'a' });
    const lateAnswer = span('order.place', end(5) - 3000, { traceId: 'b' });
    const spans = [
      answered,
      span('email.send', answered.endTime + 1500, { traceId: 'a', startTime: answered.endTime + 1000 }),
      lateAnswer,
      span('email.send', lateAnswer.endTime + 7000, { traceId: 'b', startTime: lateAnswer.endTime + 6000 }),
      span('order.place', end(7) - 100, { traceId: 'c' }),
    ];
    const series = seriesFromSpans(sequence, spans, NOW);
    expect(series[5]).toBe(1);
    expect(series[7]).toBe(1);
    expect(series[6]).toBeNull();
  });

  it('gives no value while the window of the bucket has not passed', () => {
    // Bucket 59 ends at now and bucket 58 at now − 10 s; the 5 s window has passed only for 58.
    const spans = [span('order.place', end(59) - 100), span('order.place', end(58) - 100)];
    const series = seriesFromSpans(sequence, spans, NOW);
    expect(series[59]).toBeNull();
    expect(series[58]).toBe(1);
  });
  // Its response may have been exported while the hunt server was down (telemetry-hunt 7.14).
  it('does not count an unanswered trigger that started before Hunt_Start', () => {
    const trigger = span('order.place', end(40) - 100);
    const huntStartMs = trigger.startTime + 1;
    expect(seriesFromSpans(sequence, [trigger], NOW, huntStartMs)[40]).toBeNull();
  });
  it('still counts an unanswered trigger that started at or after Hunt_Start', () => {
    const trigger = span('order.place', end(40) - 100);
    expect(seriesFromSpans(sequence, [trigger], NOW, trigger.startTime)[40]).toBe(1);
  });
  it('reads Hunt_Start through measurementSeries', () => {
    const store = openHuntStore(':memory:');
    try {
      const trigger = span('order.place', end(40) - 100);
      store.insertSpans([trigger]);
      expect(measurementSeries(sequence, store, NOW, trigger.startTime + 1)[40]).toBeNull();
      expect(measurementSeries(sequence, store, NOW)[40]).toBe(1);
    } finally {
      store.close();
    }
  });
});

describe('measurementSeries', () => {
  it('reads the spans from the store over the Chart_Window and the check window', () => {
    const store = openHuntStore(':memory:');
    try {
      store.insertSpans([
        // Before the Chart_Window but inside the 30 s error-rate window of bucket 0.
        span('payment.charge', START - 5000, { status: 'ERROR' }),
        span('payment.charge', end(0) - 10),
        span('payment.charge', end(0) - 20),
        span('payment.charge', end(0) - 30),
      ]);
      const series = measurementSeries(errorRate, store, NOW);
      expect(series).toHaveLength(60);
      expect(series[0]).toBe(25);
      expect(series.slice(1).every((v) => v === null)).toBe(true);
    } finally {
      store.close();
    }
  });

  it('gives an all-null series when the store holds no spans', () => {
    const store = openHuntStore(':memory:');
    try {
      for (const check of [latency, errorRate, sequence]) {
        expect(measurementSeries(check, store, NOW)).toEqual(new Array(60).fill(null));
      }
    } finally {
      store.close();
    }
  });
});
