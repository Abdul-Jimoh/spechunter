import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { LatencyCheck } from '../../src/checks/types.js';
import { OVERWRITE_NOTE, runBugfixCli, USAGE, type BugfixCliOutcome } from '../../src/cli/bugfix.js';
import type { TraceSpan } from '../../src/evaluator/types.js';
import { readConfig, startHuntServer, type RunningHunt } from '../../src/hunt-server.js';
import { findSpechunterRoot, OWN_ROOT_REFUSAL } from '../../src/bugfix/write-files.js';

const API_TOKEN = 'bugfix-cli-test-token-5d81';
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
const SPECHUNTER_ROOT = findSpechunterRoot();

const tempDirs: string[] = [];
const running: RunningHunt[] = [];

afterEach(async () => {
  for (const hunt of running.splice(0)) await hunt.close();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  // Real path, because the CLI prints real paths and macOS's tmpdir sits behind a /private symlink.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'spechunter-bugfix-cli-')));
  tempDirs.push(dir);
  return dir;
}

/** A hunt server on port 0 over a store seeded with one open latency Violation. */
async function seededHunt(): Promise<{ url: string; violationId: number; root: string }> {
  const root = tempDir();
  const specsDir = join(root, 'specs');
  mkdirSync(join(specsDir, 'demo-shop'), { recursive: true });
  copyFileSync(FIXTURE_REQUIREMENTS, join(specsDir, 'demo-shop', 'requirements.md'));
  const bindingsFile = join(root, 'bindings.json');
  copyFileSync(FIXTURE_BINDINGS, bindingsFile);
  const config = readConfig({
    SPECHUNTER_SPECS_DIR: specsDir,
    SPECHUNTER_BINDINGS_FILE: bindingsFile,
    SPECHUNTER_DB_PATH: join(root, 'hunt.db'),
    SPECHUNTER_PORT: '0',
    SPECHUNTER_SETTLE_MS: String(SETTLE_MS),
    SPECHUNTER_API_TOKEN: API_TOKEN,
  });
  if ('type' in config) throw new Error(config.message);
  const silent = { info: () => {}, error: () => {} };
  const hunt = await startHuntServer(config, silent, { now: () => SPAN_END + SETTLE_MS + 1_000 });
  running.push(hunt);
  const check = hunt.checks.find(
    (c): c is LatencyCheck => c.type === 'latency' && c.spanBinding.spanName === PRODUCT_PAGE,
  )!;
  hunt.store.insertSpans([SLOW_SPAN]);
  hunt.runner.evaluateNow(check.id);
  const open = hunt.store.openViolation(check.id);
  if (open === undefined) throw new Error('no violation opened');
  return { url: `http://127.0.0.1:${hunt.port}`, violationId: open.id, root };
}

function run(argv: string[], env: Record<string, string>, cwd = SPECHUNTER_ROOT): Promise<BugfixCliOutcome> {
  return runBugfixCli(argv, env, { cwd, spechunterRoot: SPECHUNTER_ROOT });
}

function expectNoToken(outcome: BugfixCliOutcome): void {
  for (const line of [...outcome.stdout, ...outcome.stderr]) expect(line).not.toContain(API_TOKEN);
}

async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

describe('Bugfix_CLI', () => {
  it('writes the Bugfix_Spec under the Bugfix_Dir and prints each path (13.1)', async () => {
    const { url, violationId } = await seededHunt();
    const bugfixDir = join(tempDir(), 'bugfix-specs');
    const outcome = await run([String(violationId)], {
      SPECHUNTER_URL: url,
      SPECHUNTER_API_TOKEN: API_TOKEN,
      SPECHUNTER_BUGFIX_DIR: bugfixDir,
    });
    expect(outcome.stderr).toEqual([]);
    expect(outcome.exitCode).toBe(0);
    const specsRoot = join(bugfixDir, '.kiro', 'specs');
    const [folder] = readdirSync(specsRoot);
    const folderPath = join(specsRoot, folder!);
    expect(outcome.stdout.sort()).toEqual([join(folderPath, '.config.kiro'), join(folderPath, 'bugfix.md')]);
    const bugfix = readFileSync(join(folderPath, 'bugfix.md'), 'utf8');
    expect(bugfix).toContain('respond within 2 seconds');
    expect(bugfix).toContain(SLOW_SPAN.traceId);
  });

  it('resolves a relative Bugfix_Dir against the working directory', async () => {
    const { url, violationId } = await seededHunt();
    const cwd = tempDir();
    const outcome = await run([String(violationId)], { SPECHUNTER_URL: url, SPECHUNTER_API_TOKEN: API_TOKEN }, cwd);
    expect(outcome.exitCode).toBe(0);
    for (const path of outcome.stdout) expect(path.startsWith(join(cwd, 'var', 'bugfix-specs', '.kiro', 'specs'))).toBe(true);
  });

  it('leaves an existing folder alone and prints its paths with the --overwrite note (13.7)', async () => {
    const { url, violationId } = await seededHunt();
    const env = { SPECHUNTER_URL: url, SPECHUNTER_API_TOKEN: API_TOKEN, SPECHUNTER_BUGFIX_DIR: tempDir() };
    const first = await run([String(violationId)], env);
    const bugfixPath = first.stdout.find((p) => p.endsWith('bugfix.md'))!;
    writeFileSync(bugfixPath, 'edited by hand\n');
    const second = await run([String(violationId)], env);
    expect(second.exitCode).toBe(0);
    expect(second.stdout.sort()).toEqual([...first.stdout].sort());
    expect(second.stderr).toEqual([OVERWRITE_NOTE]);
    expect(readFileSync(bugfixPath, 'utf8')).toBe('edited by hand\n');
  });

  it.each([
    ['after the id', (id: string) => [id, '--overwrite']],
    ['before the id', (id: string) => ['--overwrite', id]],
  ])('with --overwrite %s replaces only bugfix.md and .config.kiro (13.8)', async (_name, args) => {
    const { url, violationId } = await seededHunt();
    const env = { SPECHUNTER_URL: url, SPECHUNTER_API_TOKEN: API_TOKEN, SPECHUNTER_BUGFIX_DIR: tempDir() };
    const first = await run([String(violationId)], env);
    const bugfixPath = first.stdout.find((p) => p.endsWith('bugfix.md'))!;
    const original = readFileSync(bugfixPath, 'utf8');
    writeFileSync(bugfixPath, 'edited by hand\n');
    const notesPath = join(bugfixPath, '..', 'notes.md');
    writeFileSync(notesPath, 'my notes\n');
    const outcome = await run(args(String(violationId)), env);
    expect(outcome.exitCode).toBe(0);
    expect(outcome.stderr).toEqual([]);
    expect(outcome.stdout.sort()).toEqual([...first.stdout].sort());
    expect(readFileSync(bugfixPath, 'utf8')).toBe(original);
    expect(readFileSync(notesPath, 'utf8')).toBe('my notes\n');
    expect(readdirSync(join(bugfixPath, '..')).sort()).toEqual(['.config.kiro', 'bugfix.md', 'notes.md']);
  });

  it.each([
    ['no argument', []],
    ['only --overwrite', ['--overwrite']],
    ['zero', ['0']],
    ['a negative number', ['-1']],
    ['a decimal', ['1.5']],
    ['a word', ['abc']],
    ['an unknown flag', ['--force']],
    ['two ids', ['1', '2']],
    ['a number past the safe range', ['9007199254740993']],
  ])('prints usage and exits 2 for %s (13.2)', async (_name, argv) => {
    const bugfixDir = join(tempDir(), 'bugfix-specs');
    const outcome = await run(argv, { SPECHUNTER_API_TOKEN: API_TOKEN, SPECHUNTER_BUGFIX_DIR: bugfixDir });
    expect(outcome.exitCode).toBe(2);
    expect(outcome.stderr).toContain(USAGE);
    expect(outcome.stdout).toEqual([]);
    expect(existsSync(bugfixDir)).toBe(false);
  });

  it('prints an error status without the token and exits 1 (13.3)', async () => {
    const { url, violationId } = await seededHunt();
    const bugfixDir = join(tempDir(), 'bugfix-specs');
    const env = { SPECHUNTER_URL: url, SPECHUNTER_API_TOKEN: API_TOKEN, SPECHUNTER_BUGFIX_DIR: bugfixDir };
    const missing = await run([String(violationId + 1000)], env);
    expect(missing.exitCode).toBe(1);
    expect(missing.stdout).toEqual([]);
    expect(missing.stderr).toHaveLength(1);
    expect(missing.stderr[0]).toContain(`Hunt API at ${url} answered 404`);
    expectNoToken(missing);

    const wrongToken = await run([String(violationId)], { ...env, SPECHUNTER_API_TOKEN: `${API_TOKEN}-wrong` });
    expect(wrongToken.exitCode).toBe(1);
    expect(wrongToken.stderr[0]).toContain('answered 401');
    expect(wrongToken.stderr.join('\n')).not.toContain(`${API_TOKEN}-wrong`);
    expect(existsSync(bugfixDir)).toBe(false);
  });

  it('prints the connection error for an unreachable URL without the token and exits 1 (13.3)', async () => {
    const url = `http://127.0.0.1:${await closedPort()}`;
    const bugfixDir = join(tempDir(), 'bugfix-specs');
    const outcome = await run(['1'], { SPECHUNTER_URL: url, SPECHUNTER_API_TOKEN: API_TOKEN, SPECHUNTER_BUGFIX_DIR: bugfixDir });
    expect(outcome.exitCode).toBe(1);
    expect(outcome.stdout).toEqual([]);
    expect(outcome.stderr).toHaveLength(1);
    expect(outcome.stderr[0]).toContain(`Hunt API at ${url} could not be reached`);
    expect(outcome.stderr[0]).toContain('ECONNREFUSED');
    expectNoToken(outcome);
    expect(existsSync(bugfixDir)).toBe(false);
  });

  it('refuses SpecHunter’s own repository root as the Bugfix_Dir and exits 1 (13.9)', async () => {
    const { url, violationId } = await seededHunt();
    const outcome = await run([String(violationId)], {
      SPECHUNTER_URL: url,
      SPECHUNTER_API_TOKEN: API_TOKEN,
      SPECHUNTER_BUGFIX_DIR: SPECHUNTER_ROOT,
    });
    expect(outcome.exitCode).toBe(1);
    expect(outcome.stderr).toEqual([OWN_ROOT_REFUSAL]);
    expect(outcome.stdout).toEqual([]);
  });

  it('exits 1 naming the variable when the token is unset or the URL is not http', async () => {
    const unset = await run(['1'], { SPECHUNTER_API_TOKEN: '' });
    expect(unset).toMatchObject({ exitCode: 1, stderr: ['SPECHUNTER_API_TOKEN is not set'] });
    const badUrl = await run(['1'], { SPECHUNTER_URL: 'ftp://example.test', SPECHUNTER_API_TOKEN: API_TOKEN });
    expect(badUrl).toMatchObject({ exitCode: 1, stderr: ['SPECHUNTER_URL must be an http or https URL'] });
    const withPassword = await run(['1'], {
      SPECHUNTER_URL: 'http://user:secret@127.0.0.1:1',
      SPECHUNTER_API_TOKEN: API_TOKEN,
    });
    expect(withPassword.exitCode).toBe(1);
    expect(withPassword.stderr.join('\n')).not.toContain('secret');
  });
});
