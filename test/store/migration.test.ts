import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SCHEMA_DDL, SCHEMA_VERSION } from '../../src/store/schema.js';
import { openHuntStore } from '../../src/store/store.js';

type Row = Record<string, unknown>;

const T1 = 'a'.repeat(32);
const S1 = '1'.repeat(16);

// The version-1 DDL is the current DDL without the closed_seq column.
const V1_DDL = SCHEMA_DDL.replace(',\n  closed_seq INTEGER', '');

function readSchemaVersion(db: DatabaseSync): string {
  return (db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as Row).value as string;
}

function hasClosedSeq(db: DatabaseSync): boolean {
  return (db.prepare('PRAGMA table_info(violations)').all() as Row[]).some((c) => c.name === 'closed_seq');
}

describe('store schema version 2', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'spechunter-migration-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('migrates a version-1 file: backfills closed_seq, sets version 2 and keeps every row (4.18)', () => {
    expect(V1_DDL).not.toBe(SCHEMA_DDL);
    const path = join(dir, 'v1.db');
    const v1 = new DatabaseSync(path);
    v1.exec(V1_DDL);
    v1.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '1')").run();
    const insert = v1.prepare('INSERT INTO violations (id, check_id, opened_at, closed_at, reason) VALUES (?, ?, ?, ?, ?)');
    insert.run(1, 'c1', 1000, 2000, 'first');
    insert.run(2, 'c1', 3000, null, 'still open');
    insert.run(3, 'c2', 1500, 2500, 'second');
    v1.prepare('INSERT INTO violation_traces (violation_id, trace_id) VALUES (?, ?)').run(2, T1);
    v1.prepare('INSERT INTO violation_spans (violation_id, trace_id, span_id) VALUES (?, ?, ?)').run(2, T1, S1);
    v1.prepare('INSERT INTO check_results (check_id, evaluation_time, status) VALUES (?, ?, ?)').run('c1', 3000, 'violation');
    expect(hasClosedSeq(v1)).toBe(false);
    v1.close();

    openHuntStore(path).close();

    const db = new DatabaseSync(path);
    try {
      expect(readSchemaVersion(db)).toBe('2');
      expect(hasClosedSeq(db)).toBe(true);
      expect(db.prepare('SELECT id, check_id, opened_at, closed_at, reason, closed_seq FROM violations ORDER BY id').all()).toEqual([
        { id: 1, check_id: 'c1', opened_at: 1000, closed_at: 2000, reason: 'first', closed_seq: 1 },
        { id: 2, check_id: 'c1', opened_at: 3000, closed_at: null, reason: 'still open', closed_seq: null },
        { id: 3, check_id: 'c2', opened_at: 1500, closed_at: 2500, reason: 'second', closed_seq: 3 },
      ]);
      expect(db.prepare('SELECT COUNT(*) AS n FROM violation_traces').get()).toEqual({ n: 1 });
      expect(db.prepare('SELECT COUNT(*) AS n FROM violation_spans').get()).toEqual({ n: 1 });
      expect(db.prepare('SELECT COUNT(*) AS n FROM check_results').get()).toEqual({ n: 1 });
    } finally {
      db.close();
    }

    const reopened = openHuntStore(path);
    try {
      expect(reopened.openViolation('c1')).toMatchObject({
        id: 2,
        reason: 'still open',
        evidenceTraceIds: [T1],
        evidenceSpanKeys: [{ traceId: T1, spanId: S1 }],
      });
      // A close after migration orders after every backfilled close.
      reopened.applyEvaluation('c1', 4000, 'pass', { kind: 'close', violationId: 2 });
    } finally {
      reopened.close();
    }
    const after = new DatabaseSync(path);
    try {
      expect((after.prepare('SELECT closed_seq FROM violations WHERE id = 2').get() as Row).closed_seq).toBe(4);
    } finally {
      after.close();
    }
  });

  it('creates a fresh database at version 2 with the closed_seq column', () => {
    const path = join(dir, 'fresh.db');
    openHuntStore(path).close();
    const db = new DatabaseSync(path);
    try {
      expect(SCHEMA_VERSION).toBe(2);
      expect(readSchemaVersion(db)).toBe('2');
      expect(hasClosedSeq(db)).toBe(true);
    } finally {
      db.close();
    }
  });

  it('gives closes strictly increasing sequence numbers and reports opened ids', () => {
    const path = join(dir, 'seq.db');
    const store = openHuntStore(path);
    const opened: number[] = [];
    try {
      for (let i = 0; i < 4; i++) {
        const result = store.applyEvaluation(`c${i}`, 1000 + i, 'violation', {
          kind: 'open',
          reason: `r${i}`,
          traceIds: [],
          spanKeys: [],
        });
        expect(result.openedViolationId).toBeTypeOf('number');
        opened.push(result.openedViolationId!);
      }
      expect(store.applyEvaluation('c0', 2000, 'pass', { kind: 'none' })).toEqual({});
      // Close out of id order, so the sequence follows close order rather than ids.
      for (const [i, index] of [2, 0, 3, 1].entries()) {
        expect(store.applyEvaluation(`c${index}`, 3000 + i, 'pass', { kind: 'close', violationId: opened[index]! })).toEqual({});
      }
      // Closing an already-closed violation changes nothing.
      store.applyEvaluation('c2', 5000, 'pass', { kind: 'close', violationId: opened[2]! });
    } finally {
      store.close();
    }
    const db = new DatabaseSync(path);
    try {
      const rows = db.prepare('SELECT id, closed_seq FROM violations ORDER BY closed_seq').all() as Row[];
      expect(rows.map((r) => r.id)).toEqual([opened[2], opened[0], opened[3], opened[1]]);
      expect(rows.map((r) => r.closed_seq)).toEqual([1, 2, 3, 4]);
    } finally {
      db.close();
    }
  });
});
