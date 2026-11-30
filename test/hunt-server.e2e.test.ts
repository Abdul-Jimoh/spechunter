import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { LatencyCheck } from '../src/checks/types.js';
import type { TraceSpan } from '../src/evaluator/types.js';
import { startHuntServer, type RunningHunt } from '../src/hunt-server.js';
import type { Logger } from '../src/logger.js';
import { encodeSpans } from '../src/otlp/encoder.js';
import type { HuntStore } from '../src/store/store.js';

const FIXTURE_REQUIREMENTS = new URL('./fixtures/requirements.md', import.meta.url);
const FIXTURE_BINDINGS = new URL('./fixtures/bindings.json', import.meta.url);

const PRODUCT_PAGE = 'GET /products/:id';
const SETTLE_MS = 10_000;
const LOOKBACK_MS = 300_000;
const SPAN_END = 1_700_000_003_500;

const tempDirs: string[] = [];
const running: RunningHunt[] = [];

afterEach(async () => {
  for (const hunt of running.splice(0)) await hunt.close();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const quietLogger: Logger = { info: () => {}, error: () => {} };

/** Waits on setImmediate turns, not wall-clock sleeps, until `done` holds or the turn budget runs out. */
async function untilTurns(done: () => boolean, maxTurns = 1_000): Promise<void> {
  for (let i = 0; i < maxTurns && !done(); i += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  if (!done()) throw new Error(`condition not met after ${maxTurns} event-loop turns`);
}

function historyLength(store: HuntStore, checkId: string): number {
  return store.history(checkId).length;
}

describe('hunt server end to end', () => {
  it('opens a violation citing the posted trace when a product page span breaks its latency check', async () => {
    const root = mkdtempSync(join(tmpdir(), 'spechunter-e2e-'));
    tempDirs.push(root);
    const specsDir = join(root, 'specs');
    mkdirSync(join(specsDir, 'demo-shop'), { recursive: true });
    copyFileSync(FIXTURE_REQUIREMENTS, join(specsDir, 'demo-shop', 'requirements.md'));
    const bindingsFile = join(root, 'bindings.json');
    copyFileSync(FIXTURE_BINDINGS, bindingsFile);

    // Before the settle delay has passed, T = clock − settle sits before the span's end, so it is outside the window.
    let clock = SPAN_END + 1_000;
    const hunt = await startHuntServer(
      {
        specsDir,
        bindingsFile,
        port: 0,
        host: '127.0.0.1',
        dbPath: join(root, 'hunt.db'),
        lookbackMs: LOOKBACK_MS,
        settleMs: SETTLE_MS,
        bugfixOnOpen: false,
        bugfixDir: join(root, 'bugfix-specs'),
      },
      quietLogger,
      { now: () => clock },
    );
    running.push(hunt);

    const latency = hunt.checks.find(
      (check): check is LatencyCheck => check.type === 'latency' && check.spanBinding.spanName === PRODUCT_PAGE,
    );
    expect(latency).toBeDefined();
    const checkId = latency!.id;

    // "respond within 2 seconds": a 3.5 s product page span breaks it.
    const span: TraceSpan = {
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      spanId: '00f067aa0ba902b7',
      spanName: PRODUCT_PAGE,
      startTime: SPAN_END - 3_500,
      endTime: SPAN_END,
      status: 'OK',
      attributes: { 'http.route': '/products/:id' },
    };

    const response = await fetch(`http://127.0.0.1:${hunt.port}/v1/traces`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: encodeSpans([span], 'json') as string,
    });
    expect(response.status).toBe(200);
    await response.text();

    // The receiver's onStored drain runs after the response; it evaluates before the span has settled.
    await untilTurns(() => historyLength(hunt.store, checkId) >= 1);
    expect(hunt.store.history(checkId)[0]).toEqual({
      checkId,
      evaluationTime: SPAN_END + 1_000 - SETTLE_MS,
      status: 'pass',
    });
    expect(hunt.store.openViolation(checkId)).toBeUndefined();

    clock = SPAN_END + SETTLE_MS + 1_000;
    const before = historyLength(hunt.store, checkId);
    hunt.runner.spansStored(new Set([PRODUCT_PAGE]));
    await untilTurns(() => historyLength(hunt.store, checkId) > before);

    expect(hunt.store.latestStatus(checkId)).toBe('violation');
    const open = hunt.store.openViolation(checkId);
    expect(open).toBeDefined();
    expect(open!.openedAt).toBe(SPAN_END + 1_000);
    expect(open!.closedAt).toBeUndefined();
    expect(open!.evidenceTraceIds).toContain(span.traceId);
    expect(open!.evidenceSpanKeys).toContainEqual({ traceId: span.traceId, spanId: span.spanId });
  });
});
