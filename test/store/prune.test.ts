import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TraceSpan } from '../../src/evaluator/types.js';
import { SCHEMA_DDL } from '../../src/store/schema.js';
import { EVIDENCE_KEEP_COUNT, openHuntStore, type HuntStore } from '../../src/store/store.js';

const NOW = 10_000_000;
const OLD = NOW - 60_000;

function traceId(n: number): string {
  return n.toString(16).padStart(32, '0');
}

function span(trace: number, n: number, endTime: number, attributes: TraceSpan['attributes'] = {}): TraceSpan {
  return {
    traceId: traceId(trace),
    spanId: n.toString(16).padStart(16, '0'),
    spanName: 'payment.charge',
    startTime: endTime - 5,
    endTime,
    attributes,
    status: 'OK',
  };
}

/** Opens a Violation citing one span of `trace`, then closes it unless `open`. */
function violationOn(store: HuntStore, checkId: string, trace: number, at: number, open = false): void {
  store.applyEvaluation(checkId, at, 'violation', {
    kind: 'open',
    reason: 'r',
    traceIds: [traceId(trace)],
    spanKeys: [{ traceId: traceId(trace), spanId: (trace * 10).toString(16).padStart(16, '0') }],
  });
  if (open) return;
  const id = store.openViolation(checkId)!.id;
  store.applyEvaluation(checkId, at + 1, 'pass', { kind: 'close', violationId: id });
}

function pragma(path: string, name: string): number {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return Number(Object.values(db.prepare(`PRAGMA ${name}`).get() as Record<string, unknown>)[0]);
  } finally {
    db.close();
  }
}

let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hunt-prune-'));
  path = join(dir, 'hunt.db');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('prune and evidence (telemetry-hunt 6.1, 8.4)', () => {
  it('keeps every span of an evidence trace, cited or not, and deletes every other old span', () => {
    const store = openHuntStore(path);
    try {
      // Trace 1 is evidence: span 10 is cited, span 11 is in the same trace but not cited.
      store.insertSpans([span(1, 10, OLD), span(1, 11, OLD + 1), span(2, 20, OLD), span(3, 30, OLD), span(4, 40, NOW)]);
      violationOn(store, 'c', 1, OLD + 10);
      const counts = store.prune(NOW, 1_000);
      expect(counts).toMatchObject({ spans: 2 });
      const left = store.spansByEndTime({ from: -Infinity, to: Infinity, fromInclusive: true, toInclusive: true });
      expect(left.map((s) => s.spanId)).toEqual([10, 11, 40].map((n) => n.toString(16).padStart(16, '0')));
      expect(store.reader.evidenceSpans(1, 10)).toMatchObject({ total: 1, missing: [] });
      expect(store.reader.traceSpanCount(traceId(1))).toBe(2);
    } finally {
      store.close();
    }
  });

  it(`keeps the evidence of Open_Violations and of the ${EVIDENCE_KEEP_COUNT} newest Violations only`, () => {
    const store = openHuntStore(path);
    try {
      // Trace 1: an Open_Violation, opened first, so it is the oldest Violation.
      store.insertSpans([span(1, 10, OLD)]);
      violationOn(store, 'open-check', 1, OLD, true);
      // Traces 2 ... EVIDENCE_KEEP_COUNT + 2: closed Violations, oldest first.
      const last = EVIDENCE_KEEP_COUNT + 2;
      for (let t = 2; t <= last; t++) {
        store.insertSpans([span(t, t * 10, OLD + t)]);
        violationOn(store, 'closed-check', t, OLD + t);
      }
      store.prune(NOW, 1_000);
      expect(store.reader.traceExists(traceId(1))).toBe(true);
      // Violations 2 and 3 are past the newest EVIDENCE_KEEP_COUNT, so their traces are pruned.
      expect(store.reader.traceExists(traceId(2))).toBe(false);
      expect(store.reader.traceExists(traceId(3))).toBe(true);
      expect(store.reader.traceExists(traceId(last))).toBe(true);
      // The Violation row itself stays (6.3); its pruned evidence shows as missing.
      expect(store.reader.violation(2)).toMatchObject({ id: 2, traceCount: 1, spanCount: 1 });
      expect(store.reader.evidenceSpans(2, 10)).toMatchObject({ spans: [], total: 1 });
      expect(store.reader.evidenceSpans(2, 10).missing).toHaveLength(1);
    } finally {
      store.close();
    }
  });
});

describe('prune reclaims space (telemetry-hunt 6.6, 6.7)', () => {
  const bulk = (from: number, count: number, endTime: number): TraceSpan[] =>
    Array.from({ length: count }, (_, i) => span(from + i, from + i, endTime, { pad: 'x'.repeat(400) }));

  it('creates new files with incremental auto-vacuum, and a prune shrinks the file and truncates the WAL', () => {
    const store = openHuntStore(path);
    try {
      expect(pragma(path, 'auto_vacuum')).toBe(2);
      store.insertSpans(bulk(1, 5_000, OLD));
      store.insertSpans(bulk(100_000, 100, NOW));
      store.prune(NOW, NOW); // deletes nothing; its checkpoint moves every page into the file before measuring
      const before = statSync(path).size;
      const counts = store.prune(NOW, 1_000);
      expect(counts).toEqual({ spans: 5_000, results: 0, vacuum: 'incremental' });
      expect(statSync(path).size).toBeLessThan(before / 4);
      expect(statSync(`${path}-wal`).size).toBe(0);
      expect(pragma(path, 'freelist_count')).toBe(0);
    } finally {
      store.close();
    }
  });

  it('switches a file made without auto-vacuum with one VACUUM at its first prune, then prunes incrementally', () => {
    const legacy = new DatabaseSync(path);
    legacy.exec('PRAGMA journal_mode = WAL');
    legacy.exec(SCHEMA_DDL);
    legacy.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '3')").run();
    legacy.close();
    expect(pragma(path, 'auto_vacuum')).toBe(0);

    const store = openHuntStore(path);
    try {
      expect(pragma(path, 'auto_vacuum')).toBe(0);
      store.insertSpans(bulk(1, 5_000, OLD));
      store.insertSpans(bulk(100_000, 100, NOW));
      const first = store.prune(NOW, 1_000);
      expect(first).toEqual({ spans: 5_000, results: 0, vacuum: 'full' });
      expect(pragma(path, 'auto_vacuum')).toBe(2);
      expect(pragma(path, 'freelist_count')).toBe(0);
      expect(store.spansByEndTime({ from: -Infinity, to: Infinity, fromInclusive: true, toInclusive: true })).toHaveLength(100);
      expect(store.prune(NOW, 1_000).vacuum).toBe('incremental');
    } finally {
      store.close();
    }
  });
});
