import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildChildSpecs, findPackageDirByName, HOST, type ChildName, type ChildSpec } from '../scripts/demo.js';

// Demo_Hunt_Config windows, as buildChildSpecs sets them.
const SETTLE_MS = 10_000;
const LOOKBACK_MS = 10_000;
const ERROR_RATE_WINDOW_MS = 30_000;

const POLL_MS = 1_000;
const STARTUP_TIMEOUT_MS = 30_000;
/** The email check needs settle + lookback + its 30-second window of real orders before its verdict means anything. */
const WARMUP_MIN_MS = SETTLE_MS + LOOKBACK_MS + ERROR_RATE_WINDOW_MS;
const WARMUP_TIMEOUT_MS = 5 * 60_000;
const OPEN_TIMEOUT_MS = 90_000;
const HOLD_MS = 15_000;
const CLEAR_LIMIT_MS = 60_000;
/** Keep watching past the limit, so a slow clear is reported with its real time instead of only "timed out". */
const CLEAR_WATCH_MS = 120_000;
const RECOVER_TIMEOUT_MS = 3 * 60_000;
const KILL_AFTER_MS = 5_000;
const LOG_TAIL_LINES = 300;

const FAULTS = [
  { fault: 'slow-db', criterion: '6.1', checkType: 'latency' },
  { fault: 'payment-failure', criterion: '6.2', checkType: 'error-rate' },
  { fault: 'skip-email', criterion: '6.3', checkType: 'sequence' },
] as const;
type Criterion = (typeof FAULTS)[number]['criterion'];

/** Spans the warm-up waits for, so the first verdicts are about real traffic rather than an empty window. */
const WARMUP_SPANS = ['GET /products/:id', 'payment.charge', 'order.place', 'email.send'] as const;

const here = dirname(fileURLToPath(import.meta.url));
const shopDir = findPackageDirByName('spechunter-demo-shop', here);
const repoDir = findPackageDirByName('spechunter', dirname(shopDir));

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const seconds = (ms: number) => (ms / 1000).toFixed(1);

function report(line: string): void {
  process.stdout.write(`[e2e] ${line}\n`);
}

interface Child {
  name: ChildName;
  proc: ChildProcess;
  lines: string[];
  listeners: Set<(line: string) => void>;
  exit: Promise<void>;
  exitedWith?: string;
}

function startChild(spec: ChildSpec): Child {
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

function tail(child: Child, count = 40): string {
  return child.lines.slice(-count).map((line) => `  [${child.name}] ${line}`).join('\n');
}

/** Resolves with the first match of `pattern` in the child's output; rejects if the child exits first. */
function waitForLine(child: Child, pattern: RegExp, timeoutMs: number): Promise<RegExpMatchArray> {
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

async function stopChild(child: Child): Promise<void> {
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

interface ViolationRow {
  id: number;
  check_id: string;
  opened_at: number;
  closed_at: number | null;
}

/** Read-only view of the Hunt_Server's database; every query sees the latest committed WAL state. */
class HuntDb {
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

  spanCount(name: string): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM spans WHERE span_name = ?').get(name) as { n: number };
    return row.n;
  }

  close(): void {
    this.db.close();
  }
}

describe('demo shop fault switches, end to end', () => {
  let tempDir: string | undefined;
  const children: Child[] = [];
  let hunt: HuntDb | undefined;
  let shopUrl = '';
  const adminToken = randomBytes(24).toString('hex');
  const checkIds = new Map<Criterion, string>();

  // If the worker dies without running afterAll, do not leave the children behind.
  const killAll = () => {
    for (const child of children) if (child.exitedWith === undefined) child.proc.kill('SIGKILL');
  };
  process.once('exit', killAll);

  function assertChildrenRunning(): void {
    for (const child of children) {
      if (child.exitedWith !== undefined) {
        throw new Error(`${child.name} exited unexpectedly (${child.exitedWith})\n${tail(child)}`);
      }
    }
  }

  async function pollUntil(what: string, timeoutMs: number, done: () => boolean): Promise<void> {
    const start = Date.now();
    for (;;) {
      assertChildrenRunning();
      if (done()) return;
      if (Date.now() - start > timeoutMs) {
        throw new Error(`timed out after ${seconds(timeoutMs)} s waiting for ${what}\n${children.map((c) => tail(c, 15)).join('\n')}`);
      }
      await sleep(POLL_MS);
    }
  }

  function allPassing(): boolean {
    const db = hunt!;
    return [...checkIds.values()].every((id) => db.latestStatus(id) === 'pass' && db.openViolationCount(id) === 0);
  }

  async function setFault(name: string, enabled: boolean): Promise<number> {
    const res = await fetch(`${shopUrl}/admin/faults/${name}`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ enabled }),
    });
    const answeredAt = Date.now();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { faults: Record<string, boolean> };
    expect(body.faults[name]).toBe(enabled);
    return answeredAt;
  }

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'spechunter-e2e-'));
    const huntDbPath = join(tempDir, 'hunt.db');
    const specs = new Map(buildChildSpecs(process.env, { repoDir, shopDir }).map((spec) => [spec.name, spec]));
    const specFor = (name: ChildName, env: Record<string, string>): ChildSpec => {
      const spec = specs.get(name)!;
      return { ...spec, env: { ...spec.env, ...env } };
    };

    const huntChild = startChild(specFor('hunt', { SPECHUNTER_PORT: '0', SPECHUNTER_DB_PATH: huntDbPath }));
    children.push(huntChild);
    const [, , huntPort] = await waitForLine(huntChild, /hunt listening on (\S+):(\d+)/, STARTUP_TIMEOUT_MS);

    const shopChild = startChild(
      specFor('shop', {
        SHOP_PORT: '0',
        SHOP_DB_PATH: join(tempDir, 'shop.db'),
        SHOP_ADMIN_TOKEN: adminToken,
        OTEL_EXPORTER_OTLP_ENDPOINT: `http://${HOST}:${huntPort}`,
      }),
    );
    children.push(shopChild);
    const [, , shopPort] = await waitForLine(shopChild, /shop listening on (\S+):(\d+)/, STARTUP_TIMEOUT_MS);
    shopUrl = `http://${HOST}:${shopPort}`;

    const trafficChild = startChild(specFor('traffic', { SHOP_URL: shopUrl }));
    children.push(trafficChild);
    const trafficStart = Date.now();
    report(`hunt on port ${huntPort}, shop on port ${shopPort}; traffic started`);

    hunt = new HuntDb(huntDbPath);
    const checks = hunt.checks();
    expect(checks.map((c) => [c.criterion, c.type]).sort()).toEqual(FAULTS.map((f) => [f.criterion, f.checkType]));
    for (const check of checks) checkIds.set(check.criterion as Criterion, check.id);

    const db = hunt;
    await pollUntil('all three checks to pass on real traffic', WARMUP_TIMEOUT_MS, () =>
      Date.now() - trafficStart >= WARMUP_MIN_MS && WARMUP_SPANS.every((name) => db.spanCount(name) > 0) && allPassing(),
    );
    report(`warm-up done after ${seconds(Date.now() - trafficStart)} s`);
  });

  afterAll(async () => {
    process.off('exit', killAll);
    // Traffic first so no new spans start, then the shop so its last spans reach a hunt server still listening.
    for (const name of ['traffic', 'shop', 'hunt'] as const) {
      const child = children.find((c) => c.name === name);
      if (child !== undefined) await stopChild(child);
    }
    hunt?.close();
    if (tempDir !== undefined) rmSync(tempDir, { recursive: true, force: true });
  });

  for (const { fault, criterion } of FAULTS) {
    it(`${fault} opens one violation on criterion ${criterion} and clears within 60 s`, async () => {
      const db = hunt!;
      await pollUntil('all three checks to pass before the fault', RECOVER_TIMEOUT_MS, allPassing);

      const expectedId = checkIds.get(criterion)!;
      const otherIds = [...checkIds.entries()].filter(([c]) => c !== criterion).map(([, id]) => id);
      const baseline = db.maxViolationId();

      /** Only the expected check may have opened a violation since the switch went on, and the others none open. */
      const assertOnlyExpected = (): ViolationRow | undefined => {
        const opened = db.violationsAfter(baseline);
        const wrong = opened.filter((v) => v.check_id !== expectedId);
        expect(wrong, `violations on other checks while ${fault} is on`).toEqual([]);
        expect(opened.length, `violations opened since ${fault} went on`).toBeLessThanOrEqual(1);
        for (const id of otherIds) expect(db.openViolationCount(id), `open violations on ${id}`).toBe(0);
        return opened[0];
      };

      const onAt = await setFault(fault, true);
      let faultOn = true;
      try {
        let violation: ViolationRow | undefined;
        await pollUntil(`a violation on criterion ${criterion}`, OPEN_TIMEOUT_MS, () => {
          violation = assertOnlyExpected();
          return violation !== undefined && violation.closed_at === null;
        });
        const openMs = Date.now() - onAt;
        const violationId = violation!.id;
        report(`${fault}: violation ${violationId} opened ${seconds(openMs)} s after the switch went on`);
        expect(db.evidenceTracesWithSpans(violationId), 'evidence traces the shop exported').toBeGreaterThan(0);

        const holdUntil = Date.now() + HOLD_MS;
        while (Date.now() < holdUntil) {
          assertChildrenRunning();
          expect(assertOnlyExpected()?.id).toBe(violationId);
          expect(db.violation(violationId)?.closed_at, 'violation closed while the fault is on').toBeNull();
          await sleep(POLL_MS);
        }

        const offAt = await setFault(fault, false);
        faultOn = false;
        await pollUntil(`violation ${violationId} to close`, CLEAR_WATCH_MS, () => {
          expect(assertOnlyExpected()?.id).toBe(violationId);
          return db.violation(violationId)?.closed_at !== null;
        });
        const clearMs = Date.now() - offAt;
        report(`${fault}: time to open ${seconds(openMs)} s, Clear_Time ${seconds(clearMs)} s (limit ${CLEAR_LIMIT_MS / 1000} s)`);
        expect(clearMs, `Clear_Time of ${fault}`).toBeLessThanOrEqual(CLEAR_LIMIT_MS);

        await pollUntil('all three checks to pass again', RECOVER_TIMEOUT_MS, allPassing);
      } finally {
        if (faultOn) await setFault(fault, false).catch(() => undefined);
      }
    });
  }
});
