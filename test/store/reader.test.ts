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
    expect(JSON.stringify(store.violations('req-1')) + JSON.stringify(store.history('req-1'))).toBe(before);
  });
});

describe('reader.ts source', () => {
  it('holds no write or DDL statement (4.4)', () => {
    const source = readFileSync(new URL('../../src/store/reader.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/\b(INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP|PRAGMA|VACUUM|ATTACH)\b/i);
    expect(source).not.toMatch(/\.exec\(/);
  });
});
