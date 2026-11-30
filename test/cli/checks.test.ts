import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runChecksCli, USAGE, type ChecksIo } from '../../src/cli/checks.js';

const realRoot = fileURLToPath(new URL('../..', import.meta.url));
const ROOT = '/repo';

interface MemoryIo extends ChecksIo {
  reads: string[];
}

/** A file system of absolute paths; records every read. ChecksIo has no write method, so nothing can be written. */
function memoryIo(files: Record<string, string>, cwd = ROOT): MemoryIo {
  const reads: string[] = [];
  return {
    cwd,
    repoRoot: ROOT,
    reads,
    readFile(path) {
      reads.push(path);
      const text = files[path];
      if (text === undefined) throw new Error(`ENOENT: no such file or directory, open '${path}'`);
      return text;
    },
    isFile: (path) => Object.hasOwn(files, path),
  };
}

const LATENCY_SPEC = [
  '# Requirements Document',
  '',
  '## Requirements',
  '',
  '### Requirement 1: Pages',
  '',
  '#### Acceptance Criteria',
  '',
  '1. WHEN a product page is requested, THE Shop SHALL respond within 2 seconds',
  '',
].join('\n');

const PAGE_BINDINGS = JSON.stringify({
  version: '1.0',
  bindings: { 'product page': { spanName: 'GET /products/:id' } },
});

const SPEC_PATH = `${ROOT}/.kiro/specs/shop/requirements.md`;

describe('Checks_CLI usage (1.7)', () => {
  const io = () => memoryIo({ [SPEC_PATH]: LATENCY_SPEC, [`${ROOT}/spec-bindings.json`]: '{}' });

  it.each([
    ['no argument', []],
    ['two arguments', [SPEC_PATH, SPEC_PATH]],
    ['a missing file', ['.kiro/specs/other/requirements.md']],
    ['a file not named requirements.md', ['.kiro/specs/shop/design.md']],
  ])('prints usage and exits 2 for %s', (_name, argv) => {
    const memory = io();
    const outcome = runChecksCli(argv, memory);
    expect(outcome.exitCode).toBe(2);
    expect(outcome.stderr).toContain(USAGE);
    expect(outcome.stdout).toEqual([]);
    expect(memory.reads).toEqual([]);
  });

  it('rejects a directory named requirements.md', () => {
    const memory = memoryIo({ [`${ROOT}/spec-bindings.json`]: '{}' });
    expect(runChecksCli(['.kiro/specs/shop/requirements.md'], memory).exitCode).toBe(2);
  });
});

describe('Checks_CLI load failures (1.8)', () => {
  it.each([
    ['a missing map', {}],
    ['a map that is not JSON', { [`${ROOT}/spec-bindings.json`]: '{ nope' }],
    ['a map with a non-string value', { [`${ROOT}/spec-bindings.json`]: '{"shop": 3}' }],
    ['a map that is an array', { [`${ROOT}/spec-bindings.json`]: '[]' }],
  ])('names spec-bindings.json and exits 2 for %s', (_name, extra: Record<string, string>) => {
    const outcome = runChecksCli([SPEC_PATH], memoryIo({ [SPEC_PATH]: LATENCY_SPEC, ...extra }));
    expect(outcome.exitCode).toBe(2);
    expect(outcome.stderr).toHaveLength(1);
    expect(outcome.stderr[0]).toMatch(/^cannot load spec-bindings\.json: /);
  });

  it.each([
    ['missing', undefined],
    ['not valid JSON', '{ nope'],
    ['not a binding file', '{"version":"1.0"}'],
  ])('names the mapped binding file and exits 2 when it is %s', (_name, bindings) => {
    const files: Record<string, string> = {
      [SPEC_PATH]: LATENCY_SPEC,
      [`${ROOT}/spec-bindings.json`]: '{"shop": "shop/bindings.json"}',
    };
    if (bindings !== undefined) files[`${ROOT}/shop/bindings.json`] = bindings;
    const outcome = runChecksCli([SPEC_PATH], memoryIo(files));
    expect(outcome.exitCode).toBe(2);
    expect(outcome.stderr[0]).toMatch(/^cannot load binding file shop\/bindings\.json: /);
  });
});

describe('Checks_CLI binding file choice', () => {
  it('compiles with an empty binding file and says so when the spec has no mapping (1.4)', () => {
    const outcome = runChecksCli(
      [SPEC_PATH],
      memoryIo({ [SPEC_PATH]: LATENCY_SPEC, [`${ROOT}/spec-bindings.json`]: '{"other": "x.json"}' }),
    );
    expect(outcome.exitCode).toBe(0);
    expect(outcome.stdout).toEqual([
      'no binding file is mapped for spec "shop" in spec-bindings.json',
      'compiled .kiro/specs/shop/requirements.md with an empty binding file',
      'latency checks: none',
      'error-rate checks: none',
      'sequence checks: none',
      'unobservable requirements: 0',
      'unbound phrases:',
      '  "a product page is requested" (criterion 1.1)',
      'parse errors: 0',
      'compile errors: 0',
    ]);
  });

  it('uses the mapped binding file, resolves the argument against cwd, and reads only three files (1.3, 1.9)', () => {
    const memory = memoryIo(
      {
        [SPEC_PATH]: LATENCY_SPEC,
        [`${ROOT}/spec-bindings.json`]: '{"other": "other.json", "shop": "shop/bindings.json"}',
        [`${ROOT}/shop/bindings.json`]: PAGE_BINDINGS,
        [`${ROOT}/other.json`]: '{}',
      },
      `${ROOT}/.kiro/specs`,
    );
    const outcome = runChecksCli(['shop/requirements.md'], memory);
    expect(outcome.exitCode).toBe(0);
    expect(outcome.stdout[0]).toBe('compiled shop/requirements.md with shop/bindings.json');
    expect(outcome.stdout).toContain('latency checks: 1.1');
    expect(outcome.stdout).toContain('unbound phrases: none');
    expect([...new Set(memory.reads)].sort()).toEqual(
      [SPEC_PATH, `${ROOT}/spec-bindings.json`, `${ROOT}/shop/bindings.json`].sort(),
    );
  });

  it('exits 1 after the summary when the file has a parse error (1.5)', () => {
    const broken = LATENCY_SPEC.replace('THE Shop SHALL respond within 2 seconds', 'THE Shop respond quickly');
    const outcome = runChecksCli(
      [SPEC_PATH],
      memoryIo({
        [SPEC_PATH]: broken,
        [`${ROOT}/spec-bindings.json`]: '{"shop": "b.json"}',
        [`${ROOT}/b.json`]: PAGE_BINDINGS,
      }),
    );
    expect(outcome.exitCode).toBe(1);
    expect(outcome.stdout).toContain('parse errors: 1');
    expect(outcome.stdout.some((l) => l.startsWith('  parse error in .kiro/specs/shop/requirements.md:9'))).toBe(true);
    expect(outcome.stdout.at(-1)).toBe('compile errors: 0');
  });
});

describe('Checks_CLI on the demo-shop spec', () => {
  it('prints the summary of design.md section 2 (1.1, 1.6, 1.10)', () => {
    const files: Record<string, string> = {};
    for (const rel of ['spec-bindings.json', 'demo/shop/bindings.json', '.kiro/specs/demo-shop/requirements.md']) {
      files[`${ROOT}/${rel}`] = readFileSync(join(realRoot, rel), 'utf8');
    }
    expect(JSON.parse(files[`${ROOT}/spec-bindings.json`] ?? '')).toEqual({ 'demo-shop': 'demo/shop/bindings.json' });

    const memory = memoryIo(files);
    const outcome = runChecksCli(['.kiro/specs/demo-shop/requirements.md'], memory);
    expect(outcome).toEqual({
      exitCode: 0,
      stderr: [],
      stdout: [
        'compiled .kiro/specs/demo-shop/requirements.md with demo/shop/bindings.json',
        'latency checks: 6.1',
        'error-rate checks: 6.2',
        'sequence checks: 6.3',
        'unobservable requirements: 76',
        'unbound phrases: none',
        'parse errors: 0',
        'compile errors: 0',
      ],
    });
    expect(new Set(memory.reads).size).toBe(3);
  });
});
