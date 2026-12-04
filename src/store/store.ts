import { createRequire } from 'node:module';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { serializeCheck } from '../checks/serializer.js';
import type { CompiledCheck } from '../checks/types.js';
import type { TraceSpan } from '../evaluator/types.js';
import type { ViolationAction } from '../evaluator/violations.js';
import {
  createHuntReader,
  rowToSpan,
  type HuntReader,
  type SiteEventDataOf,
  type SiteEventKind,
} from './reader.js';
import { PRAGMAS, SCHEMA_DDL, SCHEMA_VERSION, SITE_EVENTS_DDL } from './schema.js';

export interface EndTimeRange {
  from: number;
  to: number;
  fromInclusive: boolean;
  toInclusive: boolean;
}

export interface SpanKey {
  traceId: string;
  spanId: string;
}

export interface CheckResultRecord {
  checkId: string;
  evaluationTime: number;
  status: 'pass' | 'violation';
}

export interface ViolationRecord {
  id: number;
  checkId: string;
  openedAt: number;
  closedAt?: number;
  reason: string;
  evidenceTraceIds: string[];
  evidenceSpanKeys: SpanKey[];
}

export interface PruneCounts {
  spans: number;
  results: number;
  /** `full` when this prune switched the file to incremental auto-vacuum with one VACUUM. */
  vacuum: 'incremental' | 'full';
}

export interface HuntStore {
  insertSpans(spans: TraceSpan[]): void;
  spansByEndTime(range: EndTimeRange): TraceSpan[];
  /** The spans named one of `spanNames` with endTime in `range`, in the same order as `spansByEndTime`. */
  spansByNameAndEndTime(spanNames: readonly string[], range: EndTimeRange): TraceSpan[];
  saveChecks(checks: CompiledCheck[]): void;
  applyEvaluation(
    checkId: string,
    evaluationTime: number,
    status: 'pass' | 'violation',
    action: ViolationAction,
  ): { openedViolationId?: number };
  openViolation(checkId: string): ViolationRecord | undefined;
  latestStatus(checkId: string): 'pass' | 'violation' | undefined;
  history(checkId: string): CheckResultRecord[];
  violations(checkId: string): ViolationRecord[];
  /**
   * Deletes old spans and Check_Results, keeping every span of a Kept_Violation's evidence traces, then returns the
   * freed pages to the file system and truncates the write-ahead log.
   */
  prune(now: number, retentionMs: number): PruneCounts;
  /**
   * Records one Site_Event at `at` (Unix ms) and deletes the oldest ones past SITE_EVENT_LIMIT, in one
   * transaction. Returns the new event's id.
   */
  recordSiteEvent<K extends SiteEventKind>(kind: K, at: number, data: SiteEventDataOf<K>): number;
  /** Read-only queries for the Hunt API, on the same database handle. */
  readonly reader: HuntReader;
  close(): void;
}

export function defaultDbPath(env: NodeJS.ProcessEnv): string {
  return env.SPECHUNTER_DB_PATH ?? 'spechunter.db';
}

type SqliteModule = typeof import('node:sqlite');

// Loaded lazily through require so an old Node fails with a clear message instead of a module-resolution error.
function loadSqlite(): SqliteModule {
  try {
    return createRequire(import.meta.url)('node:sqlite') as SqliteModule;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `node:sqlite is unavailable (${detail}); SpecHunter needs Node.js 22.13 or later (running ${process.version})`,
    );
  }
}

type Row = Record<string, unknown>;

/**
 * A prune keeps the evidence traces of every Open_Violation and of this many newest Violations (telemetry-hunt
 * 6.1); older closed Violations keep their rows, and their pruned spans show as missing.
 */
export const EVIDENCE_KEEP_COUNT = 50;

/** SQLite's `PRAGMA auto_vacuum` value for INCREMENTAL. */
const AUTO_VACUUM_INCREMENTAL = 2;

/** The Hunt_Store keeps at most this many Site_Events (interface 6.7). */
export const SITE_EVENT_LIMIT = 1000;

// Runs inside the opening transaction, so a file is either fully migrated or left as it was.
// Version 1 files predate closed_seq, which violation paging needs for its snapshot. Closed rows get
// closed_seq = id: every value stays at or below the next MAX + 1, so old closes order before new ones.
// Version 2 files predate site_events.
function migrate(db: DatabaseSync): void {
  const row = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as
    | Row
    | undefined;
  const version = row?.value;
  if (version !== '1' && version !== '2') return;
  if (version === '1') {
    const columns = db.prepare('PRAGMA table_info(violations)').all() as Row[];
    if (!columns.some((c) => c.name === 'closed_seq')) {
      db.exec('ALTER TABLE violations ADD COLUMN closed_seq INTEGER');
    }
    db.exec('UPDATE violations SET closed_seq = id WHERE closed_at IS NOT NULL AND closed_seq IS NULL');
  }
  db.exec(SITE_EVENTS_DDL);
  db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run(String(SCHEMA_VERSION));
}

export function openHuntStore(path: string): HuntStore {
  const { DatabaseSync: Database } = loadSqlite();
  const db: DatabaseSync = new Database(path);
  // Takes effect only while the file has no tables yet; an older file is switched by its first prune.
  db.exec('PRAGMA auto_vacuum = INCREMENTAL');
  for (const pragma of PRAGMAS) db.exec(pragma);
  db.exec('BEGIN');
  try {
    db.exec(SCHEMA_DDL);
    db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)').run(
      'schema_version',
      String(SCHEMA_VERSION),
    );
    migrate(db);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    db.close();
    throw err;
  }

  const insertSpan = db.prepare(
    `INSERT OR IGNORE INTO spans
       (trace_id, span_id, span_name, start_time, end_time, parent_span_id, status, attributes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  // One statement per combination of bound flags keeps every query prepared.
  const rangeQueries = new Map<string, StatementSync>();
  for (const fromOp of ['>=', '>']) {
    for (const toOp of ['<=', '<']) {
      rangeQueries.set(
        fromOp + toOp,
        db.prepare(
          `SELECT * FROM spans WHERE end_time ${fromOp} ? AND end_time ${toOp} ?
           ORDER BY end_time, trace_id, span_id`,
        ),
      );
    }
  }
  const nameRangeQueries = new Map<string, StatementSync>();
  for (const fromOp of ['>=', '>']) {
    for (const toOp of ['<=', '<']) {
      nameRangeQueries.set(
        fromOp + toOp,
        db.prepare(
          `SELECT * FROM spans
           WHERE span_name IN (SELECT value FROM json_each(?)) AND end_time ${fromOp} ? AND end_time ${toOp} ?
           ORDER BY end_time, trace_id, span_id`,
        ),
      );
    }
  }
  const upsertCheck = db.prepare(
    `INSERT INTO checks (id, serialized) VALUES (?, ?)
     ON CONFLICT (id) DO UPDATE SET serialized = excluded.serialized`,
  );
  const insertResult = db.prepare(
    'INSERT INTO check_results (check_id, evaluation_time, status) VALUES (?, ?, ?)',
  );
  const insertViolation = db.prepare(
    'INSERT INTO violations (check_id, opened_at, reason) VALUES (?, ?, ?)',
  );
  const upsertLatest = db.prepare(
    `INSERT INTO violation_latest (violation_id, evaluation_time, reason) VALUES (?, ?, ?)
     ON CONFLICT (violation_id) DO UPDATE SET evaluation_time = excluded.evaluation_time, reason = excluded.reason`,
  );
  const insertViolationTrace = db.prepare(
    'INSERT OR IGNORE INTO violation_traces (violation_id, trace_id) VALUES (?, ?)',
  );
  const insertViolationSpan = db.prepare(
    'INSERT OR IGNORE INTO violation_spans (violation_id, trace_id, span_id) VALUES (?, ?, ?)',
  );
  const closeViolation = db.prepare(
    `UPDATE violations
       SET closed_at = ?, closed_seq = (SELECT COALESCE(MAX(closed_seq), 0) + 1 FROM violations)
     WHERE id = ? AND closed_at IS NULL`,
  );
  const selectOpenViolation = db.prepare(
    'SELECT * FROM violations WHERE check_id = ? AND closed_at IS NULL ORDER BY id DESC LIMIT 1',
  );
  const selectViolations = db.prepare(
    'SELECT * FROM violations WHERE check_id = ? ORDER BY opened_at, id',
  );
  const selectViolationTraces = db.prepare(
    'SELECT trace_id FROM violation_traces WHERE violation_id = ? ORDER BY trace_id',
  );
  const selectViolationSpans = db.prepare(
    'SELECT trace_id, span_id FROM violation_spans WHERE violation_id = ? ORDER BY trace_id, span_id',
  );
  const selectLatest = db.prepare(
    'SELECT status FROM check_results WHERE check_id = ? ORDER BY evaluation_time DESC, id DESC LIMIT 1',
  );
  const selectHistory = db.prepare(
    `SELECT check_id, evaluation_time, status FROM check_results
     WHERE check_id = ? ORDER BY evaluation_time, id`,
  );
  // The NOT IN list is built once per statement from the violation_traces primary key, and the range uses
  // spans_end_time, so the cost follows the rows deleted rather than the table size.
  const pruneSpans = db.prepare(
    `DELETE FROM spans WHERE end_time < ?
       AND trace_id NOT IN (
         SELECT t.trace_id FROM violation_traces t
         WHERE t.violation_id IN (
           SELECT id FROM violations WHERE closed_at IS NULL
           UNION
           SELECT id FROM (SELECT id FROM violations ORDER BY id DESC LIMIT ${EVIDENCE_KEEP_COUNT})))`,
  );
  const selectAutoVacuum = db.prepare('PRAGMA auto_vacuum');
  const pruneResults = db.prepare('DELETE FROM check_results WHERE evaluation_time < ?');
  const insertSiteEvent = db.prepare('INSERT INTO site_events (kind, at, data) VALUES (?, ?, ?)');
  // Ids only grow because only the oldest rows are deleted, so id order is recording order.
  const trimSiteEvents = db.prepare(
    `DELETE FROM site_events
     WHERE id <= (SELECT id FROM site_events ORDER BY id DESC LIMIT 1 OFFSET ${SITE_EVENT_LIMIT})`,
  );

  function transaction(fn: () => void): void {
    db.exec('BEGIN');
    try {
      fn();
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  function addEvidence(violationId: number, traceIds: string[], spanKeys: SpanKey[]): void {
    for (const traceId of traceIds) insertViolationTrace.run(violationId, traceId);
    for (const key of spanKeys) insertViolationSpan.run(violationId, key.traceId, key.spanId);
  }

  function toViolation(row: Row): ViolationRecord {
    const id = Number(row.id);
    const record: ViolationRecord = {
      id,
      checkId: row.check_id as string,
      openedAt: row.opened_at as number,
      reason: row.reason as string,
      evidenceTraceIds: (selectViolationTraces.all(id) as Row[]).map((r) => r.trace_id as string),
      evidenceSpanKeys: (selectViolationSpans.all(id) as Row[]).map((r) => ({
        traceId: r.trace_id as string,
        spanId: r.span_id as string,
      })),
    };
    if (row.closed_at !== null) record.closedAt = row.closed_at as number;
    return record;
  }

  // A file created before auto_vacuum was set needs one VACUUM to switch; it runs after a prune so it copies only
  // what is kept. Each later prune frees its pages with incremental_vacuum, and the TRUNCATE checkpoint keeps the
  // -wal file from holding on to the size of the largest prune.
  function reclaim(): PruneCounts['vacuum'] {
    let vacuum: PruneCounts['vacuum'] = 'incremental';
    if (Number((selectAutoVacuum.get() as Row).auto_vacuum) === AUTO_VACUUM_INCREMENTAL) {
      db.exec('PRAGMA incremental_vacuum');
    } else {
      db.exec('PRAGMA auto_vacuum = INCREMENTAL');
      db.exec('VACUUM');
      vacuum = 'full';
    }
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    return vacuum;
  }

  const reader = createHuntReader(db);

  return {
    reader,

    insertSpans(spans) {
      transaction(() => {
        for (const s of spans) {
          insertSpan.run(
            s.traceId,
            s.spanId,
            s.spanName,
            s.startTime,
            s.endTime,
            s.parentSpanId ?? null,
            s.status ?? null,
            JSON.stringify(s.attributes),
          );
        }
      });
    },

    spansByEndTime(range) {
      const stmt = rangeQueries.get(
        (range.fromInclusive ? '>=' : '>') + (range.toInclusive ? '<=' : '<'),
      )!;
      return (stmt.all(range.from, range.to) as Row[]).map(rowToSpan);
    },

    spansByNameAndEndTime(spanNames, range) {
      const stmt = nameRangeQueries.get(
        (range.fromInclusive ? '>=' : '>') + (range.toInclusive ? '<=' : '<'),
      )!;
      return (stmt.all(JSON.stringify([...new Set(spanNames)]), range.from, range.to) as Row[]).map(rowToSpan);
    },

    saveChecks(checks) {
      transaction(() => {
        for (const check of checks) upsertCheck.run(check.id, serializeCheck(check));
      });
    },

    applyEvaluation(checkId, evaluationTime, status, action) {
      let openedViolationId: number | undefined;
      transaction(() => {
        insertResult.run(checkId, evaluationTime, status);
        switch (action.kind) {
          case 'none':
            break;
          case 'open': {
            const { lastInsertRowid } = insertViolation.run(checkId, evaluationTime, action.reason);
            const id = Number(lastInsertRowid);
            addEvidence(id, action.traceIds, action.spanKeys);
            openedViolationId = id;
            break;
          }
          case 'extend':
            addEvidence(action.violationId, action.traceIds, action.spanKeys);
            upsertLatest.run(action.violationId, evaluationTime, action.reason);
            break;
          case 'close':
            closeViolation.run(evaluationTime, action.violationId);
            break;
        }
      });
      return openedViolationId === undefined ? {} : { openedViolationId };
    },

    openViolation(checkId) {
      const row = selectOpenViolation.get(checkId) as Row | undefined;
      return row === undefined ? undefined : toViolation(row);
    },

    latestStatus(checkId) {
      const row = selectLatest.get(checkId) as Row | undefined;
      return row === undefined ? undefined : (row.status as 'pass' | 'violation');
    },

    history(checkId) {
      return (selectHistory.all(checkId) as Row[]).map((r) => ({
        checkId: r.check_id as string,
        evaluationTime: r.evaluation_time as number,
        status: r.status as 'pass' | 'violation',
      }));
    },

    violations(checkId) {
      return (selectViolations.all(checkId) as Row[]).map(toViolation);
    },

    prune(now, retentionMs) {
      const cutoff = now - retentionMs;
      let spans = 0;
      let results = 0;
      transaction(() => {
        spans = Number(pruneSpans.run(cutoff).changes);
        results = Number(pruneResults.run(cutoff).changes);
      });
      return { spans, results, vacuum: reclaim() };
    },

    recordSiteEvent(kind, at, data) {
      let id = 0;
      transaction(() => {
        id = Number(insertSiteEvent.run(kind, at, JSON.stringify(data)).lastInsertRowid);
        trimSiteEvents.run();
      });
      return id;
    },

    close() {
      db.close();
    },
  };
}
