import { describe, it, expect } from 'vitest';
import { parseReason } from '../../src/bugfix/reason.js';
import { evaluate } from '../../src/evaluator/reference.js';
import type { CheckMetadata, ErrorRateCheck, LatencyCheck, SequenceCheck } from '../../src/checks/types.js';
import type { TraceSpan } from '../../src/evaluator/types.js';

const metadata: CheckMetadata = { requirementId: 'req-1', requirementText: 'THE SYSTEM SHALL work' };

function span(overrides: Partial<TraceSpan> & Pick<TraceSpan, 'spanId' | 'spanName' | 'startTime' | 'endTime'>): TraceSpan {
  return { traceId: 't1', attributes: {}, ...overrides };
}

function reasonOf(result: ReturnType<typeof evaluate>): string {
  expect(result.status).toBe('violation');
  return result.evidence!.reason;
}

const latencyCheck: LatencyCheck = {
  type: 'latency',
  id: 'lat',
  threshold: { value: 2, unit: 'seconds', rawText: '2 seconds' },
  spanBinding: { spanName: 'GET /products/:id' },
  metadata,
};

const errorRateCheck: ErrorRateCheck = {
  type: 'error-rate',
  id: 'err',
  thresholdPercentage: 5,
  timeWindow: { value: 30, unit: 's', rawText: '30 s' },
  minRequestCount: 3,
  spanBinding: { spanName: 'payment.charge' },
  metadata,
};

const sequenceCheck: SequenceCheck = {
  type: 'sequence',
  id: 'seq',
  triggerEvent: { spanName: 'order.placed' },
  responseEvent: { spanName: 'email.send' },
  timeWindow: { value: 500, unit: 'ms', rawText: '500 ms' },
  metadata,
};

describe('parseReason against evaluate() output', () => {
  it('reads a latency reason', () => {
    const reason = reasonOf(
      evaluate({
        check: latencyCheck,
        traces: [
          span({ spanId: 'a', spanName: 'GET /products/:id', startTime: 0, endTime: 2500 }),
          span({ spanId: 'b', spanName: 'GET /products/:id', startTime: 0, endTime: 3250 }),
          span({ spanId: 'c', spanName: 'GET /products/:id', startTime: 0, endTime: 100 }),
        ],
      }),
    );
    expect(reason).toBe('2 "GET /products/:id" span(s) exceeded 2 s; slowest took 3.25 s');
    expect(parseReason(reason, 'latency')).toEqual({ shape: 'latency', slowCount: 2, slowestMs: 3250 });
  });

  it('reads a latency reason in milliseconds', () => {
    const reason = reasonOf(
      evaluate({
        check: { ...latencyCheck, threshold: { value: 200, unit: 'ms', rawText: '200 ms' } },
        traces: [span({ spanId: 'a', spanName: 'GET /products/:id', startTime: 10, endTime: 260.5 })],
      }),
    );
    expect(reason).toBe('1 "GET /products/:id" span(s) exceeded 200 ms; slowest took 250.5 ms');
    expect(parseReason(reason, 'latency')).toEqual({ shape: 'latency', slowCount: 1, slowestMs: 250.5 });
  });

  it('reads an error-rate reason', () => {
    const traces = [1000, 2000, 3000].map((end, i) =>
      span({ spanId: `s${i}`, spanName: 'payment.charge', startTime: end - 10, endTime: end, status: i < 2 ? 'ERROR' : 'OK' }),
    );
    const reason = reasonOf(evaluate({ check: errorRateCheck, traces }));
    expect(reason).toBe(
      '2 of 3 "payment.charge" spans failed (66.67%) in a 30 s window covering span ends ' +
        '1970-01-01T00:00:01.000Z to 1970-01-01T00:00:03.000Z, above the 5% ceiling',
    );
    expect(parseReason(reason, 'error-rate')).toEqual({
      shape: 'error-rate',
      errorCount: 2,
      total: 3,
      percentage: 66.67,
      windowMs: 30_000,
    });
  });

  it('reads an error-rate reason stored before span ends were ISO 8601, in Unix ms', () => {
    const stored =
      '13 of 25 "payment.charge" spans failed (52%) in a 30 s window covering span ends 1795899810041 to 1795899834041, above the 5% ceiling';
    expect(parseReason(stored, 'error-rate')).toEqual({
      shape: 'error-rate',
      errorCount: 13,
      total: 25,
      percentage: 52,
      windowMs: 30_000,
    });
  });

  it('reads an error-rate reason whose span ends are outside the ISO 8601 range', () => {
    const traces = [8.7e15].map((end, i) =>
      span({ spanId: `s${i}`, spanName: 'payment.charge', startTime: end - 10, endTime: end, status: 'ERROR' }),
    );
    const reason = reasonOf(evaluate({ check: { ...errorRateCheck, minRequestCount: 1 }, traces }));
    expect(reason).toContain('covering span ends 8700000000000000 to 8700000000000000,');
    expect(parseReason(reason, 'error-rate')).toMatchObject({ shape: 'error-rate', errorCount: 1, total: 1 });
  });

  it('reads a sequence reason in the same trace', () => {
    const reason = reasonOf(
      evaluate({
        check: sequenceCheck,
        traces: [span({ spanId: 'a', spanName: 'order.placed', startTime: 0, endTime: 10 })],
      }),
    );
    expect(reason).toBe('1 "order.placed" span(s) had no "email.send" span within 500 ms in the same trace');
    expect(parseReason(reason, 'sequence')).toEqual({ shape: 'sequence', unansweredCount: 1, windowMs: 500 });
  });

  it('reads a sequence reason with a correlation attribute', () => {
    const check: SequenceCheck = {
      ...sequenceCheck,
      responseEvent: { spanName: 'email.send', correlationAttribute: 'order.id' },
      timeWindow: { value: 2, unit: 'minutes', rawText: '2 minutes' },
    };
    const reason = reasonOf(
      evaluate({
        check,
        traces: [
          span({ spanId: 'a', spanName: 'order.placed', startTime: 0, endTime: 10, attributes: { 'order.id': 'o1' } }),
          span({ spanId: 'b', spanName: 'order.placed', startTime: 0, endTime: 20, attributes: { 'order.id': 'o2' } }),
        ],
      }),
    );
    expect(reason).toBe('2 "order.placed" span(s) had no "email.send" span within 120 s sharing order.id');
    expect(parseReason(reason, 'sequence')).toEqual({ shape: 'sequence', unansweredCount: 2, windowMs: 120_000 });
  });

  it('reads span names that hold quotes and reason-like text', () => {
    const name = 'a" span(s) exceeded 1 ms; slowest took 9 ms "b';
    const reason = reasonOf(
      evaluate({
        check: { ...latencyCheck, spanBinding: { spanName: name } },
        traces: [span({ spanId: 'a', spanName: name, startTime: 0, endTime: 4000 })],
      }),
    );
    expect(parseReason(reason, 'latency')).toEqual({ shape: 'latency', slowCount: 1, slowestMs: 4000 });
  });
});

describe('parseReason on other text', () => {
  const latency = '2 "GET /products/:id" span(s) exceeded 2 s; slowest took 3.25 s';
  const errorRate =
    '2 of 3 "payment.charge" spans failed (66.67%) in a 30 s window covering span ends 1000 to 3000, above the 5% ceiling';
  const sequence = '1 "order.placed" span(s) had no "email.send" span within 500 ms in the same trace';

  it.each([
    ['latency', latency.replace('slowest took', 'slowest was')],
    ['latency', latency.replace('3.25 s', '3.25 min')],
    ['latency', `${latency} (edited)`],
    ['latency', `about ${latency}`],
    ['error-rate', errorRate.replace('2 of 3', 'two of 3')],
    ['error-rate', errorRate.replace(', above the 5% ceiling', '')],
    ['sequence', sequence.replace(' in the same trace', '')],
    ['sequence', sequence.replace('500 ms', '500ms')],
  ] as const)('gives unknown for an edited %s reason', (shape, reason) => {
    expect(parseReason(reason, shape)).toEqual({ shape: 'unknown' });
  });

  it('gives unknown when the reason is of another shape', () => {
    expect(parseReason(latency, 'error-rate')).toEqual({ shape: 'unknown' });
    expect(parseReason(errorRate, 'sequence')).toEqual({ shape: 'unknown' });
    expect(parseReason(sequence, 'latency')).toEqual({ shape: 'unknown' });
  });

  it('gives unknown for an empty reason', () => {
    expect(parseReason('', 'latency')).toEqual({ shape: 'unknown' });
  });
});
