import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CheckDetail, CheckItem, ViolationDetail } from '../../src/api/types.js';
import { generateBugfixSpec, type ReportSource } from '../../src/bugfix/generate.js';
import { UnknownCheckError } from '../../src/bugfix/report.js';
import { findSpechunterRoot, OWN_ROOT_REFUSAL, writeBugfixFiles } from '../../src/bugfix/write-files.js';
import type { RenderedBugfixSpec } from '../../src/bugfix/writer.js';

const FOLDER = 'fix-demo-shop-6-1-violation-5';

function rendered(tag: string): RenderedBugfixSpec {
  return {
    folder: FOLDER,
    files: [
      { name: 'bugfix.md', content: `# Bugfix Requirements Document ${tag}\n` },
      { name: '.config.kiro', content: `{"specId": "${tag}"}\n` },
    ],
  };
}

let base: string;
let ownRoot: string;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'spechunter-write-')));
  ownRoot = join(base, 'own');
  await mkdir(ownRoot);
  await writeFile(join(ownRoot, 'package.json'), '{"name": "spechunter"}\n');
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

async function listTree(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true });
  return entries.map(String).sort();
}

describe('findSpechunterRoot', () => {
  it('finds the directory of the package.json named spechunter', () => {
    const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
    expect(findSpechunterRoot()).toBe(repo);
    expect(findSpechunterRoot(join(ownRoot, 'a', 'b'))).toBe(ownRoot);
  });
});

describe('writeBugfixFiles', () => {
  it("refuses SpecHunter's own root, by path, by .. and through a symlink, writing nothing", async () => {
    const link = join(base, 'link');
    await symlink(ownRoot, link);
    for (const bugfixDir of [ownRoot, join(ownRoot, 'sub', '..'), link]) {
      const outcome = await writeBugfixFiles(rendered('a'), { bugfixDir, overwrite: true, spechunterRoot: ownRoot });
      expect(outcome).toEqual({ status: 'refused', message: OWN_ROOT_REFUSAL });
    }
    expect(await listTree(ownRoot)).toEqual(['package.json']);
  });

  it('writes the two files under <dir>/.kiro/specs/<folder>, creating a missing dir', async () => {
    const bugfixDir = join(base, 'out', 'nested');
    const outcome = await writeBugfixFiles(rendered('a'), { bugfixDir, overwrite: false, spechunterRoot: ownRoot });
    const folderPath = join(bugfixDir, '.kiro', 'specs', FOLDER);
    expect(outcome).toEqual({
      status: 'written',
      folderPath,
      paths: [join(folderPath, 'bugfix.md'), join(folderPath, '.config.kiro')],
    });
    expect(await readFile(join(folderPath, 'bugfix.md'), 'utf8')).toBe('# Bugfix Requirements Document a\n');
    expect(await readFile(join(folderPath, '.config.kiro'), 'utf8')).toBe('{"specId": "a"}\n');
    expect((await readdir(folderPath)).sort()).toEqual(['.config.kiro', 'bugfix.md']);
  });

  it('leaves an existing folder unchanged without overwrite and reports its paths', async () => {
    const bugfixDir = join(base, 'out');
    await writeBugfixFiles(rendered('a'), { bugfixDir, overwrite: false, spechunterRoot: ownRoot });
    const folderPath = join(bugfixDir, '.kiro', 'specs', FOLDER);
    await writeFile(join(folderPath, 'bugfix.md'), 'edited by hand\n');
    const outcome = await writeBugfixFiles(rendered('b'), { bugfixDir, overwrite: false, spechunterRoot: ownRoot });
    expect(outcome).toEqual({
      status: 'exists',
      folderPath,
      paths: [join(folderPath, 'bugfix.md'), join(folderPath, '.config.kiro')],
    });
    expect(await readFile(join(folderPath, 'bugfix.md'), 'utf8')).toBe('edited by hand\n');
    expect(await readFile(join(folderPath, '.config.kiro'), 'utf8')).toBe('{"specId": "a"}\n');
  });

  it('on overwrite replaces only the two files, keeps a third and leaves no .tmp file', async () => {
    const bugfixDir = join(base, 'out');
    const folderPath = join(bugfixDir, '.kiro', 'specs', FOLDER);
    await mkdir(folderPath, { recursive: true });
    await writeFile(join(folderPath, 'bugfix.md'), 'old\n');
    await writeFile(join(folderPath, 'design.md'), 'my design notes\n');
    const outcome = await writeBugfixFiles(rendered('b'), { bugfixDir, overwrite: true, spechunterRoot: ownRoot });
    expect(outcome.status).toBe('overwritten');
    expect(await readFile(join(folderPath, 'bugfix.md'), 'utf8')).toBe('# Bugfix Requirements Document b\n');
    expect(await readFile(join(folderPath, '.config.kiro'), 'utf8')).toBe('{"specId": "b"}\n');
    expect(await readFile(join(folderPath, 'design.md'), 'utf8')).toBe('my design notes\n');
    expect((await listTree(bugfixDir)).filter((p) => p.endsWith('.tmp'))).toEqual([]);
  });

  it('rejects a folder name that is not one safe path segment', async () => {
    const bad = { ...rendered('a'), folder: '../escape' };
    await expect(writeBugfixFiles(bad, { bugfixDir: join(base, 'out'), overwrite: true, spechunterRoot: ownRoot })).rejects.toThrow(
      /unsafe bugfix folder name/,
    );
    expect(existsSync(join(base, 'out'))).toBe(false);
  });
});

const T0 = Date.UTC(2026, 10, 28, 21, 4, 0);

const check: CheckDetail = {
  checkId: 'req-95',
  shape: 'latency',
  specName: 'demo-shop',
  specPath: '.kiro/specs/demo-shop/requirements.md',
  criterion: '6.1',
  requirementText: 'WHEN a shopper opens the product page, THE system SHALL respond within 2 seconds',
  held: true,
  threshold: { shape: 'latency', maxMs: 2000, text: 'within 2 seconds' },
  bindings: [{ role: 'span', spanName: 'GET /products/:id', attributes: [] }],
  lineNumber: 95,
};

const detail: ViolationDetail = {
  violation: {
    violationId: 5,
    checkId: 'req-95',
    specName: 'demo-shop',
    criterion: '6.1',
    openedAt: T0,
    reason: '1 "GET /products/:id" span(s) exceeded 2 s; slowest took 3.4 s',
    evidenceTraceCount: 1,
    evidenceSpanCount: 1,
  },
  check,
  evidenceTraceIds: ['a'.repeat(32)],
  evidenceSpans: [
    {
      traceId: 'a'.repeat(32),
      spanId: 'b'.repeat(16),
      spanName: 'GET /products/:id',
      startTime: T0 - 5000,
      endTime: T0 - 1600,
      durationMs: 3400,
      status: 'OK',
      attributes: [],
    },
  ],
  evidenceSpanTotal: 1,
  missingSpanKeys: [],
};

const sibling: CheckItem = {
  checkId: 'req-97',
  shape: 'sequence',
  specName: 'demo-shop',
  criterion: '6.3',
  requirementText: 'WHEN an order is placed, THE system SHALL send a confirmation email within 30 seconds',
  status: 'pass',
};

function source(d: ViolationDetail, calls: string[]): ReportSource {
  return {
    violationDetail: async (id) => {
      calls.push(`detail ${id}`);
      return d;
    },
    checksOfSpec: async (name) => {
      calls.push(`checks ${name}`);
      return [sibling, { ...sibling, checkId: 'req-95', criterion: '6.1', shape: 'latency', status: 'violation' }];
    },
  };
}

describe('generateBugfixSpec', () => {
  it('reads the violation and its spec, searches the repo and writes the spec', async () => {
    const repoDir = join(base, 'repo');
    await mkdir(join(repoDir, 'src'), { recursive: true });
    await writeFile(join(repoDir, 'src', 'server.ts'), "router.get('/products/:id', handler);\n");
    const calls: string[] = [];
    const bugfixDir = join(base, 'out');
    const outcome = await generateBugfixSpec(5, source(detail, calls), {
      bugfixDir,
      repoDir,
      overwrite: false,
      spechunterRoot: ownRoot,
    });
    expect(calls).toEqual(['detail 5', 'checks demo-shop']);
    expect(outcome).toMatchObject({ status: 'written', folder: FOLDER, specName: 'demo-shop', criterion: '6.1' });
    const md = await readFile(join(bugfixDir, '.kiro', 'specs', FOLDER, 'bugfix.md'), 'utf8');
    expect(md).toContain(`> ${check.requirementText}`);
    expect(md).toContain('"path": "src/server.ts"');
    expect(md).toContain('(criterion 6.3)');
    expect(md).not.toContain('(criterion 6.1)');
  });

  it('throws UnknownCheckError for a check without a definition and writes nothing', async () => {
    const calls: string[] = [];
    const unknown: ViolationDetail = { ...detail, check: { checkId: 'req-95', held: false } };
    const bugfixDir = join(base, 'out');
    const run = generateBugfixSpec(5, source(unknown, calls), { bugfixDir, overwrite: true, spechunterRoot: ownRoot });
    await expect(run).rejects.toBeInstanceOf(UnknownCheckError);
    await expect(run).rejects.toThrow('check req-95 has no stored definition');
    expect(calls).toEqual(['detail 5']);
    expect(existsSync(bugfixDir)).toBe(false);
  });
});
