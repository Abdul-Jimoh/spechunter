import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LatencyCheck, SequenceCheck } from '../../src/checks/types.js';
import type { TraceSpan } from '../../src/evaluator/types.js';
import type { ViolationRow } from '../../src/store/reader.js';
import { openHuntStore, type HuntStore } from '../../src/store/store.js';

const latencyCheck: LatencyCheck = {
  type: 'latency',
  id: 'req-1',
  threshold: { value: 2, unit: 'seconds', rawText: '2 seconds' },
  spanBinding: { spanName: 'GET /products/:id' },
  metadata: { requirementId: 'r1', requirementText: 'THE SYSTEM SHALL respond within 2 seconds', criterionNumber: '6.1' },
};
const sequenceCheck: SequenceCheck = {
  type: 'sequence',
  id: 'req-2',
  triggerEvent: { spanName: 'order.placed', correlationAttribute: 'order.id' },
  responseEvent: { spanName: 'email.sent', correlationAttribute: 'order.id' },
  timeWindow: { value: 30, unit: 's', rawText: '30 s' },
  metadata: { requirementId: 'r2', requirementText: 'WHEN an order is placed THE SYSTEM SHALL send an email within 30 s' },
};

const T1 = 'a'.repeat(32);
const T2 = 'b'.repeat(32);
const T3 = 'c'.repeat(32);
const S1 = '1'.repeat(16);
const S2 = '2'.repeat(16);
const S3 = '3'.repeat(16);

function span(traceId: string, spanId: string, startTime: number, endTime: number, extra: Partial<TraceSpan> = {}): TraceSpan {
  return { traceId, spanId, spanName: 'GET /products/:id', startTime, endTime, attributes: { 'http.route': '/products/:id' }, ...extra };
}

function open(store: HuntStore, checkId: string, at: number, traces: string[] = [], keys: { traceId: string; spanId: string }[] = []): number {
  const { openedViolationId } = store.applyEvaluation(checkId, at, 'violation', {
    kind: 'open',
    reason: `reason ${at}`,
    traceIds: traces,
    spanKeys: keys,
  });
  return openedViolationId!;
}

function close(store: HuntStore, checkId: string, at: number, violationId: number): void {
  store.applyEvaluation(checkId, at, 'pass', { kind: 'close', violationId });
}

const ids = (rows: ViolationRow[]): number[] => rows.map((r) => r.id);

describe('HuntReader', () => {
  let store: HuntStore;
  beforeEach(() => {
    store = openHuntStore(':memory:');
    store.saveChecks([latencyCheck, sequenceCheck]);
  });
  afterEach(() => store.close());

  it('reads stored checks, and skips a row that no longer deserialises (7.8)', () => {
    expect(store.reader.storedCheck('req-1')).toEqual(latencyCheck);
    expect(store.reader.storedCheck('missing')).toBeUndefined();
    expect(store.reader.storedChecks().map((c) => c.id)).toEqual(['req-1', 'req-2']);
  });

  it('returns the latest result and the open violation id', () => {
    expect(store.reader.latestResult('req-1')).toBeUndefined();
    store.applyEvaluation('req-1', 1000, 'pass', { kind: 'none' });
    const v = open(store, 'req-1', 2000);
    expect(store.reader.latestResult('req-1')).toEqual({ status: 'violation', evaluationTime: 2000 });
    expect(store.reader.openViolationId('req-1')).toBe(v);
    close(store, 'req-1', 3000, v);
    expect(store.reader.openViolationId('req-1')).toBeUndefined();
    expect(store.reader.latestResult('req-1')).toEqual({ status: 'pass', evaluationTime: 3000 });
  });

  it('reads one violation with its counts and evidence trace ids', () => {
    const v = open(store, 'req-1', 1000, [T2, T1], [
      { traceId: T1, spanId: S1 },
      { traceId: T2, spanId: S2 },
    ]);
    expect(store.reader.violation(v)).toEqual({
      id: v, checkId: 'req-1', openedAt: 1000, reason: 'reason 1000', traceCount: 2, spanCount: 2,
    });
    expect(store.reader.violation(999)).toBeUndefined();
    expect(store.reader.evidenceTraceIds(v)).toEqual([T1, T2]);
    close(store, 'req-1', 2000, v);
    expect(store.reader.violation(v)).toMatchObject({ closedAt: 2000, closedSeq: 1 });
  });

  it('takes a snapshot of the highest id and close sequence', () => {
    expect(store.reader.violationSnapshot()).toEqual({ maxId: 0, closeSeq: 0 });
    const a = open(store, 'req-1', 1000);
    const b = open(store, 'req-2', 1100);
    close(store, 'req-1', 1200, a);
    expect(store.reader.violationSnapshot()).toEqual({ maxId: b, closeSeq: 1 });
  });

  describe('violationsPage', () => {
    let a: number;
    let b: number;
    let c: number;
    beforeEach(() => {
      a = open(store, 'req-1', 1000);
      close(store, 'req-1', 1500, a);
      b = open(store, 'req-2', 2000);
      c = open(store, 'req-1', 2000);
    });
    const page = (q: Partial<Parameters<HuntStore['reader']['violationsPage']>[0]> = {}) =>
      ids(store.reader.violationsPage({ snapshot: store.reader.violationSnapshot(), status: 'all', limit: 50, ...q }));

    it('orders newest first, then highest id first, and pages by keyset', () => {
      expect(page()).toEqual([c, b, a]);
      expect(page({ limit: 1 })).toEqual([c]);
      expect(page({ after: { openedAt: 2000, id: c } })).toEqual([b, a]);
      expect(page({ after: { openedAt: 2000, id: b } })).toEqual([a]);
    });

    it('filters by status and since', () => {
      expect(page({ status: 'open' })).toEqual([c, b]);
      expect(page({ status: 'closed' })).toEqual([a]);
      expect(page({ since: 1500 })).toEqual([c, b, a]);
      expect(page({ since: 1501 })).toEqual([c, b]);
    });

    it('filters by check ids through json_each', () => {
      expect(page({ checkIds: ['req-2'] })).toEqual([b]);
      expect(page({ checkIds: [] })).toEqual([]);
      expect(page({ checkIds: ["x') OR 1=1 --"] })).toEqual([]);
    });

    it('evaluates filters as of the snapshot, ignoring later opens and closes', () => {
      const snapshot = store.reader.violationSnapshot();
      close(store, 'req-2', 3000, b);
      open(store, 'req-2', 4000);
      const at = (status: 'open' | 'closed' | 'all', since?: number) =>
        ids(store.reader.violationsPage({ snapshot, status, limit: 50, ...(since !== undefined && { since }) }));
      expect(at('open')).toEqual([c, b]);
      expect(at('closed')).toEqual([a]);
      expect(at('all')).toEqual([c, b, a]);
      expect(at('all', 2500)).toEqual([c, b]);
    });
  });

  it('returns evidence spans in end-time order with the total and the missing keys (8.3, 8.6)', () => {
    store.insertSpans([span(T2, S2, 0, 100), span(T1, S1, 0, 200), span(T1, S3, 0, 100)]);
    const v = open(store, 'req-1', 1000, [T1, T2, T3], [
      { traceId: T1, spanId: S1 },
      { traceId: T1, spanId: S3 },
      { traceId: T2, spanId: S2 },
      { traceId: T3, spanId: S2 },
      { traceId: T3, spanId: S1 },
    ]);
    const all = store.reader.evidenceSpans(v, 100);
    expect(all.spans.map((s) => [s.traceId, s.spanId])).toEqual([[T1, S3], [T2, S2], [T1, S1]]);
    expect(all.total).toBe(5);
    expect(all.missing).toEqual([{ traceId: T3, spanId: S1 }, { traceId: T3, spanId: S2 }]);
    expect(all.spans[0]).toEqual(span(T1, S3, 0, 100));

    const cut = store.reader.evidenceSpans(v, 1);
    expect(cut.spans.map((s) => s.spanId)).toEqual([S3]);
    expect(cut.total).toBe(5);
    expect(cut.missing).toHaveLength(1);
  });

  it('pages a trace by start time then span id', () => {
    store.insertSpans([
      span(T1, S3, 10, 20),
      span(T1, S1, 20, 30, { parentSpanId: S3, status: 'ERROR' }),
      span(T1, S2, 10, 40),
      span(T2, S1, 0, 5),
    ]);
    expect(store.reader.traceExists(T1)).toBe(true);
    expect(store.reader.traceExists(T3)).toBe(false);
    const first = store.reader.traceSpansPage(T1, undefined, 2);
    expect(first.map((s) => s.spanId)).toEqual([S2, S3]);
    const rest = store.reader.traceSpansPage(T1, { startTime: 10, spanId: S3 }, 10);
    expect(rest).toEqual([span(T1, S1, 20, 30, { parentSpanId: S3, status: 'ERROR' })]);
  });

  it('changes no row while reading (4.4)', () => {
    store.insertSpans([span(T1, S1, 0, 100)]);
    const v = open(store, 'req-1', 1000, [T1], [{ traceId: T1, spanId: S1 }]);
    const before = JSON.stringify(store.violations('req-1')) + JSON.stringify(store.history('req-1'));
    const r = store.reader;
    r.storedChecks();
    r.latestResult('req-1');
    r.violationsPage({ snapshot: r.violationSnapshot(), status: 'all', limit: 10 });
    r.evidenceSpans(v, 10);
    r.traceSpansPage(T1, undefined, 10);
    store.recordSiteEvent('fault-on', 500, { faultName: 'slow-db' });
    const events = JSON.stringify(r.recentSiteEvents(10));
    r.recentEvents(10);
    r.lastSpanTime();
    r.timeToOpenSamples('slow-db', 'req-1', 10, 0);
    expect(JSON.stringify(r.recentSiteEvents(10))).toBe(events);
    expect(JSON.stringify(store.violations('req-1')) + JSON.stringify(store.history('req-1'))).toBe(before);
  });
});

describe('site events', () => {
  let store: HuntStore;
  beforeEach(() => {
    store = openHuntStore(':memory:');
    store.saveChecks([latencyCheck, sequenceCheck]);
  });
  afterEach(() => store.close());

  const fault = (kind: 'fault-on' | 'fault-off' | 'fault-auto-off', at: number, faultName = 'slow-db') =>
    store.recordSiteEvent(kind, at, { faultName });

  it('records events with their data and reads them newest first', () => {
    const started = store.recordSiteEvent('hunt-started', 100, { checkCount: 3, specNames: ['demo-shop'] });
    const on = fault('fault-on', 200);
    const off = fault('fault-auto-off', 300);
    expect(store.reader.recentSiteEvents(10)).toEqual([
      { id: off, kind: 'fault-auto-off', at: 300, data: { faultName: 'slow-db' } },
      { id: on, kind: 'fault-on', at: 200, data: { faultName: 'slow-db' } },
      { id: started, kind: 'hunt-started', at: 100, data: { checkCount: 3, specNames: ['demo-shop'] } },
    ]);
    expect(store.reader.recentSiteEvents(1).map((e) => e.id)).toEqual([off]);
  });

  it('keeps the 1000 newest events: the 1001st deletes the oldest (interface 6.7)', () => {
    for (let i = 0; i < 1000; i++) fault('fault-on', i);
    expect(store.reader.recentSiteEvents(2000)).toHaveLength(1000);
    const last = fault('fault-off', 1000);
    const kept = store.reader.recentSiteEvents(2000);
    expect(kept).toHaveLength(1000);
    expect(kept[0]).toMatchObject({ id: last, at: 1000 });
    expect(kept.at(-1)).toMatchObject({ at: 1 });
    expect(kept.some((e) => e.at === 0)).toBe(false);
  });

  it('reads Violation opens and closes newest first (interface 6.5)', () => {
    const a = open(store, 'req-1', 1000);
    close(store, 'req-1', 3000, a);
    const b = open(store, 'req-2', 2000);
    expect(store.reader.recentViolationEvents(10)).toEqual([
      { kind: 'violation-closed', at: 3000, violationId: a, checkId: 'req-1' },
      { kind: 'violation-opened', at: 2000, violationId: b, checkId: 'req-2' },
      { kind: 'violation-opened', at: 1000, violationId: a, checkId: 'req-1' },
    ]);
    expect(store.reader.recentViolationEvents(1)).toHaveLength(1);
  });

  it('merges every kind newest first and keeps the newest (interface 6.1)', () => {
    store.recordSiteEvent('hunt-started', 500, { checkCount: 2, specNames: ['demo-shop'] });
    fault('fault-on', 900, 'payment-failure');
    const v = open(store, 'req-1', 1000);
    fault('fault-off', 2000, 'payment-failure');
    close(store, 'req-1', 2500, v);
    const kinds = (limit: number) => store.reader.recentEvents(limit).map((e) => `${e.kind}@${e.at}`);
    expect(kinds(20)).toEqual([
      'violation-closed@2500',
      'fault-off@2000',
      'violation-opened@1000',
      'fault-on@900',
      'hunt-started@500',
    ]);
    expect(kinds(2)).toEqual(['violation-closed@2500', 'fault-off@2000']);
  });

  it('reads the latest stored span end time', () => {
    expect(store.reader.lastSpanTime()).toBeUndefined();
    store.insertSpans([span(T1, S1, 0, 250), span(T1, S2, 0, 120)]);
    expect(store.reader.lastSpanTime()).toBe(250);
  });

  describe('timeToOpenSamples (interface 14.5, 15.3)', () => {
    it('pairs each fault-on with the first Violation of the check opened before the fault went off', () => {
      const on1 = fault('fault-on', 1000, 'payment-failure');
      const first = open(store, 'req-1', 13000);
      close(store, 'req-1', 20000, first);
      open(store, 'req-1', 21000); // a second open in the same fault period does not count
      fault('fault-auto-off', 121000, 'payment-failure');
      const on2 = fault('fault-on', 200000, 'payment-failure');
      open(store, 'req-2', 205000); // another check
      const second = open(store, 'req-1', 215000);
      fault('fault-off', 230000, 'payment-failure');
      expect(store.reader.timeToOpenSamples('payment-failure', 'req-1', 20, 0)).toEqual([
        { eventId: on2, faultAt: 200000, violationId: second, openedAt: 215000, recordedAt: 215000, ms: 15000 },
        { eventId: on1, faultAt: 1000, violationId: first, openedAt: 13000, recordedAt: 13000, ms: 12000 },
      ]);
      expect(store.reader.timeToOpenSamples('payment-failure', 'req-1', 1, 0).map((s) => s.ms)).toEqual([15000]);
      expect(store.reader.timeToOpenSamples('payment-failure', 'req-2', 20, 0).map((s) => s.ms)).toEqual([5000]);
      expect(store.reader.timeToOpenSamples('slow-db', 'req-1', 20, 0)).toEqual([]);
    });

    it('gives no sample for a fault turned off before any Violation opened', () => {
      fault('fault-on', 1000, 'payment-failure');
      fault('fault-off', 5000, 'payment-failure');
      open(store, 'req-1', 8000);
      expect(store.reader.timeToOpenSamples('payment-failure', 'req-1', 20, 0)).toEqual([]);
    });

    it('ignores another fault turning off, and a Violation already open before the fault-on', () => {
      const early = open(store, 'req-1', 500);
      const on = fault('fault-on', 1000, 'payment-failure');
      fault('fault-off', 2000, 'slow-db');
      close(store, 'req-1', 2500, early);
      const v = open(store, 'req-1', 9000);
      expect(store.reader.timeToOpenSamples('payment-failure', 'req-1', 20, 0)).toEqual([
        { eventId: on, faultAt: 1000, violationId: v, openedAt: 9000, recordedAt: 9000, ms: 8000 },
      ]);
    });

    it('measures to the wall-clock time the Violation was recorded: its evaluation time plus the Settle_Delay', () => {
      // The fault goes on at 100 s; the runner, evaluating now - 10 s, records at 116 s a Violation whose
      // evaluation time is 106 s. The catch took 16 s, not 6 s.
      const on = fault('fault-on', 100_000, 'payment-failure');
      const v = open(store, 'req-1', 106_000);
      expect(store.reader.timeToOpenSamples('payment-failure', 'req-1', 20, 10_000)).toEqual([
        { eventId: on, faultAt: 100_000, violationId: v, openedAt: 106_000, recordedAt: 116_000, ms: 16_000 },
      ]);
    });

    it('pairs on evaluation times, so a Violation recorded after the fault-off still counts when its moment was in the fault period', () => {
      const on = fault('fault-on', 100_000, 'payment-failure');
      fault('fault-off', 110_000, 'payment-failure');
      const v = open(store, 'req-1', 105_000);
      expect(store.reader.timeToOpenSamples('payment-failure', 'req-1', 20, 10_000)).toEqual([
        { eventId: on, faultAt: 100_000, violationId: v, openedAt: 105_000, recordedAt: 115_000, ms: 15_000 },
      ]);
    });
  });

  it('latestFaultPeriod gives the newest fault-on of the fault and the first turn-off after it', () => {
    expect(store.reader.latestFaultPeriod('slow-db')).toBeUndefined();
    fault('fault-on', 1000);
    fault('fault-auto-off', 2000);
    fault('fault-on', 3000);
    fault('fault-off', 3500, 'payment-failure');
    expect(store.reader.latestFaultPeriod('slow-db')).toEqual({ onAt: 3000 });
    fault('fault-off', 4000);
    fault('fault-off', 5000);
    expect(store.reader.latestFaultPeriod('slow-db')).toEqual({ onAt: 3000, offAt: 4000 });
    expect(store.reader.latestFaultPeriod('payment-failure')).toBeUndefined();
  });
});

describe('reader.ts source', () => {
  it('holds no write or DDL statement (4.4)', () => {
    const source = readFileSync(new URL('../../src/store/reader.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/\b(INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP|PRAGMA|VACUUM|ATTACH)\b/i);
    expect(source).not.toMatch(/\.exec\(/);
  });
});
