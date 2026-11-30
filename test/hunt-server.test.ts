import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { TraceSpan } from '../src/evaluator/types.js';
import {
  DEFAULT_HOST,
  DEFAULT_PORT,
  DEFAULT_SPECS_DIR,
  loadChecks,
  readConfig,
  startHuntServer,
  type HuntServerConfig,
  type LoadSummary,
  type RunningHunt,
} from '../src/hunt-server.js';
import type { Logger } from '../src/logger.js';
import { encodeSpans } from '../src/otlp/encoder.js';

const FIXTURE_REQUIREMENTS = new URL('./fixtures/requirements.md', import.meta.url);
const FIXTURE_BINDINGS = new URL('./fixtures/bindings.json', import.meta.url);
const TOKEN = 'hunt-test-ingest-token-7f3a';
const API_TOKEN = 'hunt-test-api-token-c41e';

const tempDirs: string[] = [];
const running: RunningHunt[] = [];

afterEach(async () => {
  for (const hunt of running.splice(0)) await hunt.close();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'spechunter-hunt-'));
  tempDirs.push(dir);
  return dir;
}

/** A temp workspace with the fixture spec nested under specs/, the binding file and a db path. */
function fixtureWorkspace(): { specsDir: string; bindingsFile: string; dbPath: string } {
  const root = tempDir();
  const specsDir = join(root, 'specs');
  mkdirSync(join(specsDir, 'demo-shop'), { recursive: true });
  copyFileSync(FIXTURE_REQUIREMENTS, join(specsDir, 'demo-shop', 'requirements.md'));
  writeFileSync(join(specsDir, 'demo-shop', 'design.md'), '# not a requirements file\n');
  const bindingsFile = join(root, 'bindings.json');
  copyFileSync(FIXTURE_BINDINGS, bindingsFile);
  return { specsDir, bindingsFile, dbPath: join(root, 'hunt.db') };
}

function capturingLogger(): Logger & { lines: string[] } {
  const lines: string[] = [];
  return {
    lines,
    info: (message) => lines.push(message),
    error: (message) => lines.push(message),
  };
}

function config(overrides: Partial<HuntServerConfig>): HuntServerConfig {
  return {
    specsDir: DEFAULT_SPECS_DIR,
    port: 0,
    host: '127.0.0.1',
    dbPath: ':memory:',
    lookbackMs: 300_000,
    settleMs: 10_000,
    bugfixOnOpen: false,
    bugfixDir: 'var/bugfix-specs',
    ...overrides,
  };
}

function expectConfig(result: ReturnType<typeof readConfig>): HuntServerConfig {
  if ('type' in result) throw new Error(`unexpected config error: ${result.message}`);
  return result;
}

function expectConfigError(result: ReturnType<typeof readConfig>): string {
  if (!('type' in result)) throw new Error('expected a config error');
  return result.message;
}

const BASE_ENV = { SPECHUNTER_BINDINGS_FILE: 'bindings.json' };

describe('readConfig', () => {
  it('applies the defaults when only the binding file is set', () => {
    expect(expectConfig(readConfig(BASE_ENV))).toEqual({
      specsDir: DEFAULT_SPECS_DIR,
      bindingsFile: 'bindings.json',
      port: DEFAULT_PORT,
      host: DEFAULT_HOST,
      dbPath: 'spechunter.db',
      lookbackMs: 300_000,
      settleMs: 10_000,
      bugfixOnOpen: false,
      bugfixDir: 'var/bugfix-specs',
    });
    expect(DEFAULT_PORT).toBe(4318);
  });

  it('reads every variable when set', () => {
    const result = expectConfig(
      readConfig({
        ...BASE_ENV,
        SPECHUNTER_SPECS_DIR: 'specs',
        SPECHUNTER_PORT: '9000',
        SPECHUNTER_HOST: '0.0.0.0',
        SPECHUNTER_DB_PATH: '/tmp/x.db',
        SPECHUNTER_INGEST_TOKEN: TOKEN,
      }),
    );
    expect(result).toMatchObject({
      specsDir: 'specs',
      port: 9000,
      host: '0.0.0.0',
      dbPath: '/tmp/x.db',
      ingestToken: TOKEN,
    });
  });

  it('treats an empty ingest token as unset', () => {
    expect(expectConfig(readConfig({ ...BASE_ENV, SPECHUNTER_INGEST_TOKEN: '' }))).not.toHaveProperty('ingestToken');
  });

  it('reads the API token, and treats an unset or empty one as unset (5.3)', () => {
    expect(expectConfig(readConfig({ ...BASE_ENV, SPECHUNTER_API_TOKEN: API_TOKEN })).apiToken).toBe(API_TOKEN);
    expect(expectConfig(readConfig(BASE_ENV))).not.toHaveProperty('apiToken');
    expect(expectConfig(readConfig({ ...BASE_ENV, SPECHUNTER_API_TOKEN: '' }))).not.toHaveProperty('apiToken');
  });

  it.each(['0', '4318', '65535'])('accepts port %j', (port) => {
    expect(expectConfig(readConfig({ ...BASE_ENV, SPECHUNTER_PORT: port })).port).toBe(Number(port));
  });

  it.each(['65536', '-1', 'abc', '80.5', ''])('rejects port %j naming the variable', (port) => {
    expect(expectConfigError(readConfig({ ...BASE_ENV, SPECHUNTER_PORT: port }))).toContain('SPECHUNTER_PORT');
  });

  it.each([{}, { SPECHUNTER_BINDINGS_FILE: '' }])('rejects a missing binding variable (%j)', (env) => {
    expect(expectConfigError(readConfig(env))).toBe('binding file not set: SPECHUNTER_BINDINGS_FILE');
  });

  it('passes valid lookback and settle values through', () => {
    const result = expectConfig(
      readConfig({ ...BASE_ENV, SPECHUNTER_LOOKBACK_MS: '50000', SPECHUNTER_SETTLE_MS: '2500' }),
    );
    expect(result.lookbackMs).toBe(50_000);
    expect(result.settleMs).toBe(2_500);
  });

  it('accepts 0 for the settle delay', () => {
    expect(expectConfig(readConfig({ ...BASE_ENV, SPECHUNTER_SETTLE_MS: '0' })).settleMs).toBe(0);
  });

  it.each(['-1', '1.5', '1e3', 'abc', '  5 ', '0'])('rejects lookback %j naming the variable', (value) => {
    expect(expectConfigError(readConfig({ ...BASE_ENV, SPECHUNTER_LOOKBACK_MS: value }))).toContain(
      'SPECHUNTER_LOOKBACK_MS',
    );
  });

  it.each(['-1', '1.5', '1e3', 'abc', '  5 '])('rejects settle delay %j naming the variable', (value) => {
    expect(expectConfigError(readConfig({ ...BASE_ENV, SPECHUNTER_SETTLE_MS: value }))).toContain(
      'SPECHUNTER_SETTLE_MS',
    );
  });
});

describe('loadChecks', () => {
  function load(specsDir: string, bindingsJson: string): ReturnType<typeof loadChecks> {
    return loadChecks(
      specsDir,
      bindingsJson,
      (path) => readFileSync(path, 'utf8'),
      () => ['demo-shop/design.md', 'demo-shop/requirements.md', 'other/requirements.md.bak'],
    );
  }

  it('compiles every requirements.md under the specs directory and summarises the counts', () => {
    const { specsDir, bindingsFile } = fixtureWorkspace();
    const result = load(specsDir, readFileSync(bindingsFile, 'utf8'));
    if ('type' in result) throw new Error(result.message);
    const summary: LoadSummary = result;

    expect(summary.files).toEqual([join(specsDir, 'demo-shop', 'requirements.md')]);
    expect(summary.counts).toEqual({ checks: 5, unobservable: 2, unbound: 1, parseErrors: 0, compileErrors: 0 });
    expect(summary.checks).toHaveLength(5);
    expect(summary.summary).toBe('compiled 5 checks; 2 unobservable, 1 unbound, 0 parse errors, 0 compile errors');
    expect(summary.errorLines).toEqual([]);
  });

  it('returns the binding error for an invalid binding file', () => {
    const { specsDir } = fixtureWorkspace();
    const result = load(specsDir, '{ not json');
    expect(result).toMatchObject({ type: expect.any(String) });
  });
});

describe('startHuntServer', () => {
  it('rejects with a message naming an unreadable binding file', async () => {
    const { specsDir, dbPath } = fixtureWorkspace();
    const missing = join(tempDir(), 'missing-bindings.json');
    await expect(
      startHuntServer(config({ specsDir, bindingsFile: missing, dbPath }), capturingLogger()),
    ).rejects.toThrow(`cannot load binding file ${missing}`);
  });

  it('rejects with a message naming an invalid binding file', async () => {
    const { specsDir, bindingsFile, dbPath } = fixtureWorkspace();
    writeFileSync(bindingsFile, '{"version": "1.0", "bindings": 42}');
    await expect(startHuntServer(config({ specsDir, bindingsFile, dbPath }), capturingLogger())).rejects.toThrow(
      `cannot load binding file ${bindingsFile}`,
    );
  });

  it('starts on port 0, logs the summary, and on close stops listening and closes the store', async () => {
    const { specsDir, bindingsFile, dbPath } = fixtureWorkspace();
    const log = capturingLogger();
    const hunt = await startHuntServer(config({ specsDir, bindingsFile, dbPath }), log);

    expect(hunt.port).toBeGreaterThan(0);
    expect(hunt.server.listening).toBe(true);
    expect(hunt.checks).toHaveLength(5);
    expect(log.lines).toContain('compiled 5 checks; 2 unobservable, 1 unbound, 0 parse errors, 0 compile errors');
    expect(hunt.store.latestStatus('anything')).toBeUndefined();

    await hunt.close();

    expect(hunt.server.listening).toBe(false);
    await expect(fetch(`http://127.0.0.1:${hunt.port}/v1/traces`, { method: 'POST' })).rejects.toThrow();
    expect(() => hunt.store.latestStatus('anything')).toThrow();
  });

  it('never logs the ingest token across start-up, a 401 and a 200 request', async () => {
    const { specsDir, bindingsFile, dbPath } = fixtureWorkspace();
    const log = capturingLogger();
    const hunt = await startHuntServer(config({ specsDir, bindingsFile, dbPath, ingestToken: TOKEN }), log);
    running.push(hunt);

    const span: TraceSpan = {
      traceId: '0af7651916cd43dd8448eb211c80319c',
      spanId: 'b7ad6b7169203331',
      spanName: 'GET /products/:id',
      startTime: 1_700_000_000_000,
      endTime: 1_700_000_000_120,
      status: 'OK',
      attributes: {},
    };
    const url = `http://127.0.0.1:${hunt.port}/v1/traces`;
    const body = encodeSpans([span], 'json') as string;

    const denied = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer wrong-token' },
      body,
    });
    expect(denied.status).toBe(401);
    await denied.text();

    const accepted = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
      body,
    });
    expect(accepted.status).toBe(200);
    await accepted.text();

    expect(hunt.store.spansByEndTime({ from: 0, to: Infinity, fromInclusive: true, toInclusive: true })).toEqual([
      span,
    ]);
    expect(log.lines.some((line) => line.includes('ingest token: set'))).toBe(true);
    expect(log.lines.some((line) => line.includes('401'))).toBe(true);
    expect(log.lines.filter((line) => line.includes(TOKEN))).toEqual([]);
  });

  it('logs whether the API token is set, never its value (5.6)', async () => {
    const { specsDir, bindingsFile, dbPath } = fixtureWorkspace();

    const withToken = capturingLogger();
    const first = await startHuntServer(config({ specsDir, bindingsFile, dbPath, apiToken: API_TOKEN }), withToken);
    await first.close();
    expect(withToken.lines.some((line) => line.includes('api token: set'))).toBe(true);
    expect(withToken.lines.filter((line) => line.includes(API_TOKEN))).toEqual([]);

    const withoutToken = capturingLogger();
    const second = await startHuntServer(config({ specsDir, bindingsFile, dbPath }), withoutToken);
    await second.close();
    expect(withoutToken.lines.some((line) => line.includes('api token: not set'))).toBe(true);
  });
});
