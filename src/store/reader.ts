import type { DatabaseSync } from 'node:sqlite';
import { deserializeCheck } from '../checks/serializer.js';
import type { CompiledCheck } from '../checks/types.js';
import type { TraceSpan } from '../evaluator/types.js';
import type { SpanKey } from './store.js';

// Read-only access for the Hunt API. Every statement here is a prepared SELECT; a test scans this file
// for write keywords, so keep them out of comments too.

export interface ViolationRow {
  id: number;
  checkId: string;
  openedAt: number;
  closedAt?: number;
  closedSeq?: number;
  reason: string;
  traceCount: number;
  spanCount: number;
}

export interface ViolationSnapshot {
  maxId: number;
  closeSeq: number;
}

export interface ViolationsPageQuery {
  snapshot: ViolationSnapshot;
  status: 'open' | 'closed' | 'all';
  since?: number;
  /** Undefined means no spec or criterion filter. */
  checkIds?: string[];
  after?: { openedAt: number; id: number };
  limit: number;
}

export interface HuntReader {
  storedCheck(id: string): CompiledCheck | undefined;
  storedChecks(): CompiledCheck[];
  latestResult(checkId: string): { status: 'pass' | 'violation'; evaluationTime: number } | undefined;
  openViolationId(checkId: string): number | undefined;
  violationSnapshot(): ViolationSnapshot;
  violationsPage(q: ViolationsPageQuery): ViolationRow[];
  violation(id: number): ViolationRow | undefined;
  evidenceTraceIds(id: number): string[];
  evidenceSpans(id: number, limit: number): { spans: TraceSpan[]; total: number; missing: SpanKey[] };
  traceExists(traceId: string): boolean;
  traceSpansPage(
    traceId: string,
    after: { startTime: number; spanId: string } | undefined,
    limit: number,
  ): TraceSpan[];
}

type Row = Record<string, unknown>;

export function rowToSpan(row: Row): TraceSpan {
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

function toViolationRow(row: Row): ViolationRow {
  const out: ViolationRow = {
    id: Number(row.id),
    checkId: row.check_id as string,
    openedAt: row.opened_at as number,
    reason: row.reason as string,
    traceCount: Number(row.trace_count),
    spanCount: Number(row.span_count),
  };
  if (row.closed_at !== null) out.closedAt = row.closed_at as number;
  if (row.closed_seq !== null) out.closedSeq = Number(row.closed_seq);
  return out;
}

function readCheck(row: Row | undefined): CompiledCheck | undefined {
  if (row === undefined) return undefined;
  const check = deserializeCheck(row.serialized as string);
  return check instanceof Error ? undefined : check;
}

const VIOLATION_COLUMNS = `v.id, v.check_id, v.opened_at, v.closed_at, v.closed_seq, v.reason,
  (SELECT COUNT(*) FROM violation_traces t WHERE t.violation_id = v.id) AS trace_count,
  (SELECT COUNT(*) FROM violation_spans s WHERE s.violation_id = v.id) AS span_count`;

export function createHuntReader(db: DatabaseSync): HuntReader {
  const selectCheck = db.prepare('SELECT serialized FROM checks WHERE id = ?');
  const selectChecks = db.prepare('SELECT serialized FROM checks ORDER BY id');
  const selectLatest = db.prepare(
    `SELECT status, evaluation_time FROM check_results
     WHERE check_id = ? ORDER BY evaluation_time DESC, id DESC LIMIT 1`,
  );
  const selectOpenId = db.prepare(
    'SELECT id FROM violations WHERE check_id = ? AND closed_at IS NULL ORDER BY id DESC LIMIT 1',
  );
  const selectSnapshot = db.prepare(
    'SELECT COALESCE(MAX(id), 0) AS max_id, COALESCE(MAX(closed_seq), 0) AS close_seq FROM violations',
  );
  // A Violation counts as open at the snapshot when it had not closed by then: membership uses only
  // values written once (id, opened_at, closed_seq, closed_at), so later closes cannot move it between pages.
  const selectViolationsPage = db.prepare(
    `SELECT ${VIOLATION_COLUMNS} FROM violations v
     WHERE v.id <= :maxId
       AND (:status = 'all'
            OR (:status = 'open') = (v.closed_seq IS NULL OR v.closed_seq > :closeSeq))
       AND (:since IS NULL
            OR v.closed_seq IS NULL OR v.closed_seq > :closeSeq
            OR v.closed_at >= :since)
       AND (:checkIds IS NULL OR v.check_id IN (SELECT value FROM json_each(:checkIds)))
       AND (:afterOpenedAt IS NULL OR (v.opened_at, v.id) < (:afterOpenedAt, :afterId))
     ORDER BY v.opened_at DESC, v.id DESC
     LIMIT :limit`,
  );
  const selectViolation = db.prepare(`SELECT ${VIOLATION_COLUMNS} FROM violations v WHERE v.id = ?`);
  const selectTraceIds = db.prepare(
    'SELECT trace_id FROM violation_traces WHERE violation_id = ? ORDER BY trace_id',
  );
  const selectEvidenceSpans = db.prepare(
    `SELECT s.* FROM violation_spans e
     JOIN spans s ON s.trace_id = e.trace_id AND s.span_id = e.span_id
     WHERE e.violation_id = ?
     ORDER BY s.end_time, s.trace_id, s.span_id
     LIMIT ?`,
  );
  const selectEvidenceTotal = db.prepare(
    'SELECT COUNT(*) AS n FROM violation_spans WHERE violation_id = ?',
  );
  const selectMissing = db.prepare(
    `SELECT e.trace_id, e.span_id FROM violation_spans e
     LEFT JOIN spans s ON s.trace_id = e.trace_id AND s.span_id = e.span_id
     WHERE e.violation_id = ? AND s.span_id IS NULL
     ORDER BY e.trace_id, e.span_id
     LIMIT ?`,
  );
  const selectTraceExists = db.prepare('SELECT 1 AS found FROM spans WHERE trace_id = ? LIMIT 1');
  const selectTraceFirst = db.prepare(
    'SELECT * FROM spans WHERE trace_id = ? ORDER BY start_time, span_id LIMIT ?',
  );
  const selectTraceAfter = db.prepare(
    `SELECT * FROM spans WHERE trace_id = ? AND (start_time, span_id) > (?, ?)
     ORDER BY start_time, span_id LIMIT ?`,
  );

  return {
    storedCheck(id) {
      return readCheck(selectCheck.get(id) as Row | undefined);
    },

    storedChecks() {
      const checks: CompiledCheck[] = [];
      for (const row of selectChecks.all() as Row[]) {
        const check = readCheck(row);
        if (check !== undefined) checks.push(check);
      }
      return checks;
    },

    latestResult(checkId) {
      const row = selectLatest.get(checkId) as Row | undefined;
      if (row === undefined) return undefined;
      return { status: row.status as 'pass' | 'violation', evaluationTime: row.evaluation_time as number };
    },

    openViolationId(checkId) {
      const row = selectOpenId.get(checkId) as Row | undefined;
      return row === undefined ? undefined : Number(row.id);
    },

    violationSnapshot() {
      const row = selectSnapshot.get() as Row;
      return { maxId: Number(row.max_id), closeSeq: Number(row.close_seq) };
    },

    violationsPage(q) {
      const rows = selectViolationsPage.all({
        maxId: q.snapshot.maxId,
        closeSeq: q.snapshot.closeSeq,
        status: q.status,
        since: q.since ?? null,
        checkIds: q.checkIds === undefined ? null : JSON.stringify(q.checkIds),
        afterOpenedAt: q.after?.openedAt ?? null,
        afterId: q.after?.id ?? null,
        limit: q.limit,
      }) as Row[];
      return rows.map(toViolationRow);
    },

    violation(id) {
      const row = selectViolation.get(id) as Row | undefined;
      return row === undefined ? undefined : toViolationRow(row);
    },

    evidenceTraceIds(id) {
      return (selectTraceIds.all(id) as Row[]).map((r) => r.trace_id as string);
    },

    evidenceSpans(id, limit) {
      const spans = (selectEvidenceSpans.all(id, limit) as Row[]).map(rowToSpan);
      const total = Number((selectEvidenceTotal.get(id) as Row).n);
      const missing = (selectMissing.all(id, limit) as Row[]).map((r) => ({
        traceId: r.trace_id as string,
        spanId: r.span_id as string,
      }));
      return { spans, total, missing };
    },

    traceExists(traceId) {
      return selectTraceExists.get(traceId) !== undefined;
    },

    traceSpansPage(traceId, after, limit) {
      const rows =
        after === undefined
          ? selectTraceFirst.all(traceId, limit)
          : selectTraceAfter.all(traceId, after.startTime, after.spanId, limit);
      return (rows as Row[]).map(rowToSpan);
    },
  };
}
