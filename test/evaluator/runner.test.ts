import { afterEach, describe, expect, it } from 'vitest';
import type { CompiledCheck, LatencyCheck, SequenceCheck } from '../../src/checks/types.js';
import type { Logger } from '../../src/logger.js';
import { createRunner, type RunnerTimers } from '../../src/evaluator/runner.js';
import type { TraceSpan } from '../../src/evaluator/types.js';
import { openHuntStore, type HuntStore } from '../../src/store/store.js';

const SETTLE = 10_000;
const LOOKBACK = 300_000;
const metadata = { requirementId: 'r', requirementText: 'r' };

function latency(id: string, spanName: string): LatencyCheck {
  return {
    type: 'latency',
    id,
    threshold: { value: 2, unit: 's', rawText: 'within 2 seconds' },
    spanBinding: { spanName },
    metadata,
  };
}

const sequence: SequenceCheck = {
  type: 'sequence',
  id: 'sequence-1',
  triggerEvent: { spanName: 'order.placed' },
  responseEvent: { spanName: 'email.sent' },
  timeWindow: { value: 5, unit: 's', rawText: '5 seconds' },
  metadata,
};

function span(traceDigit: string, spanName: string, endTime: number, durationMs: number): TraceSpan {
  return {
    traceId: traceDigit.repeat(32),
    spanId: traceDigit.repeat(16),
    spanName,
    startTime: endTime - durationMs,
    endTime,
    attributes: {},
    status: 'UNSET',
  };
}

interface FakeInterval {
  fn: () => void;
  ms: number;
  cleared: boolean;
}

function fakeTimers(): RunnerTimers & { intervals: FakeInterval[] } {
  const intervals: FakeInterval[] = [];
  return {
    intervals,
    setInterval: ((fn: () => void, ms: number) => {
      const handle: FakeInterval = { fn, ms, cleared: false };
      intervals.push(handle);
      return handle;
    }) as unknown as typeof setInterval,
    clearInterval: ((handle: FakeInterval) => {
      handle.cleared = true;
    }) as unknown as typeof clearInterval,
  };
}

function capturingLog(): Logger & { errors: string[]; infos: string[] } {
  const errors: string[] = [];
  const infos: string[] = [];
  return { errors, infos, info: (m) => infos.push(m), error: (m) => errors.push(m) };
}

// Counts evaluations per check id through applyEvaluation, and lets tests inject failures.
function spyStore(inner: HuntStore) {
  const applied: { checkId: string; evaluationTime: number; status: string }[] = [];
  const saved: CompiledCheck[][] = [];
  const pruned: { now: number; retentionMs: number }[] = [];
  const failOpenViolationFor = new Set<string>();
  const store: HuntStore = {
    ...inner,
    insertSpans: (s) => inner.insertSpans(s),
    spansByEndTime: (r) => inner.spansByEndTime(r),
    saveChecks: (c) => {
      saved.push(c);
      inner.saveChecks(c);
    },
    applyEvaluation: (checkId, evaluationTime, status, action) => {
      applied.push({ checkId, evaluationTime, status });
      return inner.applyEvaluation(checkId, evaluationTime, status, action);
    },
    openViolation: (checkId) => {
      if (failOpenViolationFor.has(checkId)) throw new Error('disk on fire');
      return inner.openViolation(checkId);
    },
    prune: (now, retentionMs) => {
      pruned.push({ now, retentionMs });
      return inner.prune(now, retentionMs);
    },
  };
  return { store, applied, saved, pruned, failOpenViolationFor };
}

let inner: HuntStore;
afterEach(() => inner?.close());

function setup(clockStart = 1_000_000, huntStartMs?: number) {
  inner = openHuntStore(':memory:');
  const spy = spyStore(inner);
  let clock = clockStart;
  const queued: (() => void)[] = [];
  const timers = fakeTimers();
  const log = capturingLog();
  const runner = createRunner({
    store: spy.store,
    now: () => clock,
    settleMs: SETTLE,
    lookbackMs: LOOKBACK,
    schedule: (fn) => queued.push(fn),
    timers,
    log,
    ...(huntStartMs === undefined ? {} : { huntStartMs }),
  });
  const drain = () => {
    while (queued.length > 0) queued.shift()!();
  };
  return {
    ...spy,
    runner,
    timers,
    log,
    queued,
    drain,
    setClock: (c: number) => {
      clock = c;
    },
  };
}

function countsById(applied: { checkId: string }[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const a of applied) counts[a.checkId] = (counts[a.checkId] ?? 0) + 1;
  return counts;
}

describe('Hunt_Runner', () => {
  it('setChecks replaces the held checks and saves them (7.1)', () => {
    const h = setup();
    const a = latency('a', 'checkout');
    const b = latency('b', 'search');
    h.runner.setChecks([a]);
    h.runner.setChecks([b]);
    expect(h.saved).toEqual([[a], [b]]);
    h.runner.start();
    h.timers.intervals.find((i) => i.ms === 10_000)!.fn();
    h.drain();
    expect(countsById(h.applied)).toEqual({ b: 1 });
  });

  it('a stored batch evaluates each Affected_Check once and no other check (7.2)', () => {
    const h = setup();
    h.runner.setChecks([latency('a', 'checkout'), latency('b', 'search'), sequence]);
    h.runner.spansStored(new Set(['checkout', 'email.sent']));
    expect(h.applied).toHaveLength(0);
    h.drain();
    expect(countsById(h.applied)).toEqual({ a: 1, 'sequence-1': 1 });
  });

  it('many spansStored calls before one drain evaluate each check once (7.7)', () => {
    const h = setup();
    h.runner.setChecks([latency('a', 'checkout'), latency('b', 'search')]);
    for (let i = 0; i < 5; i++) h.runner.spansStored(new Set(['checkout', 'search']));
    expect(h.queued).toHaveLength(1);
    h.drain();
    expect(countsById(h.applied)).toEqual({ a: 1, b: 1 });
  });

  it('a tick evaluates every held check (7.3)', () => {
    const h = setup();
    h.runner.setChecks([latency('a', 'checkout'), latency('b', 'search'), sequence]);
    h.runner.start();
    const tick = h.timers.intervals.find((i) => i.ms === 10_000)!;
    tick.fn();
    h.drain();
    expect(countsById(h.applied)).toEqual({ a: 1, b: 1, 'sequence-1': 1 });
  });

  it('records the Evaluation_Time as the clock reading minus the Settle_Delay (7.12)', () => {
    const h = setup(2_000_000);
    h.runner.setChecks([latency('a', 'checkout')]);
    h.runner.evaluateNow('a');
    expect(h.applied).toEqual([{ checkId: 'a', evaluationTime: 2_000_000 - SETTLE, status: 'pass' }]);
    expect(inner.history('a')).toEqual([
      { checkId: 'a', evaluationTime: 2_000_000 - SETTLE, status: 'pass' },
    ]);
  });

  it('a Late_Span stored after its window has moved past it changes no later result (7.11)', () => {
    const h = setup(1_000_000);
    h.runner.setChecks([latency('a', 'checkout')]);
    h.runner.evaluateNow('a');
    h.setClock(1_500_000);
    const t = 1_500_000 - SETTLE;
    // A slow span ending 1 ms before the current window's start.
    h.store.insertSpans([span('1', 'checkout', t - LOOKBACK - 1, 5_000)]);
    h.runner.spansStored(new Set(['checkout']));
    h.drain();
    h.setClock(1_600_000);
    h.runner.evaluateNow('a');
    expect(inner.history('a').map((r) => r.status)).toEqual(['pass', 'pass', 'pass']);
    expect(inner.violations('a')).toEqual([]);
  });

  it('opens, extends and closes a Violation across evaluations (8.1–8.3)', () => {
    const h = setup(1_000_000);
    h.runner.setChecks([latency('a', 'checkout')]);
    const t1 = 1_000_000 - SETTLE;
    h.store.insertSpans([span('1', 'checkout', t1 - 1_000, 5_000)]);
    h.runner.evaluateNow('a');

    let [v] = inner.violations('a');
    expect(v.openedAt).toBe(t1);
    expect(v.closedAt).toBeUndefined();
    expect(v.evidenceTraceIds).toEqual(['1'.repeat(32)]);
    const firstReason = v.reason;

    h.setClock(1_010_000);
    const t2 = 1_010_000 - SETTLE;
    h.store.insertSpans([span('2', 'checkout', t2 - 1_000, 3_000)]);
    h.runner.evaluateNow('a');
    const all = inner.violations('a');
    expect(all).toHaveLength(1);
    v = all[0];
    expect(v.reason).toBe(firstReason);
    expect(v.evidenceTraceIds).toEqual(['1'.repeat(32), '2'.repeat(32)]);
    expect(v.evidenceSpanKeys).toEqual([
      { traceId: '1'.repeat(32), spanId: '1'.repeat(16) },
      { traceId: '2'.repeat(32), spanId: '2'.repeat(16) },
    ]);
    expect(v.closedAt).toBeUndefined();

    // Both slow spans age out of the Lookback.
    h.setClock(1_010_000 + LOOKBACK + 10_000);
    const t3 = 1_010_000 + LOOKBACK;
    h.runner.evaluateNow('a');
    const closed = inner.violations('a');
    expect(closed).toHaveLength(1);
    expect(closed[0].closedAt).toBe(t3);
    expect(inner.openViolation('a')).toBeUndefined();
    expect(inner.history('a').map((r) => r.status)).toEqual(['violation', 'violation', 'pass']);
  });

  it('a sequence trigger that started before Hunt_Start opens no Violation after a restart (7.14)', () => {
    const huntStart = 1_000_000;
    const h = setup(huntStart, huntStart);
    h.runner.setChecks([sequence]);
    // An order stored by the previous run whose email span never reached the store.
    h.store.insertSpans([span('1', 'order.placed', huntStart + 200, 1_000)]);
    h.setClock(huntStart + 200 + 5_000 + SETTLE + 1_000);
    h.runner.evaluateNow('sequence-1');
    expect(inner.history('sequence-1').map((r) => r.status)).toEqual(['pass']);
    expect(inner.violations('sequence-1')).toEqual([]);
  });

  it('a sequence trigger that started at or after Hunt_Start with no response still opens a Violation (7.14)', () => {
    const huntStart = 1_000_000;
    const h = setup(huntStart, huntStart);
    h.runner.setChecks([sequence]);
    h.store.insertSpans([span('2', 'order.placed', huntStart + 1_000, 1_000)]);
    h.setClock(huntStart + 1_000 + 5_000 + SETTLE + 1_000);
    h.runner.evaluateNow('sequence-1');
    const [v] = inner.violations('sequence-1');
    expect(v.evidenceTraceIds).toEqual(['2'.repeat(32)]);
    expect(v.closedAt).toBeUndefined();
  });

  it('prunes every 10 minutes with the retention raised to settle + lookback + longest window (6.4, 6.5)', () => {
    inner = openHuntStore(':memory:');
    const spy = spyStore(inner);
    const timers = fakeTimers();
    const runner = createRunner({
      store: spy.store,
      now: () => 5_000_000,
      settleMs: SETTLE,
      lookbackMs: LOOKBACK,
      retentionMs: 1_000,
      schedule: () => {},
      timers,
      log: capturingLog(),
    });
    runner.setChecks([latency('a', 'checkout'), sequence]);
    runner.start();
    const prune = timers.intervals.find((i) => i.ms === 600_000);
    expect(prune).toBeDefined();
    expect(spy.pruned).toHaveLength(0);
    prune!.fn();
    expect(spy.pruned).toEqual([{ now: 5_000_000, retentionMs: SETTLE + LOOKBACK + 5_000 }]);
    runner.stop();
    expect(timers.intervals.every((i) => i.cleared)).toBe(true);
  });

  it('logs a throwing evaluation with its check id and still records the next check (7.6)', () => {
    const h = setup();
    h.runner.setChecks([latency('bad', 'checkout'), latency('good', 'checkout')]);
    h.failOpenViolationFor.add('bad');
    h.runner.spansStored(new Set(['checkout']));
    h.drain();
    expect(h.log.errors).toEqual(['check bad: disk on fire']);
    expect(inner.history('bad')).toEqual([]);
    expect(inner.history('good').map((r) => r.status)).toEqual(['pass']);
  });
});
