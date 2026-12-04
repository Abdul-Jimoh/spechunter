import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deserializeCheck } from '../../src/checks/serializer.js';
import type { CompiledCheck, LatencyCheck, SequenceCheck } from '../../src/checks/types.js';
import type { TraceSpan } from '../../src/evaluator/types.js';
import { defaultDbPath, openHuntStore, type HuntStore } from '../../src/store/store.js';

const latencyCheck: LatencyCheck = {
  type: 'latency',
  id: 'checkout-latency',
  threshold: { value: 2, unit: 'seconds', rawText: '2 seconds' },
  spanBinding: { spanName: 'POST /checkout' },
  metadata: { requirementId: 'r1', requirementText: 'THE SYSTEM SHALL respond within 2 seconds' },
};

const sequenceCheck: SequenceCheck = {
  type: 'sequence',
  id: 'order-email',
  triggerEvent: { spanName: 'order.placed', correlationAttribute: 'order.id' },
  responseEvent: { spanName: 'email.sent', correlationAttribute: 'order.id' },
  timeWindow: { value: 30, unit: 's', rawText: '30 s' },
  metadata: { requirementId: 'r2', requirementText: 'WHEN an order is placed THE SYSTEM SHALL send an email within 30 s' },
};

function span(traceId: string, spanId: string, endTime: number, extra: Partial<TraceSpan> = {}): TraceSpan {
  return {
    traceId,
    spanId,
    spanName: 'POST /checkout',
    startTime: endTime - 10,
    endTime,
    attributes: { 'http.status_code': 200 },
    status: 'OK',
    ...extra,
  };
}

const T1 = 'a'.repeat(32);
const T2 = 'b'.repeat(32);
const T3 = 'c'.repeat(32);
const S1 = '1'.repeat(16);
const S2 = '2'.repeat(16);
const S3 = '3'.repeat(16);

const everything = { from: -Infinity, to: Infinity, fromInclusive: true, toInclusive: true };

describe('defaultDbPath', () => {
  it('uses SPECHUNTER_DB_PATH when set (5.9)', () => {
    expect(defaultDbPath({ SPECHUNTER_DB_PATH: '/var/lib/hunt.db' })).toBe('/var/lib/hunt.db');
  });

  it('falls back to spechunter.db in the working directory when unset (5.10)', () => {
    expect(defaultDbPath({})).toBe('spechunter.db');
  });
});

describe('HuntStore in memory', () => {
  let store: HuntStore;

  beforeEach(() => {
    store = openHuntStore(':memory:');
  });

  afterEach(() => {
    store.close();
  });

  it('records one Check_Result per applyEvaluation (5.5)', () => {
    store.applyEvaluation(latencyCheck.id, 1000, 'pass', { kind: 'none' });
    expect(store.history(latencyCheck.id)).toEqual([
      { checkId: latencyCheck.id, evaluationTime: 1000, status: 'pass' },
    ]);
    store.applyEvaluation(latencyCheck.id, 2000, 'pass', { kind: 'none' });
    expect(store.history(latencyCheck.id)).toHaveLength(2);
    expect(store.history('other-check')).toEqual([]);
  });

  it('returns no status for a check with no result (5.6)', () => {
    expect(store.latestStatus(latencyCheck.id)).toBeUndefined();
  });

  it('returns the status with the latest Evaluation_Time, the last recorded on a tie (5.6)', () => {
    store.applyEvaluation(latencyCheck.id, 3000, 'pass', { kind: 'none' });
    store.applyEvaluation(latencyCheck.id, 1000, 'violation', { kind: 'none' });
    expect(store.latestStatus(latencyCheck.id)).toBe('pass');

    store.applyEvaluation(latencyCheck.id, 3000, 'violation', { kind: 'none' });
    expect(store.latestStatus(latencyCheck.id)).toBe('violation');
    store.applyEvaluation(latencyCheck.id, 3000, 'pass', { kind: 'none' });
    expect(store.latestStatus(latencyCheck.id)).toBe('pass');
  });

  it('returns history in ascending Evaluation_Time order (5.7)', () => {
    for (const [t, status] of [
      [5000, 'pass'],
      [1000, 'violation'],
      [3000, 'pass'],
      [2000.5, 'violation'],
    ] as const) {
      store.applyEvaluation(latencyCheck.id, t, status, { kind: 'none' });
    }
    expect(store.history(latencyCheck.id).map((r) => [r.evaluationTime, r.status])).toEqual([
      [1000, 'violation'],
      [2000.5, 'violation'],
      [3000, 'pass'],
      [5000, 'pass'],
    ]);
  });

  it('opens, extends and closes a violation and reads it back (5.8)', () => {
    store.applyEvaluation(latencyCheck.id, 1000, 'violation', {
      kind: 'open',
      reason: 'span took 2500 ms',
      traceIds: [T2, T1],
      spanKeys: [
        { traceId: T2, spanId: S2 },
        { traceId: T1, spanId: S1 },
      ],
    });
    const open = store.openViolation(latencyCheck.id);
    expect(open).toEqual({
      id: open!.id,
      checkId: latencyCheck.id,
      openedAt: 1000,
      reason: 'span took 2500 ms',
      evidenceTraceIds: [T1, T2],
      evidenceSpanKeys: [
        { traceId: T1, spanId: S1 },
        { traceId: T2, spanId: S2 },
      ],
    });
    expect(open).not.toHaveProperty('closedAt');

    store.applyEvaluation(latencyCheck.id, 2000, 'violation', {
      kind: 'extend',
      violationId: open!.id,
      reason: 'span took 3100 ms',
      traceIds: [T1, T3],
      spanKeys: [
        { traceId: T1, spanId: S1 },
        { traceId: T3, spanId: S3 },
      ],
    });
    const extended = store.openViolation(latencyCheck.id)!;
    expect(extended.evidenceTraceIds).toEqual([T1, T2, T3]);
    expect(extended.evidenceSpanKeys).toEqual([
      { traceId: T1, spanId: S1 },
      { traceId: T2, spanId: S2 },
      { traceId: T3, spanId: S3 },
    ]);
    expect(extended.reason).toBe('span took 2500 ms');
    expect(extended.openedAt).toBe(1000);
    // The opening reason stays; the Latest_Window is read beside it.
    expect(store.reader.violation(open!.id)).toMatchObject({
      reason: 'span took 2500 ms',
      latestReason: 'span took 3100 ms',
      latestAt: 2000,
    });

    store.applyEvaluation(latencyCheck.id, 3000, 'pass', { kind: 'close', violationId: open!.id });
    expect(store.openViolation(latencyCheck.id)).toBeUndefined();
    expect(store.violations(latencyCheck.id)).toEqual([
      {
        id: open!.id,
        checkId: latencyCheck.id,
        openedAt: 1000,
        closedAt: 3000,
        reason: 'span took 2500 ms',
        evidenceTraceIds: [T1, T2, T3],
        evidenceSpanKeys: [
          { traceId: T1, spanId: S1 },
          { traceId: T2, spanId: S2 },
          { traceId: T3, spanId: S3 },
        ],
      },
    ]);
    expect(store.history(latencyCheck.id).map((r) => r.status)).toEqual(['violation', 'violation', 'pass']);
  });

  it('returns violations in ascending opening order, separated by check', () => {
    const open = (t: number) =>
      store.applyEvaluation(latencyCheck.id, t, 'violation', {
        kind: 'open',
        reason: `at ${t}`,
        traceIds: [T1],
        spanKeys: [{ traceId: T1, spanId: S1 }],
      });
    open(1000);
    store.applyEvaluation(latencyCheck.id, 2000, 'pass', {
      kind: 'close',
      violationId: store.openViolation(latencyCheck.id)!.id,
    });
    open(5000);
    const list = store.violations(latencyCheck.id);
    expect(list.map((v) => [v.openedAt, v.closedAt, v.reason])).toEqual([
      [1000, 2000, 'at 1000'],
      [5000, undefined, 'at 5000'],
    ]);
    expect(store.violations(sequenceCheck.id)).toEqual([]);
  });

  it('stores a Late_Span and loads it back (5.12)', () => {
    store.insertSpans([span(T1, S1, 1_000_000)]);
    const late = span(T2, S2, 10, { parentSpanId: S1, status: 'ERROR', startTime: 5.25 });
    store.insertSpans([late]);
    expect(store.spansByEndTime({ from: 0, to: 10, fromInclusive: true, toInclusive: true })).toEqual([late]);
    expect(store.spansByEndTime(everything)).toEqual([late, span(T1, S1, 1_000_000)]);
  });
});

describe('HuntStore on disk', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'spechunter-store-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('saves each check serialized under its id and upserts on save (5.4)', () => {
    const path = join(dir, 'hunt.db');
    const store = openHuntStore(path);
    store.saveChecks([latencyCheck, sequenceCheck]);
    const changed: CompiledCheck = { ...latencyCheck, threshold: { value: 500, unit: 'ms', rawText: '500 ms' } };
    store.saveChecks([changed]);
    store.close();

    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const rows = db.prepare('SELECT id, serialized FROM checks ORDER BY id').all() as {
        id: string;
        serialized: string;
      }[];
      expect(rows.map((r) => r.id)).toEqual([latencyCheck.id, sequenceCheck.id]);
      const byId = new Map(rows.map((r) => [r.id, deserializeCheck(r.serialized)]));
      expect(byId.get(latencyCheck.id)).toEqual(changed);
      expect(byId.get(sequenceCheck.id)).toEqual(sequenceCheck);
    } finally {
      db.close();
    }
  });

  it('keeps spans, results and violations after reopening the file', () => {
    const path = join(dir, 'hunt.db');
    const { status: _omitted, ...noStatus } = span(T2, S2, 2000);
    const stored: TraceSpan[] = [span(T1, S1, 1000.125), noStatus];

    const first = openHuntStore(path);
    first.insertSpans(stored);
    first.applyEvaluation(latencyCheck.id, 2500, 'violation', {
      kind: 'open',
      reason: 'too slow',
      traceIds: [T1],
      spanKeys: [{ traceId: T1, spanId: S1 }],
    });
    first.close();

    const second = openHuntStore(path);
    try {
      expect(second.spansByEndTime(everything)).toEqual(stored);
      expect(second.latestStatus(latencyCheck.id)).toBe('violation');
      expect(second.history(latencyCheck.id)).toEqual([
        { checkId: latencyCheck.id, evaluationTime: 2500, status: 'violation' },
      ]);
      expect(second.openViolation(latencyCheck.id)).toMatchObject({
        openedAt: 2500,
        reason: 'too slow',
        evidenceTraceIds: [T1],
        evidenceSpanKeys: [{ traceId: T1, spanId: S1 }],
      });
    } finally {
      second.close();
    }
  });
});
