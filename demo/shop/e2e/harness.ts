import { spawn, type ChildProcess } from 'node:child_process';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { findPackageDirByName, type ChildName, type ChildSpec } from '../scripts/demo.js';

const POLL_MS = 1_000;
const KILL_AFTER_MS = 5_000;
const LOG_TAIL_LINES = 300;

const here = dirname(fileURLToPath(import.meta.url));
export const shopDir = findPackageDirByName('spechunter-demo-shop', here);
export const repoDir = findPackageDirByName('spechunter', dirname(shopDir));

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
export const seconds = (ms: number) => (ms / 1000).toFixed(1);

export function report(line: string): void {
  process.stdout.write(`[e2e] ${line}\n`);
}

export interface Child {
  name: ChildName;
  proc: ChildProcess;
  lines: string[];
  listeners: Set<(line: string) => void>;
  exit: Promise<void>;
  exitedWith?: string;
}

export function startChild(spec: ChildSpec): Child {
  const proc = spawn(process.execPath, [spec.script], {
    cwd: repoDir,
    env: spec.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const child: Child = {
    name: spec.name,
    proc,
    lines: [],
    listeners: new Set(),
    exit: new Promise<void>((resolve) => {
      proc.once('exit', (code, signal) => {
        child.exitedWith = signal === null ? `code ${code}` : `signal ${signal}`;
        resolve();
      });
      proc.once('error', (err) => {
        child.exitedWith ??= `spawn error: ${err.message}`;
        resolve();
      });
    }),
  };
  for (const stream of [proc.stdout, proc.stderr]) {
    if (stream === null) continue;
    createInterface({ input: stream, crlfDelay: Infinity }).on('line', (line) => {
      child.lines.push(line);
      if (child.lines.length > LOG_TAIL_LINES) child.lines.shift();
      for (const listener of child.listeners) listener(line);
    });
  }
  return child;
}

export function tail(child: Child, count = 40): string {
  return child.lines.slice(-count).map((line) => `  [${child.name}] ${line}`).join('\n');
}

/** Resolves with the first match of `pattern` in the child's output; rejects if the child exits first. */
export function waitForLine(child: Child, pattern: RegExp, timeoutMs: number): Promise<RegExpMatchArray> {
  for (const line of child.lines) {
    const match = line.match(pattern);
    if (match !== null) return Promise.resolve(match);
  }
  return new Promise((resolve, reject) => {
    const done = (fn: () => void) => {
      clearTimeout(timer);
      child.listeners.delete(onLine);
      fn();
    };
    const onLine = (line: string) => {
      const match = line.match(pattern);
      if (match !== null) done(() => resolve(match));
    };
    const timer = setTimeout(
      () => done(() => reject(new Error(`${child.name} did not log ${pattern} within ${timeoutMs} ms\n${tail(child)}`))),
      timeoutMs,
    );
    child.listeners.add(onLine);
    void child.exit.then(() =>
      done(() => reject(new Error(`${child.name} exited (${child.exitedWith}) before logging ${pattern}\n${tail(child)}`))),
    );
  });
}

export async function stopChild(child: Child): Promise<void> {
  if (child.exitedWith !== undefined) return;
  child.proc.kill('SIGTERM');
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(true), KILL_AFTER_MS);
  });
  if (await Promise.race([child.exit.then(() => false), timedOut])) {
    report(`${child.name} did not stop within ${KILL_AFTER_MS / 1000} s; killing it`);
    child.proc.kill('SIGKILL');
    await child.exit;
  }
  clearTimeout(timer);
}

export function assertChildrenRunning(children: readonly Child[]): void {
  for (const child of children) {
    if (child.exitedWith !== undefined) {
      throw new Error(`${child.name} exited unexpectedly (${child.exitedWith})\n${tail(child)}`);
    }
  }
}

/** Polls `done` every second; fails as soon as one of `children` exits, or after `timeoutMs`. */
export async function pollUntil(
  children: readonly Child[],
  what: string,
  timeoutMs: number,
  done: () => boolean,
): Promise<void> {
  const start = Date.now();
  for (;;) {
    assertChildrenRunning(children);
    if (done()) return;
    if (Date.now() - start > timeoutMs) {
      throw new Error(`timed out after ${seconds(timeoutMs)} s waiting for ${what}\n${children.map((c) => tail(c, 15)).join('\n')}`);
    }
    await sleep(POLL_MS);
  }
}

export interface ViolationRow {
  id: number;
  check_id: string;
  opened_at: number;
  closed_at: number | null;
}

/** Read-only view of the Hunt_Server's database; every query sees the latest committed WAL state. */
export class HuntDb {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path, { readOnly: true });
  }

  checks(): { id: string; type: string; criterion: string | undefined }[] {
    const rows = this.db.prepare('SELECT id, serialized FROM checks').all() as { id: string; serialized: string }[];
    return rows.map((row) => {
      const { check } = JSON.parse(row.serialized) as {
        check: { type: string; metadata: { criterionNumber?: string } };
      };
      return { id: row.id, type: check.type, criterion: check.metadata.criterionNumber };
    });
  }

  latestStatus(checkId: string): string | undefined {
    const row = this.db
      .prepare('SELECT status FROM check_results WHERE check_id = ? ORDER BY evaluation_time DESC, id DESC LIMIT 1')
      .get(checkId) as { status: string } | undefined;
    return row?.status;
  }

  openViolationCount(checkId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS n FROM violations WHERE check_id = ? AND closed_at IS NULL')
      .get(checkId) as { n: number };
    return row.n;
  }

  maxViolationId(): number {
    const row = this.db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM violations').get() as { id: number };
    return row.id;
  }

  violationsAfter(id: number): ViolationRow[] {
    return this.db
      .prepare('SELECT id, check_id, opened_at, closed_at FROM violations WHERE id > ? ORDER BY id')
      .all(id) as unknown as ViolationRow[];
  }

  violation(id: number): ViolationRow | undefined {
    return this.db.prepare('SELECT id, check_id, opened_at, closed_at FROM violations WHERE id = ?').get(id) as
      | ViolationRow
      | undefined;
  }

  /** Evidence trace ids of the violation that the hunt also holds spans for; only the shop sends it spans. */
  evidenceTracesWithSpans(violationId: number): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM violation_traces vt
         WHERE vt.violation_id = ? AND EXISTS (SELECT 1 FROM spans s WHERE s.trace_id = vt.trace_id)`,
      )
      .get(violationId) as { n: number };
    return row.n;
  }

  evidenceTraceIdsWithSpans(violationId: number): string[] {
    const rows = this.db
      .prepare(
        `SELECT vt.trace_id AS traceId FROM violation_traces vt
         WHERE vt.violation_id = ? AND EXISTS (SELECT 1 FROM spans s WHERE s.trace_id = vt.trace_id)
         ORDER BY vt.trace_id`,
      )
      .all(violationId) as { traceId: string }[];
    return rows.map((row) => row.traceId);
  }

  spanCount(name: string): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM spans WHERE span_name = ?').get(name) as { n: number };
    return row.n;
  }

  close(): void {
    this.db.close();
  }
}
