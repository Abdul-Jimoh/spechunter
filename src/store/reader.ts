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
  /** The Latest_Window: the reason and Evaluation_Time of the latest failing evaluation after the opening one. */
  latestReason?: string;
  latestAt?: number;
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

export type FaultEventKind = 'fault-on' | 'fault-off' | 'fault-auto-off';
/** The Event_Kinds kept in `site_events`; Violation events come from the `violations` table. */
export type SiteEventKind = FaultEventKind | 'hunt-started';

export interface FaultEventData {
  faultName: string;
}

export interface HuntStartedData {
  checkCount: number;
  specNames: string[];
}

export type SiteEventDataOf<K extends SiteEventKind> = K extends 'hunt-started' ? HuntStartedData : FaultEventData;

export type SiteEventRow =
  | { id: number; kind: 'hunt-started'; at: number; data: HuntStartedData }
  | { id: number; kind: FaultEventKind; at: number; data: FaultEventData };

export interface ViolationEventRow {
  kind: 'violation-opened' | 'violation-closed';
  at: number;
  violationId: number;
  checkId: string;
}

export type EventRow = SiteEventRow | ViolationEventRow;

/**
 * One Time_To_Open: a `fault-on` Site_Event paired with the first Violation of the check opened after it.
 * `openedAt` is the Violation's evaluation time, `recordedAt` the wall-clock time it was recorded
 * (`openedAt` plus the Settle_Delay), and `ms` is `recordedAt - faultAt`.
 */
export interface TimeToOpenSample {
  eventId: number;
  faultAt: number;
  violationId: number;
  openedAt: number;
  recordedAt: number;
  ms: number;
}

/** A fault's newest `fault-on` and, once it went off, the time it did. */
export interface FaultPeriod {
  onAt: number;
  offAt?: number;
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
  /** The number of stored spans of one trace. */
  traceSpanCount(traceId: string): number;
  traceSpansPage(
    traceId: string,
    after: { startTime: number; spanId: string } | undefined,
    limit: number,
  ): TraceSpan[];
  /** The `limit` newest Site_Events, newest first (by time, then by id). */
  recentSiteEvents(limit: number): SiteEventRow[];
  /** The `limit` newest `violation-opened` and `violation-closed` events, newest first. */
  recentViolationEvents(limit: number): ViolationEventRow[];
  /**
   * The `limit` newest events of every Event_Kind, newest first. At equal times Violation events come before
   * Site_Events.
   */
  recentEvents(limit: number): EventRow[];
  /** The latest end time of a stored span, or undefined when none is stored. */
  lastSpanTime(): number | undefined;
  /**
   * Time_To_Open samples of one fault for one check, newest `fault-on` first, at most `limit`. A `fault-on`
   * whose fault went off (`fault-off` or `fault-auto-off`) before any Violation of the check opened gives none.
   * The pairing compares evaluation times; `settleMs` is the hunt's Settle_Delay, added to each Violation's
   * evaluation time to give the wall-clock time it was recorded.
   */
  timeToOpenSamples(faultName: string, checkId: string, limit: number, settleMs: number): TimeToOpenSample[];
  /**
   * The newest `fault-on` of one fault in recording order, with the time of the first `fault-off` or
   * `fault-auto-off` of the same fault recorded after it, or undefined when no `fault-on` is kept.
   */
  latestFaultPeriod(faultName: string): FaultPeriod | undefined;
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
  if (row.latest_reason !== null && row.latest_reason !== undefined) {
    out.latestReason = row.latest_reason as string;
    out.latestAt = row.latest_at as number;
  }
  return out;
}

function readCheck(row: Row | undefined): CompiledCheck | undefined {
  if (row === undefined) return undefined;
  const check = deserializeCheck(row.serialized as string);
  return check instanceof Error ? undefined : check;
}

const VIOLATION_COLUMNS = `v.id, v.check_id, v.opened_at, v.closed_at, v.closed_seq, v.reason,
  (SELECT l.reason FROM violation_latest l WHERE l.violation_id = v.id) AS latest_reason,
  (SELECT l.evaluation_time FROM violation_latest l WHERE l.violation_id = v.id) AS latest_at,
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
  const selectTraceSpanCount = db.prepare('SELECT COUNT(*) AS n FROM spans WHERE trace_id = ?');
  const selectTraceFirst = db.prepare(
    'SELECT * FROM spans WHERE trace_id = ? ORDER BY start_time, span_id LIMIT ?',
  );
  const selectTraceAfter = db.prepare(
    `SELECT * FROM spans WHERE trace_id = ? AND (start_time, span_id) > (?, ?)
     ORDER BY start_time, span_id LIMIT ?`,
  );
  const selectSiteEvents = db.prepare(
    'SELECT id, kind, at, data FROM site_events ORDER BY at DESC, id DESC LIMIT ?',
  );
  // At one time a close sorts before an open of the same id, since it happened later.
  const selectViolationEvents = db.prepare(
    `SELECT id, check_id, kind, at FROM (
       SELECT id, check_id, 'violation-opened' AS kind, opened_at AS at, 0 AS step FROM violations
       UNION ALL
       SELECT id, check_id, 'violation-closed', closed_at, 1 FROM violations WHERE closed_at IS NOT NULL
     )
     ORDER BY at DESC, id DESC, step DESC
     LIMIT ?`,
  );
  const selectLastSpanTime = db.prepare('SELECT MAX(end_time) AS t FROM spans');
  // For each fault-on of the fault, the next fault-off or fault-auto-off of the same fault in recording
  // order bounds the search for the first Violation of the check opened after the fault-on.
  const selectTimeToOpen = db.prepare(
    `WITH ons AS (
       SELECT e.id, e.at,
         (SELECT o.at FROM site_events o
          WHERE o.id > e.id
            AND o.kind IN ('fault-off', 'fault-auto-off')
            AND json_extract(o.data, '$.faultName') = :faultName
          ORDER BY o.id LIMIT 1) AS off_at
       FROM site_events e
       WHERE e.kind = 'fault-on' AND json_extract(e.data, '$.faultName') = :faultName
     ),
     pairs AS (
       SELECT ons.id AS event_id, ons.at AS fault_at,
         (SELECT v.id FROM violations v
          WHERE v.check_id = :checkId
            AND v.opened_at > ons.at
            AND (ons.off_at IS NULL OR v.opened_at < ons.off_at)
          ORDER BY v.opened_at, v.id LIMIT 1) AS violation_id
       FROM ons
     )
     SELECT p.event_id, p.fault_at, v.id AS violation_id, v.opened_at
     FROM pairs p JOIN violations v ON v.id = p.violation_id
     ORDER BY p.event_id DESC
     LIMIT :limit`,
  );

  const selectLatestFaultPeriod = db.prepare(
    `SELECT e.at AS on_at,
       (SELECT o.at FROM site_events o
        WHERE o.id > e.id
          AND o.kind IN ('fault-off', 'fault-auto-off')
          AND json_extract(o.data, '$.faultName') = :faultName
        ORDER BY o.id LIMIT 1) AS off_at
     FROM site_events e
     WHERE e.kind = 'fault-on' AND json_extract(e.data, '$.faultName') = :faultName
     ORDER BY e.id DESC
     LIMIT 1`,
  );
  function siteEvents(limit: number): SiteEventRow[] {
    return (selectSiteEvents.all(limit) as Row[]).map(
      (r) =>
        ({
          id: Number(r.id),
          kind: r.kind,
          at: r.at as number,
          data: JSON.parse(r.data as string) as unknown,
        }) as SiteEventRow,
    );
  }

  function violationEvents(limit: number): ViolationEventRow[] {
    return (selectViolationEvents.all(limit) as Row[]).map((r) => ({
      kind: r.kind as ViolationEventRow['kind'],
      at: r.at as number,
      violationId: Number(r.id),
      checkId: r.check_id as string,
    }));
  }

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

    traceSpanCount(traceId) {
      return Number((selectTraceSpanCount.get(traceId) as Row).n);
    },

    traceSpansPage(traceId, after, limit) {
      const rows =
        after === undefined
          ? selectTraceFirst.all(traceId, limit)
          : selectTraceAfter.all(traceId, after.startTime, after.spanId, limit);
      return (rows as Row[]).map(rowToSpan);
    },

    recentSiteEvents: siteEvents,

    recentViolationEvents: violationEvents,

    recentEvents(limit) {
      const merged: EventRow[] = [...violationEvents(limit), ...siteEvents(limit)];
      // Array sort is stable, so equal times keep Violation events first, each list in its own order.
      merged.sort((a, b) => b.at - a.at);
      return merged.slice(0, limit);
    },

    lastSpanTime() {
      const t = (selectLastSpanTime.get() as Row).t;
      return t === null ? undefined : (t as number);
    },

    timeToOpenSamples(faultName, checkId, limit, settleMs) {
      return (selectTimeToOpen.all({ faultName, checkId, limit }) as Row[]).map((r) => {
        const faultAt = r.fault_at as number;
        const openedAt = r.opened_at as number;
        // The runner evaluates the moment now - settleMs, so the Violation was recorded settleMs later.
        const recordedAt = openedAt + settleMs;
        return {
          eventId: Number(r.event_id),
          faultAt,
          violationId: Number(r.violation_id),
          openedAt,
          recordedAt,
          ms: recordedAt - faultAt,
        };
      });
    },
    latestFaultPeriod(faultName) {
      const row = selectLatestFaultPeriod.get({ faultName }) as Row | undefined;
      if (row === undefined) return undefined;
      return { onAt: row.on_at as number, ...(row.off_at !== null && { offAt: row.off_at as number }) };
    },
  };
}
