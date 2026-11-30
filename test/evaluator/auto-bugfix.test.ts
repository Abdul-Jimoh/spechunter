import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { LatencyCheck } from '../../src/checks/types.js';
import { createRunner } from '../../src/evaluator/runner.js';
import type { TraceSpan } from '../../src/evaluator/types.js';
import { readConfig, startHuntServer, type HuntServerConfig, type RunningHunt } from '../../src/hunt-server.js';
import type { Logger } from '../../src/logger.js';
import { openHuntStore } from '../../src/store/store.js';

const FIXTURE_REQUIREMENTS = new URL('../fixtures/requirements.md', import.meta.url);
const FIXTURE_BINDINGS = new URL('../fixtures/bindings.json', import.meta.url);
const PRODUCT_PAGE = 'GET /products/:id';
const SETTLE_MS = 10_000;
const SPAN_END = 1_700_000_003_500;
// "respond within 2 seconds": a 3.5 s product page span breaks it.
const SLOW_SPAN: TraceSpan = {
  traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
  spanId: '00f067aa0ba902b7',
  spanName: PRODUCT_PAGE,
  startTime: SPAN_END - 3_500,
  endTime: SPAN_END,
  status: 'OK',
  attributes: { 'http.route': '/products/:id' },
};

const tempDirs: string[] = [];
const running: RunningHunt[] = [];

afterEach(async () => {
  for (const hunt of running.splice(0)) await hunt.close();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function capturingLogger(): Logger & { lines: string[] } {
  const lines: string[] = [];
  return { lines, info: (message) => lines.push(message), error: (message) => lines.push(message) };
}

/** A temp workspace with the fixture spec, the binding file, a db path and a Bugfix_Dir that does not exist yet. */
function workspace(): { env: Record<string, string>; bugfixDir: string; root: string } {
  const root = mkdtempSync(join(tmpdir(), 'spechunter-auto-bugfix-'));
  tempDirs.push(root);
  const specsDir = join(root, 'specs');
  mkdirSync(join(specsDir, 'demo-shop'), { recursive: true });
  copyFileSync(FIXTURE_REQUIREMENTS, join(specsDir, 'demo-shop', 'requirements.md'));
  const bindingsFile = join(root, 'bindings.json');
  copyFileSync(FIXTURE_BINDINGS, bindingsFile);
  const bugfixDir = join(root, 'bugfix-specs');
  return {
    root,
    bugfixDir,
    env: {
      SPECHUNTER_SPECS_DIR: specsDir,
      SPECHUNTER_BINDINGS_FILE: bindingsFile,
      SPECHUNTER_DB_PATH: join(root, 'hunt.db'),
      SPECHUNTER_PORT: '0',
      SPECHUNTER_SETTLE_MS: String(SETTLE_MS),
      SPECHUNTER_BUGFIX_DIR: bugfixDir,
    },
  };
}

function configOf(env: Record<string, string>): HuntServerConfig {
  const config = readConfig(env);
  if ('type' in config) throw new Error(config.message);
  return config;
}

/** Starts the hunt with a fixed clock past the settle delay, stores the slow span and evaluates once. */
async function openViolation(config: HuntServerConfig, log: Logger) {
  let clock = SPAN_END + SETTLE_MS + 1_000;
  const hunt = await startHuntServer(config, log, { now: () => clock });
  running.push(hunt);
  const check = hunt.checks.find(
    (c): c is LatencyCheck => c.type === 'latency' && c.spanBinding.spanName === PRODUCT_PAGE,
  )!;
  hunt.store.insertSpans([SLOW_SPAN]);
  hunt.runner.evaluateNow(check.id);
  const open = hunt.store.openViolation(check.id);
  expect(open).toBeDefined();
  return { hunt, checkId: check.id, violationId: open!.id, advance: (ms: number) => (clock += ms) };
}

async function turns(n: number): Promise<void> {
  for (let i = 0; i < n; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
}

describe('Auto_Bugfix', () => {
  it('writes the Bugfix_Spec under the Bugfix_Dir when a Violation opens and the switch is 1', async () => {
    const { env, bugfixDir } = workspace();
    const log = capturingLogger();
    const { hunt, violationId } = await openViolation(configOf({ ...env, SPECHUNTER_BUGFIX_ON_OPEN: '1' }), log);
    await hunt.bugfixIdle();

    const specsRoot = join(bugfixDir, '.kiro', 'specs');
    const folders = readdirSync(specsRoot);
    expect(folders).toHaveLength(1);
    const folder = join(specsRoot, folders[0]!);
    expect(readdirSync(folder).sort()).toEqual(['.config.kiro', 'bugfix.md']);
    const bugfix = readFileSync(join(folder, 'bugfix.md'), 'utf8');
    expect(bugfix).toContain('respond within 2 seconds');
    expect(bugfix).toContain(SLOW_SPAN.traceId);
    expect(log.lines.some((line) => line.startsWith(`auto bugfix for violation ${violationId}: wrote `))).toBe(true);
  });

  it.each([
    ['unset', undefined],
    ['0', '0'],
    ['true', 'true'],
    ['" 1"', ' 1'],
    ['empty', ''],
  ])('writes nothing when SPECHUNTER_BUGFIX_ON_OPEN is %s', async (_label, value) => {
    const { env, bugfixDir } = workspace();
    const withSwitch = value === undefined ? env : { ...env, SPECHUNTER_BUGFIX_ON_OPEN: value };
    const config = configOf(withSwitch);
    expect(config.bugfixOnOpen).toBe(false);
    const log = capturingLogger();
    const { hunt } = await openViolation(config, log);
    await hunt.bugfixIdle();
    await turns(20);
    expect(existsSync(bugfixDir)).toBe(false);
    expect(log.lines.some((line) => line.startsWith('auto bugfix'))).toBe(false);
  });

  it('logs a failing write with the Violation_Id and keeps evaluating', async () => {
    const { env, root } = workspace();
    const blocker = join(root, 'not-a-dir');
    writeFileSync(blocker, 'a file where the Bugfix_Dir should be\n');
    const config = configOf({ ...env, SPECHUNTER_BUGFIX_ON_OPEN: '1', SPECHUNTER_BUGFIX_DIR: join(blocker, 'sub') });
    const log = capturingLogger();
    const { hunt, checkId, violationId, advance } = await openViolation(config, log);
    await hunt.bugfixIdle();

    const failure = log.lines.find((line) => line.startsWith(`auto bugfix for violation ${violationId}: `));
    expect(failure).toBeDefined();
    expect(failure).toContain('ENOTDIR');

    // Past the lookback the slow span leaves the window, so the next evaluation passes and closes the Violation.
    advance(400_000);
    hunt.runner.evaluateNow(checkId);
    expect(hunt.store.latestStatus(checkId)).toBe('pass');
    expect(hunt.store.openViolation(checkId)).toBeUndefined();
  });

  it('reads the Bugfix_Dir default and treats an empty SPECHUNTER_REPO_DIR as unset', () => {
    const base = { SPECHUNTER_BINDINGS_FILE: 'bindings.json' };
    expect(configOf(base)).toMatchObject({ bugfixOnOpen: false, bugfixDir: 'var/bugfix-specs' });
    expect(configOf({ ...base, SPECHUNTER_BUGFIX_DIR: '' }).bugfixDir).toBe('var/bugfix-specs');
    expect(configOf({ ...base, SPECHUNTER_REPO_DIR: '' })).not.toHaveProperty('repoDir');
    expect(configOf({ ...base, SPECHUNTER_REPO_DIR: '/src/shop' }).repoDir).toBe('/src/shop');
    expect(configOf({ ...base, SPECHUNTER_BUGFIX_ON_OPEN: '1' }).bugfixOnOpen).toBe(true);
  });
});

describe('runner onViolationOpened', () => {
  it('is called after the opening transaction, and a throwing callback is logged without undoing the evaluation', async () => {
    const config = configOf(workspace().env);
    // Only the checks are needed here; the store below is a separate in-memory one.
    const hunt = await startHuntServer(config, capturingLogger());
    running.push(hunt);
    const check = hunt.checks.find(
      (c): c is LatencyCheck => c.type === 'latency' && c.spanBinding.spanName === PRODUCT_PAGE,
    )!;

    const store = openHuntStore(':memory:');
    const log = capturingLogger();
    const seen: { id: number; committed: boolean }[] = [];
    const runner = createRunner({
      store,
      now: () => SPAN_END + SETTLE_MS + 1_000,
      settleMs: SETTLE_MS,
      log,
      onViolationOpened: (id) => {
        seen.push({ id, committed: store.openViolation(check.id)?.id === id });
        throw new Error('callback on fire');
      },
    });
    runner.setChecks([check]);
    store.insertSpans([SLOW_SPAN]);
    runner.evaluateNow(check.id);
    // A second violating evaluation keeps the same Violation open, so the callback is not called again.
    runner.evaluateNow(check.id);

    const open = store.openViolation(check.id);
    expect(open).toBeDefined();
    expect(seen).toEqual([{ id: open!.id, committed: true }]);
    expect(store.latestStatus(check.id)).toBe('violation');
    expect(log.lines).toContain(`check ${check.id}: violation ${open!.id} opened callback: callback on fire`);
    store.close();
  });
});
