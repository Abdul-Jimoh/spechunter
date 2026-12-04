import { describe, it, expect } from 'vitest';
import {
  evaluate,
  evaluateLatency,
  evaluateErrorRate,
  evaluateSequence,
  matchesBinding,
  calculateDuration,
  filterByTimeWindow,
  toMilliseconds,
  formatDuration,
  formatInstant,
  isErrorSpan,
} from '../../src/evaluator/reference.js';
import type { TimingConstraint } from '../../src/ears/types.js';
import type { ErrorConditionRule, ErrorRateCheck, LatencyCheck, SequenceCheck } from '../../src/checks/types.js';
import type { TraceSpan } from '../../src/evaluator/types.js';

const metadata = { requirementId: 'req-1', requirementText: 'test requirement' };

let spanCounter = 0;
function span(overrides: Partial<TraceSpan> & Pick<TraceSpan, 'spanName'>): TraceSpan {
  spanCounter += 1;
  return {
    spanId: `span-${spanCounter}`,
    traceId: 'trace-1',
    startTime: 0,
    endTime: 100,
    attributes: {},
    ...overrides,
  };
}

function t(value: number, unit: TimingConstraint['unit']): TimingConstraint {
  return { value, unit, rawText: `${value} ${unit}` };
}

function latencyCheck(threshold: TimingConstraint): LatencyCheck {
  return {
    type: 'latency',
    id: 'lat-1',
    threshold,
    spanBinding: { spanName: 'auth.login' },
    metadata,
  };
}

function errorRateCheck(overrides: Partial<ErrorRateCheck> = {}): ErrorRateCheck {
  return {
    type: 'error-rate',
    id: 'err-1',
    thresholdPercentage: 10,
    timeWindow: t(1, 'minutes'),
    minRequestCount: 1,
    spanBinding: { spanName: 'checkout.process' },
    metadata,
    ...overrides,
  };
}

function sequenceCheck(overrides: Partial<SequenceCheck> = {}): SequenceCheck {
  return {
    type: 'sequence',
    id: 'seq-1',
    triggerEvent: { spanName: 'order.place' },
    responseEvent: { spanName: 'email.send' },
    timeWindow: t(5, 'seconds'),
    metadata,
    ...overrides,
  };
}

describe('toMilliseconds', () => {
  it.each([
    [t(250, 'ms'), 250],
    [t(250, 'milliseconds'), 250],
    [t(2, 's'), 2000],
    [t(2, 'seconds'), 2000],
    [t(0.5, 's'), 500],
    [t(3, 'm'), 180_000],
    [t(3, 'minutes'), 180_000],
  ])('converts %o to %d ms', (constraint, expected) => {
    expect(toMilliseconds(constraint)).toBe(expected);
  });
});

describe('formatDuration', () => {
  it('uses ms below one second and seconds otherwise', () => {
    expect(formatDuration(999)).toBe('999 ms');
    expect(formatDuration(1000)).toBe('1 s');
    expect(formatDuration(1234.5678)).toBe('1.235 s');
  });
});

describe('formatInstant', () => {
  it('prints ISO 8601 UTC, whole milliseconds, and the plain number outside the Date range', () => {
    expect(formatInstant(Date.UTC(2026, 10, 28, 21, 4, 0))).toBe('2026-11-28T21:04:00.000Z');
    expect(formatInstant(1500.75)).toBe('1970-01-01T00:00:01.500Z');
    expect(formatInstant(8.7e15)).toBe('8700000000000000');
  });
});
describe('matchesBinding', () => {
  it('requires the span name to match', () => {
    expect(matchesBinding(span({ spanName: 'a' }), { spanName: 'a' })).toBe(true);
    expect(matchesBinding(span({ spanName: 'a' }), { spanName: 'b' })).toBe(false);
  });

  it('requires presence of keys for filters without a value', () => {
    const binding = { spanName: 'a', attributes: [{ key: 'http.method' }] };
    expect(matchesBinding(span({ spanName: 'a', attributes: { 'http.method': 'GET' } }), binding)).toBe(true);
    expect(matchesBinding(span({ spanName: 'a' }), binding)).toBe(false);
  });

  it('requires exact values for filters with a value', () => {
    const binding = { spanName: 'a', attributes: [{ key: 'http.method', value: 'POST' }] };
    expect(matchesBinding(span({ spanName: 'a', attributes: { 'http.method': 'POST' } }), binding)).toBe(true);
    expect(matchesBinding(span({ spanName: 'a', attributes: { 'http.method': 'GET' } }), binding)).toBe(false);
  });

  it('requires every filter to match', () => {
    const binding = {
      spanName: 'a',
      attributes: [{ key: 'region', value: 'eu' }, { key: 'status', value: 200 }],
    };
    expect(matchesBinding(span({ spanName: 'a', attributes: { region: 'eu', status: 200 } }), binding)).toBe(true);
    expect(matchesBinding(span({ spanName: 'a', attributes: { region: 'eu', status: 500 } }), binding)).toBe(false);
  });

  it('does not treat inherited object properties as present attributes', () => {
    const binding = { spanName: 'a', attributes: [{ key: 'toString' }] };
    expect(matchesBinding(span({ spanName: 'a' }), binding)).toBe(false);
  });
});

describe('calculateDuration', () => {
  it('returns endTime minus startTime', () => {
    expect(calculateDuration(span({ spanName: 'a', startTime: 1000, endTime: 1750 }))).toBe(750);
    expect(calculateDuration(span({ spanName: 'a', startTime: 5, endTime: 5 }))).toBe(0);
  });
});

describe('filterByTimeWindow', () => {
  it('keeps spans whose endTime is within the inclusive window', () => {
    const spans = [
      span({ spanName: 'a', endTime: 899 }),
      span({ spanName: 'a', endTime: 900 }),
      span({ spanName: 'a', endTime: 1500 }),
      span({ spanName: 'a', endTime: 2000 }),
      span({ spanName: 'a', endTime: 2001 }),
    ];
    const result = filterByTimeWindow(spans, t(1100, 'ms'), 2000);
    expect(result.map((s) => s.endTime)).toEqual([900, 1500, 2000]);
  });

  it('converts the window unit before filtering', () => {
    const spans = [span({ spanName: 'a', endTime: 0 }), span({ spanName: 'a', endTime: 59_999 })];
    expect(filterByTimeWindow(spans, t(1, 'm'), 60_000)).toHaveLength(2);
    expect(filterByTimeWindow(spans, t(1, 's'), 60_000)).toHaveLength(1);
  });
});

describe('evaluateLatency', () => {
  const check = latencyCheck(t(2, 's'));

  it('passes when all spans are under the threshold', () => {
    const traces = [
      span({ spanName: 'auth.login', startTime: 0, endTime: 1500 }),
      span({ spanName: 'auth.login', startTime: 100, endTime: 1999 }),
    ];
    expect(evaluateLatency(check, traces).status).toBe('pass');
  });

  it('passes when duration exactly equals the threshold', () => {
    const traces = [span({ spanName: 'auth.login', startTime: 1000, endTime: 3000 })];
    const result = evaluateLatency(check, traces);
    expect(result.status).toBe('pass');
    expect(result.evidence).toBeUndefined();
  });

  it('reports every slow span as evidence', () => {
    const fast = span({ spanName: 'auth.login', startTime: 0, endTime: 500 });
    const slow1 = span({ spanName: 'auth.login', startTime: 0, endTime: 2001 });
    const slow2 = span({ spanName: 'auth.login', startTime: 1000, endTime: 5000 });
    const result = evaluateLatency(check, [fast, slow1, slow2]);
    expect(result.status).toBe('violation');
    expect(result.evidence?.violatingSpans).toEqual([slow1, slow2]);
    expect(result.evidence?.timestamp).toBe(2001);
    expect(result.evidence?.reason).toContain('slowest took 4 s');
  });

  it('ignores slow spans that do not match the binding', () => {
    const traces = [span({ spanName: 'other.op', startTime: 0, endTime: 10_000 })];
    expect(evaluateLatency(check, traces).status).toBe('pass');
  });

  it('passes with no traces', () => {
    expect(evaluateLatency(check, []).status).toBe('pass');
  });

  it('honours millisecond thresholds', () => {
    const msCheck = latencyCheck(t(200, 'ms'));
    expect(evaluateLatency(msCheck, [span({ spanName: 'auth.login', startTime: 0, endTime: 200 })]).status).toBe(
      'pass',
    );
    expect(evaluateLatency(msCheck, [span({ spanName: 'auth.login', startTime: 0, endTime: 201 })]).status).toBe(
      'violation',
    );
  });
});

describe('evaluateErrorRate', () => {
  function requests(count: number, errors: number, endTime = 1000): TraceSpan[] {
    return Array.from({ length: count }, (_, i) =>
      span({
        spanName: 'checkout.process',
        startTime: endTime - 10,
        endTime,
        ...(i < errors && { status: 'ERROR' as const }),
      }),
    );
  }

  it('passes when the error rate is under the threshold', () => {
    expect(evaluateErrorRate(errorRateCheck(), requests(20, 1)).status).toBe('pass');
  });

  it('passes when the error rate exactly equals the threshold', () => {
    expect(evaluateErrorRate(errorRateCheck(), requests(10, 1)).status).toBe('pass');
  });

  // In floating point, 11 / 20 * 100 is 55.00000000000001 and 11 / 40 * 100 is
  // 27.500000000000004, so a float comparison would call these exact-boundary rates over P.
  it.each([
    [11, 20, 55, 'pass'],
    [12, 20, 55, 'violation'],
    [11, 40, 27.5, 'pass'],
    [12, 40, 27.5, 'violation'],
  ] as const)('compares %i errors of %i against %d%% exactly', (errors, total, thresholdPercentage, status) => {
    const check = errorRateCheck({ thresholdPercentage });
    expect(evaluateErrorRate(check, requests(total, errors)).status).toBe(status);
  });

  it('reports a violation with the error spans when over the threshold', () => {
    const traces = requests(10, 2);
    const result = evaluateErrorRate(errorRateCheck(), traces);
    expect(result.status).toBe('violation');
    expect(result.evidence?.violatingSpans).toEqual(traces.slice(0, 2));
    expect(result.evidence?.timestamp).toBe(1000);
    expect(result.evidence?.reason).toContain('2 of 10');
  });

  it('skips windows with fewer requests than minRequestCount', () => {
    const check = errorRateCheck({ minRequestCount: 5 });
    expect(evaluateErrorRate(check, requests(4, 4)).status).toBe('pass');
    expect(evaluateErrorRate(check, requests(5, 5)).status).toBe('violation');
  });

  it('finds a violation in an earlier window, not only the latest', () => {
    const check = errorRateCheck({ timeWindow: t(1, 's'), thresholdPercentage: 50 });
    const burst = requests(4, 4, 1000);
    const later = requests(20, 0, 10_000);
    const result = evaluateErrorRate(check, [...later, ...burst]);
    expect(result.status).toBe('violation');
    expect(result.evidence?.timestamp).toBe(1000);
  });

  it('keeps errors in separate windows apart', () => {
    const check = errorRateCheck({ timeWindow: t(1, 's'), thresholdPercentage: 50 });
    const traces = [
      ...requests(1, 1, 1000),
      ...requests(3, 0, 1000),
      ...requests(1, 1, 5000),
      ...requests(3, 0, 5000),
    ];
    expect(evaluateErrorRate(check, traces).status).toBe('pass');
  });

  it('finds a burst that only violates in a window starting after the first span', () => {
    const check = errorRateCheck({ timeWindow: t(1, 's'), thresholdPercentage: 50 });
    const burst = requests(2, 2, 600);
    // The window ending at 600 also holds the spans at 0 (2 of 4, not over 50%), and the
    // window ending at 1700 starts after 600; only a window like [100, 1100] isolates the burst.
    const traces = [...requests(2, 0, 0), ...burst, ...requests(2, 0, 1700)];
    const result = evaluateErrorRate(check, traces);
    expect(result.status).toBe('violation');
    expect(result.evidence?.violatingSpans).toEqual(burst);
    expect(result.evidence?.timestamp).toBe(600);
  });

  it('reports only the error spans of the violating window as evidence', () => {
    const check = errorRateCheck({ timeWindow: t(1, 's'), thresholdPercentage: 50 });
    const violating = requests(4, 3, 5000);
    const traces = [...requests(4, 1, 0), ...violating, ...requests(4, 1, 10_000)];
    const result = evaluateErrorRate(check, traces);
    expect(result.status).toBe('violation');
    expect(result.evidence?.violatingSpans).toEqual(violating.slice(0, 3));
  });

  it('treats OK, UNSET and absent span status as success', () => {
    const traces = [
      span({ spanName: 'checkout.process', status: 'OK' }),
      span({ spanName: 'checkout.process', status: 'UNSET' }),
      span({ spanName: 'checkout.process' }),
    ];
    expect(evaluateErrorRate(errorRateCheck({ thresholdPercentage: 0 }), traces).status).toBe('pass');
  });

  it('treats ERROR span status as failure', () => {
    const traces = [span({ spanName: 'checkout.process', status: 'ERROR' })];
    expect(evaluateErrorRate(errorRateCheck({ thresholdPercentage: 0 }), traces).status).toBe('violation');
  });

  it('ignores spans that do not match the binding', () => {
    const traces = [...requests(10, 0), span({ spanName: 'other', endTime: 1000, status: 'ERROR' })];
    expect(evaluateErrorRate(errorRateCheck({ thresholdPercentage: 0 }), traces).status).toBe('pass');
  });

  it('passes with no traces', () => {
    expect(evaluateErrorRate(errorRateCheck(), []).status).toBe('pass');
  });
});

describe('isErrorSpan', () => {
  const withAttrs = (attributes: TraceSpan['attributes'], status?: TraceSpan['status']): TraceSpan =>
    span({ spanName: 'checkout.process', attributes, ...(status !== undefined && { status }) });

  describe('default span-status test', () => {
    it('treats status ERROR as an error', () => {
      expect(isErrorSpan(withAttrs({}, 'ERROR'))).toBe(true);
    });

    it.each(['OK', 'UNSET'] as const)('treats status %s as not an error', (status) => {
      expect(isErrorSpan(withAttrs({}, status))).toBe(false);
    });

    it('treats an absent status as not an error', () => {
      expect(isErrorSpan(withAttrs({}))).toBe(false);
    });
  });

  it('ignores status ERROR when a rule is present and the rule does not match', () => {
    const rule: ErrorConditionRule = { attribute: 'http.status_code', gte: 500 };
    expect(isErrorSpan(withAttrs({ 'http.status_code': 200 }, 'ERROR'), rule)).toBe(false);
  });

  it.each<[string, ErrorConditionRule, TraceSpan['attributes'][string], boolean]>([
    ['equals matches', { attribute: 'a', equals: 'x' }, 'x', true],
    ['equals does not match', { attribute: 'a', equals: 'x' }, 'y', false],
    ['notEquals matches a different value', { attribute: 'a', notEquals: 'x' }, 'y', true],
    ['notEquals does not match the same value', { attribute: 'a', notEquals: 'x' }, 'x', false],
    ['gte above the operand', { attribute: 'a', gte: 500 }, 501, true],
    ['gte at the operand', { attribute: 'a', gte: 500 }, 500, true],
    ['gte below the operand', { attribute: 'a', gte: 500 }, 499, false],
    ['lte below the operand', { attribute: 'a', lte: 10 }, 9, true],
    ['lte at the operand', { attribute: 'a', lte: 10 }, 10, true],
    ['lte above the operand', { attribute: 'a', lte: 10 }, 11, false],
  ])('%s', (_label, rule, value, expected) => {
    expect(isErrorSpan(withAttrs({ a: value }), rule)).toBe(expected);
  });

  it('compares equals strictly, so 500 does not match "500"', () => {
    expect(isErrorSpan(withAttrs({ a: '500' }), { attribute: 'a', equals: 500 })).toBe(false);
    expect(isErrorSpan(withAttrs({ a: 500 }), { attribute: 'a', equals: 500 })).toBe(true);
  });

  it.each<ErrorConditionRule>([
    { attribute: 'a', gte: 500 },
    { attribute: 'a', lte: 500 },
  ])('does not match a string value under %o', (rule) => {
    expect(isErrorSpan(withAttrs({ a: '500' }), rule)).toBe(false);
  });

  it.each<ErrorConditionRule>([
    { attribute: 'a', equals: 'x' },
    { attribute: 'a', notEquals: 'x' },
    { attribute: 'a', gte: 0 },
    { attribute: 'a', lte: 0 },
  ])('treats a span missing the attribute as not an error under %o', (rule) => {
    expect(isErrorSpan(withAttrs({}, 'ERROR'), rule)).toBe(false);
  });

  it('classifies HTTP status codes under { attribute: "http.status_code", gte: 500 }', () => {
    const rule: ErrorConditionRule = { attribute: 'http.status_code', gte: 500 };
    expect(isErrorSpan(withAttrs({ 'http.status_code': 200 }), rule)).toBe(false);
    expect(isErrorSpan(withAttrs({ 'http.status_code': 503 }), rule)).toBe(true);
  });

  it('classifies payment results under { attribute: "payment.result", equals: "declined" }', () => {
    const rule: ErrorConditionRule = { attribute: 'payment.result', equals: 'declined' };
    expect(isErrorSpan(withAttrs({ 'payment.result': 'declined' }), rule)).toBe(true);
    expect(isErrorSpan(withAttrs({ 'payment.result': 'approved' }), rule)).toBe(false);
  });
});

describe('evaluateSequence', () => {
  const check = sequenceCheck();

  it('passes when every trigger has a response within the window', () => {
    const traces = [
      span({ spanName: 'order.place', traceId: 't1', startTime: 0, endTime: 100 }),
      span({ spanName: 'email.send', traceId: 't1', startTime: 2000, endTime: 2100 }),
    ];
    expect(evaluateSequence(check, traces).status).toBe('pass');
  });

  it('passes when the response starts exactly at the window edge', () => {
    const traces = [
      span({ spanName: 'order.place', traceId: 't1', startTime: 0, endTime: 100 }),
      span({ spanName: 'email.send', traceId: 't1', startTime: 5100, endTime: 5200 }),
    ];
    expect(evaluateSequence(check, traces).status).toBe('pass');
  });

  it('passes when the response starts exactly at trigger end', () => {
    const traces = [
      span({ spanName: 'order.place', traceId: 't1', startTime: 0, endTime: 100 }),
      span({ spanName: 'email.send', traceId: 't1', startTime: 100, endTime: 150 }),
    ];
    expect(evaluateSequence(check, traces).status).toBe('pass');
  });

  it('reports a violation when the response is past the window', () => {
    const trigger = span({ spanName: 'order.place', traceId: 't1', startTime: 0, endTime: 100 });
    const traces = [trigger, span({ spanName: 'email.send', traceId: 't1', startTime: 5101, endTime: 5200 })];
    const result = evaluateSequence(check, traces);
    expect(result.status).toBe('violation');
    expect(result.evidence?.violatingSpans).toEqual([trigger]);
    expect(result.evidence?.timestamp).toBe(5100);
  });

  it('reports a violation when there is no response', () => {
    const trigger = span({ spanName: 'order.place', traceId: 't1', startTime: 0, endTime: 100 });
    const result = evaluateSequence(check, [trigger]);
    expect(result.status).toBe('violation');
    expect(result.evidence?.violatingSpans).toEqual([trigger]);
    expect(result.evidence?.reason).toContain('in the same trace');
  });

  it('does not count a response that starts before the trigger ends', () => {
    const traces = [
      span({ spanName: 'order.place', traceId: 't1', startTime: 0, endTime: 100 }),
      span({ spanName: 'email.send', traceId: 't1', startTime: 99, endTime: 200 }),
    ];
    expect(evaluateSequence(check, traces).status).toBe('violation');
  });

  it('does not count a response from a different trace by default', () => {
    const traces = [
      span({ spanName: 'order.place', traceId: 't1', startTime: 0, endTime: 100 }),
      span({ spanName: 'email.send', traceId: 't2', startTime: 200, endTime: 300 }),
    ];
    expect(evaluateSequence(check, traces).status).toBe('violation');
  });

  it('reports only the unanswered triggers', () => {
    const answered = span({ spanName: 'order.place', traceId: 't1', startTime: 0, endTime: 100 });
    const unanswered = span({ spanName: 'order.place', traceId: 't2', startTime: 0, endTime: 100 });
    const traces = [answered, unanswered, span({ spanName: 'email.send', traceId: 't1', startTime: 500, endTime: 600 })];
    expect(evaluateSequence(check, traces).evidence?.violatingSpans).toEqual([unanswered]);
  });

  it('passes with no triggers', () => {
    expect(evaluateSequence(check, [span({ spanName: 'email.send' })]).status).toBe('pass');
  });

  it('does not let a span matching both bindings answer itself', () => {
    const both = sequenceCheck({ responseEvent: { spanName: 'order.place' } });
    const instant = span({ spanName: 'order.place', traceId: 't1', startTime: 100, endTime: 100 });
    const result = evaluateSequence(both, [instant]);
    expect(result.status).toBe('violation');
    expect(result.evidence?.violatingSpans).toEqual([instant]);
  });

  it('treats a re-delivered copy of the trigger as the same span', () => {
    const both = sequenceCheck({ responseEvent: { spanName: 'order.place' } });
    const instant = span({ spanName: 'order.place', traceId: 't1', startTime: 100, endTime: 100 });
    expect(evaluateSequence(both, [instant, { ...instant }]).status).toBe('violation');
  });

  it('does not let one response answer several triggers', () => {
    const later = span({ spanName: 'order.place', traceId: 't1', startTime: 0, endTime: 200 });
    const traces = [
      span({ spanName: 'order.place', traceId: 't1', startTime: 0, endTime: 100 }),
      later,
      span({ spanName: 'email.send', traceId: 't1', startTime: 1000, endTime: 1100 }),
    ];
    const result = evaluateSequence(check, traces);
    expect(result.status).toBe('violation');
    expect(result.evidence?.violatingSpans).toEqual([later]);
    expect(result.evidence?.timestamp).toBe(5200);
  });

  it('passes when two triggers each have their own response', () => {
    const traces = [
      span({ spanName: 'order.place', traceId: 't1', startTime: 0, endTime: 100 }),
      span({ spanName: 'order.place', traceId: 't1', startTime: 0, endTime: 200 }),
      span({ spanName: 'email.send', traceId: 't1', startTime: 1000, endTime: 1100 }),
      span({ spanName: 'email.send', traceId: 't1', startTime: 1500, endTime: 1600 }),
    ];
    expect(evaluateSequence(check, traces).status).toBe('pass');
  });

  it('pairs earliest first so a trigger with a later option leaves the early answer to the other', () => {
    // A's window is [100, 5100]: only E1 fits. B's window is [3000, 8000]: E1 and E2 fit.
    // Giving B the earliest answer would starve A; pairing A first lets both be answered.
    // B is listed first so the endTime ordering, not input order, decides.
    const traces = [
      span({ spanName: 'order.place', traceId: 't1', startTime: 2000, endTime: 3000 }),
      span({ spanName: 'order.place', traceId: 't1', startTime: 0, endTime: 100 }),
      span({ spanName: 'email.send', traceId: 't1', startTime: 7000, endTime: 7100 }),
      span({ spanName: 'email.send', traceId: 't1', startTime: 4000, endTime: 4100 }),
    ];
    expect(evaluateSequence(check, traces).status).toBe('pass');
  });

  it('lists unanswered triggers in input order', () => {
    const late = span({ spanName: 'order.place', traceId: 't1', startTime: 0, endTime: 300 });
    const early = span({ spanName: 'order.place', traceId: 't1', startTime: 0, endTime: 100 });
    const result = evaluateSequence(check, [late, early]);
    expect(result.evidence?.violatingSpans).toEqual([late, early]);
    expect(result.evidence?.timestamp).toBe(5100);
  });

  describe('cross-trace correlation', () => {
    const correlated = sequenceCheck({
      triggerEvent: { spanName: 'order.place', correlationAttribute: 'order.id' },
      responseEvent: { spanName: 'email.send', correlationAttribute: 'order.id' },
    });

    it('matches responses in other traces that share the correlation value', () => {
      const traces = [
        span({ spanName: 'order.place', traceId: 't1', endTime: 100, attributes: { 'order.id': 'o-1' } }),
        span({ spanName: 'email.send', traceId: 't2', startTime: 1000, endTime: 1100, attributes: { 'order.id': 'o-1' } }),
      ];
      expect(evaluateSequence(correlated, traces).status).toBe('pass');
    });

    it('does not match responses with a different correlation value', () => {
      const traces = [
        span({ spanName: 'order.place', traceId: 't1', endTime: 100, attributes: { 'order.id': 'o-1' } }),
        span({ spanName: 'email.send', traceId: 't1', startTime: 1000, endTime: 1100, attributes: { 'order.id': 'o-2' } }),
      ];
      const result = evaluateSequence(correlated, traces);
      expect(result.status).toBe('violation');
      expect(result.evidence?.reason).toContain('sharing order.id');
    });

    it('does not match when either span lacks the correlation attribute', () => {
      const traces = [
        span({ spanName: 'order.place', traceId: 't1', endTime: 100 }),
        span({ spanName: 'email.send', traceId: 't1', startTime: 1000, endTime: 1100 }),
      ];
      expect(evaluateSequence(correlated, traces).status).toBe('violation');
    });

    it('uses the trigger correlation attribute when only the trigger declares one', () => {
      const triggerOnly = sequenceCheck({
        triggerEvent: { spanName: 'order.place', correlationAttribute: 'order.id' },
      });
      const traces = [
        span({ spanName: 'order.place', traceId: 't1', endTime: 100, attributes: { 'order.id': 7 } }),
        span({ spanName: 'email.send', traceId: 't9', startTime: 200, endTime: 300, attributes: { 'order.id': 7 } }),
      ];
      expect(evaluateSequence(triggerOnly, traces).status).toBe('pass');
    });

    it('uses the response correlation attribute when only the response declares one', () => {
      const responseOnly = sequenceCheck({
        responseEvent: { spanName: 'email.send', correlationAttribute: 'order.id' },
      });
      const traces = [
        span({ spanName: 'order.place', traceId: 't1', endTime: 100, attributes: { 'order.id': 'o-1' } }),
        span({ spanName: 'email.send', traceId: 't2', startTime: 200, endTime: 300, attributes: { 'order.id': 'o-1' } }),
        span({ spanName: 'order.place', traceId: 't3', endTime: 100, attributes: { 'order.id': 'o-2' } }),
        span({ spanName: 'email.send', traceId: 't3', startTime: 200, endTime: 300, attributes: { 'order.id': 'o-9' } }),
      ];
      const result = evaluateSequence(responseOnly, traces);
      expect(result.status).toBe('violation');
      expect(result.evidence?.violatingSpans).toEqual([traces[2]]);
    });

    it('does not let one email confirm two orders sharing a correlation value', () => {
      // design.md worked example: A takes E, B is left unanswered.
      const a = span({ spanName: 'order.place', traceId: 't1', startTime: 0, endTime: 100, attributes: { 'order.id': 'o-1' } });
      const b = span({ spanName: 'order.place', traceId: 't2', startTime: 150, endTime: 300, attributes: { 'order.id': 'o-1' } });
      const e = span({ spanName: 'email.send', traceId: 't3', startTime: 1000, endTime: 1100, attributes: { 'order.id': 'o-1' } });
      const result = evaluateSequence(correlated, [a, b, e]);
      expect(result.status).toBe('violation');
      expect(result.evidence?.violatingSpans).toEqual([b]);
      expect(result.evidence?.timestamp).toBe(5300);
    });

    it('still applies the time window across traces', () => {
      const traces = [
        span({ spanName: 'order.place', traceId: 't1', endTime: 100, attributes: { 'order.id': 'o-1' } }),
        span({ spanName: 'email.send', traceId: 't2', startTime: 5101, endTime: 5200, attributes: { 'order.id': 'o-1' } }),
      ];
      expect(evaluateSequence(correlated, traces).status).toBe('violation');
    });
  });
});

describe('evaluate', () => {
  it('dispatches by check type', () => {
    const slow = span({ spanName: 'auth.login', startTime: 0, endTime: 3000 });
    expect(evaluate({ check: latencyCheck(t(2, 's')), traces: [slow] }).status).toBe('violation');

    const failing = span({ spanName: 'checkout.process', status: 'ERROR' });
    expect(evaluate({ check: errorRateCheck(), traces: [failing] }).status).toBe('violation');

    const trigger = span({ spanName: 'order.place' });
    expect(evaluate({ check: sequenceCheck(), traces: [trigger] }).status).toBe('violation');
  });

  it('does not mutate the input traces', () => {
    const traces = [
      span({ spanName: 'checkout.process', endTime: 2000, status: 'ERROR' }),
      span({ spanName: 'checkout.process', endTime: 1000 }),
    ];
    const snapshot = structuredClone(traces);
    evaluate({ check: errorRateCheck(), traces });
    expect(traces).toEqual(snapshot);
  });
});

// Branch coverage lives here as fixed examples, not as outcome counts in the property tests,
// because counts over random runs depend on the seed.
describe('branch coverage', () => {
  // The only place the error-rate examples define what a failing span looks like.
  const errorSpan = (): TraceSpan => span({ spanName: 'checkout.process', status: 'ERROR' });
  const okSpan = (): TraceSpan => span({ spanName: 'checkout.process' });

  it('latency: pass', () => {
    const fast = span({ spanName: 'auth.login', startTime: 0, endTime: 1000 });
    expect(evaluate({ check: latencyCheck(t(2, 's')), traces: [fast] }).status).toBe('pass');
  });

  it('latency: violation', () => {
    const slow = span({ spanName: 'auth.login', startTime: 0, endTime: 3000 });
    const result = evaluate({ check: latencyCheck(t(2, 's')), traces: [slow] });
    expect(result.status).toBe('violation');
    expect(result.evidence?.violatingSpans).toEqual([slow]);
  });

  it('error-rate: pass', () => {
    const traces = [errorSpan(), ...Array.from({ length: 19 }, okSpan)];
    expect(evaluate({ check: errorRateCheck(), traces }).status).toBe('pass');
  });

  it('error-rate: violation', () => {
    const failing = [errorSpan(), errorSpan()];
    const traces = [...failing, ...Array.from({ length: 8 }, okSpan)];
    const result = evaluate({ check: errorRateCheck(), traces });
    expect(result.status).toBe('violation');
    expect(result.evidence?.violatingSpans).toEqual(failing);
  });

  it('error-rate: violation under a gte 500 rule', () => {
    const rule: ErrorConditionRule = { attribute: 'http.status_code', gte: 500 };
    const check = errorRateCheck({ errorCondition: rule, spanBinding: { spanName: 'checkout.process', errorCondition: rule } });
    const status = (code: number): TraceSpan =>
      span({ spanName: 'checkout.process', attributes: { 'http.status_code': code } });
    // Status ERROR on a 200 span shows the rule, not span status, decides.
    const okButErrorStatus = span({ spanName: 'checkout.process', attributes: { 'http.status_code': 200 }, status: 'ERROR' });
    const failing = [status(503), status(500)];
    const traces = [...failing, okButErrorStatus, ...Array.from({ length: 7 }, () => status(200))];
    const result = evaluate({ check, traces });
    expect(result.status).toBe('violation');
    expect(result.evidence?.violatingSpans).toEqual(failing);
  });

  it('sequence: pass', () => {
    const traces = [
      span({ spanName: 'order.place', traceId: 't1', startTime: 0, endTime: 100 }),
      span({ spanName: 'email.send', traceId: 't1', startTime: 1000, endTime: 1100 }),
    ];
    expect(evaluate({ check: sequenceCheck(), traces }).status).toBe('pass');
  });

  it('sequence: violation', () => {
    const trigger = span({ spanName: 'order.place', traceId: 't1', startTime: 0, endTime: 100 });
    const late = span({ spanName: 'email.send', traceId: 't1', startTime: 6000, endTime: 6100 });
    const result = evaluate({ check: sequenceCheck(), traces: [trigger, late] });
    expect(result.status).toBe('violation');
    expect(result.evidence?.violatingSpans).toEqual([trigger]);
  });
});
