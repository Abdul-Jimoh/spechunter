export const SCHEMA_VERSION = 3;

export const PRAGMAS = ['PRAGMA journal_mode = WAL', 'PRAGMA busy_timeout = 2000'] as const;

/** Added in version 3. `data` is JSON: `{ faultName }` for fault events, `{ checkCount, specNames }` for hunt-started. */
export const SITE_EVENTS_DDL = `
CREATE TABLE IF NOT EXISTS site_events (
  id   INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  at   REAL NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS site_events_by_id ON site_events (id);
`;

export const SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS spans (
  trace_id       TEXT NOT NULL,
  span_id        TEXT NOT NULL,
  span_name      TEXT NOT NULL,
  start_time     REAL NOT NULL,
  end_time       REAL NOT NULL,
  parent_span_id TEXT,
  status         TEXT,
  attributes     TEXT NOT NULL,
  PRIMARY KEY (trace_id, span_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS spans_end_time ON spans (end_time);
-- Added after version 3 without a version change: IF NOT EXISTS builds it once on an older file, and older code
-- reads a file that has it unchanged. The Lab series and the runner read one check's span names through it.
CREATE INDEX IF NOT EXISTS spans_by_name_end ON spans (span_name, end_time);

CREATE TABLE IF NOT EXISTS checks (
  id         TEXT PRIMARY KEY,
  serialized TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS check_results (
  id              INTEGER PRIMARY KEY,
  check_id        TEXT NOT NULL,
  evaluation_time REAL NOT NULL,
  status          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS check_results_by_check ON check_results (check_id, evaluation_time);
CREATE INDEX IF NOT EXISTS check_results_by_time  ON check_results (evaluation_time);

CREATE TABLE IF NOT EXISTS violations (
  id        INTEGER PRIMARY KEY,
  check_id  TEXT NOT NULL,
  opened_at REAL NOT NULL,
  closed_at REAL,
  reason    TEXT NOT NULL,
  closed_seq INTEGER
);
CREATE INDEX IF NOT EXISTS violations_by_check ON violations (check_id, opened_at);

-- Added after version 3 without a version change, like spans_by_name_end: older code never reads it. One row per
-- Violation that failed again after opening: the latest failing Evaluation_Time and its reason, the Latest_Window.
CREATE TABLE IF NOT EXISTS violation_latest (
  violation_id    INTEGER PRIMARY KEY REFERENCES violations (id),
  evaluation_time REAL NOT NULL,
  reason          TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS violation_traces (
  violation_id INTEGER NOT NULL REFERENCES violations (id),
  trace_id     TEXT NOT NULL,
  PRIMARY KEY (violation_id, trace_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS violation_traces_by_trace ON violation_traces (trace_id);

CREATE TABLE IF NOT EXISTS violation_spans (
  violation_id INTEGER NOT NULL REFERENCES violations (id),
  trace_id     TEXT NOT NULL,
  span_id      TEXT NOT NULL,
  PRIMARY KEY (violation_id, trace_id, span_id)
) WITHOUT ROWID;
${SITE_EVENTS_DDL}`;
