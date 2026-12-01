import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SCHEMA_DDL, SCHEMA_VERSION, SITE_EVENTS_DDL } from '../../src/store/schema.js';
import { openHuntStore } from '../../src/store/store.js';

type Row = Record<string, unknown>;

const T1 = 'a'.repeat(32);
const S1 = '1'.repeat(16);

// The version-2 DDL is the current DDL without site_events; version 1 also lacks the closed_seq column.
const V2_DDL = SCHEMA_DDL.replace(SITE_EVENTS_DDL, '');
const V1_DDL = V2_DDL.replace(',\n  closed_seq INTEGER', '');

function readSchemaVersion(db: DatabaseSync): string {
  return (db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as Row).value as string;
}

function hasSiteEvents(db: DatabaseSync): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'site_events'").get() !== undefined;
}

function hasClosedSeq(db: DatabaseSync): boolean {
  return (db.prepare('PRAGMA table_info(violations)').all() as Row[]).some((c) => c.name === 'closed_seq');
}

describe('store schema version 3', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'spechunter-migration-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('migrates a version-1 file: backfills closed_seq, adds site_events, sets version 3 and keeps every row (4.18)', () => {
    expect(V1_DDL).not.toBe(V2_DDL);
    expect(V2_DDL).not.toBe(SCHEMA_DDL);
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
      expect(readSchemaVersion(db)).toBe('3');
      expect(hasClosedSeq(db)).toBe(true);
      expect(hasSiteEvents(db)).toBe(true);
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

  it('migrates a version-2 file: adds site_events, sets version 3 and keeps every row (interface 6.8)', () => {
    const path = join(dir, 'v2.db');
    const v2 = new DatabaseSync(path);
    v2.exec(V2_DDL);
    v2.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '2')").run();
    v2.prepare(
      `INSERT INTO spans (trace_id, span_id, span_name, start_time, end_time, parent_span_id, status, attributes)
       VALUES (?, ?, 'GET /', 10, 20, NULL, NULL, '{}')`,
    ).run(T1, S1);
    v2.prepare("INSERT INTO checks (id, serialized) VALUES ('c1', '{}')").run();
    const insert = v2.prepare(
      'INSERT INTO violations (id, check_id, opened_at, closed_at, reason, closed_seq) VALUES (?, ?, ?, ?, ?, ?)',
    );
    insert.run(1, 'c1', 1000, 2000, 'closed', 1);
    insert.run(2, 'c1', 3000, null, 'open', null);
    v2.prepare('INSERT INTO violation_traces (violation_id, trace_id) VALUES (?, ?)').run(2, T1);
    v2.prepare('INSERT INTO violation_spans (violation_id, trace_id, span_id) VALUES (?, ?, ?)').run(2, T1, S1);
    v2.prepare('INSERT INTO check_results (check_id, evaluation_time, status) VALUES (?, ?, ?)').run('c1', 3000, 'violation');
    expect(hasSiteEvents(v2)).toBe(false);
    const tables = ['spans', 'checks', 'check_results', 'violations', 'violation_traces', 'violation_spans'];
    const dump = (db: DatabaseSync) =>
      tables.map((t) => db.prepare(`SELECT * FROM ${t} ORDER BY 1, 2`).all());
    const before = dump(v2);
    v2.close();

    openHuntStore(path).close();

    const db = new DatabaseSync(path);
    try {
      expect(readSchemaVersion(db)).toBe('3');
      expect(hasSiteEvents(db)).toBe(true);
      expect(dump(db)).toEqual(before);
      expect(db.prepare('SELECT COUNT(*) AS n FROM site_events').get()).toEqual({ n: 0 });
    } finally {
      db.close();
    }

    const reopened = openHuntStore(path);
    try {
      reopened.recordSiteEvent('fault-on', 5000, { faultName: 'payment-failure' });
      expect(reopened.reader.recentSiteEvents(10)).toEqual([
        { id: 1, kind: 'fault-on', at: 5000, data: { faultName: 'payment-failure' } },
      ]);
    } finally {
      reopened.close();
    }
  });

  it('creates a fresh database at version 3 with the closed_seq column and site_events', () => {
    const path = join(dir, 'fresh.db');
    openHuntStore(path).close();
    const db = new DatabaseSync(path);
    try {
      expect(SCHEMA_VERSION).toBe(3);
      expect(readSchemaVersion(db)).toBe('3');
      expect(hasClosedSeq(db)).toBe(true);
      expect(hasSiteEvents(db)).toBe(true);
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
