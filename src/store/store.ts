import { createRequire } from 'node:module';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { serializeCheck } from '../checks/serializer.js';
import type { CompiledCheck } from '../checks/types.js';
import type { TraceSpan } from '../evaluator/types.js';
import type { ViolationAction } from '../evaluator/violations.js';
import { PRAGMAS, SCHEMA_DDL, SCHEMA_VERSION } from './schema.js';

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

export interface HuntStore {
  insertSpans(spans: TraceSpan[]): void;
  spansByEndTime(range: EndTimeRange): TraceSpan[];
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
  prune(now: number, retentionMs: number): { spans: number; results: number };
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

function rowToSpan(row: Row): TraceSpan {
  const span: TraceSpan = {
    spanId: row.span_id as string,
    traceId: row.trace_id as string,
    spanName: row.span_name as string,
    startTime: row.start_time as number,
    endTime: row.end_time as number,
    attributes: JSON.parse(row.attributes as string) as TraceSpan['attributes'],
  };
  if (row.parent_span_id !== null) span.parentSpanId = row.parent_span_id as string;
  if (row.status !== null) span.status = row.status as NonNullable<TraceSpan['status']>;
  return span;
}

// Version 1 files predate closed_seq, which violation paging needs for its snapshot. Closed rows get
// closed_seq = id: every value stays at or below the next MAX + 1, so old closes order before new ones.
function migrate(db: DatabaseSync): void {
  const row = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as
    | Row
    | undefined;
  if (row?.value !== '1') return;
  db.exec('BEGIN');
  try {
    const columns = db.prepare('PRAGMA table_info(violations)').all() as Row[];
    if (!columns.some((c) => c.name === 'closed_seq')) {
      db.exec('ALTER TABLE violations ADD COLUMN closed_seq INTEGER');
    }
    db.exec('UPDATE violations SET closed_seq = id WHERE closed_at IS NOT NULL AND closed_seq IS NULL');
    db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run(String(SCHEMA_VERSION));
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function openHuntStore(path: string): HuntStore {
  const { DatabaseSync: Database } = loadSqlite();
  const db: DatabaseSync = new Database(path);
  for (const pragma of PRAGMAS) db.exec(pragma);
  db.exec(SCHEMA_DDL);
  db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)').run(
    'schema_version',
    String(SCHEMA_VERSION),
  );
  migrate(db);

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
  const pruneSpans = db.prepare(
    `DELETE FROM spans WHERE end_time < ?
       AND trace_id NOT IN (SELECT trace_id FROM violation_traces)`,
  );
  const pruneResults = db.prepare('DELETE FROM check_results WHERE evaluation_time < ?');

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

  return {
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
      return { spans, results };
    },

    close() {
      db.close();
    },
  };
}
