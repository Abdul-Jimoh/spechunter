import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AREA_FILE_LIMIT, AREA_SIZE_LIMIT, isSkippedPath, searchArea, searchText, walkRepo } from '../../src/bugfix/area-search.js';

const TERM = 'GET /products/:id';
const temps: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'spechunter-area-'));
  temps.push(dir);
  return dir;
}

async function put(root: string, path: string, content: string | Uint8Array): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}

async function walkedPaths(root: string): Promise<string[]> {
  const paths: string[] = [];
  await walkRepo(root, (file) => (paths.push(file.path), true));
  return paths;
}

function git(root: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
    cwd: root,
    stdio: 'ignore',
  });
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('searchText', () => {
  it('records 1-based line and term pairs as literal, case-sensitive substrings', () => {
    const text = "router.get('/products/:id')\nGET /PRODUCTS/:ID\n/products/.*\nproducts and /products/:id";
    expect(searchText({ path: 'a.ts', text }, ['/products/:id', 'products'])).toEqual({
      path: 'a.ts',
      matches: [
        { line: 1, term: '/products/:id' },
        { line: 1, term: 'products' },
        { line: 3, term: 'products' },
        { line: 4, term: '/products/:id' },
        { line: 4, term: 'products' },
      ],
    });
  });

  it('returns undefined when no line matches', () => {
    expect(searchText({ path: 'a.ts', text: 'nothing here' }, ['/products/.*'])).toBeUndefined();
  });
});

describe('walkRepo', () => {
  it('skips node_modules, dist, .git and var folders but not files with those names', async () => {
    const root = await tempDir();
    for (const dir of ['node_modules', 'dist', '.git', 'var', 'src/node_modules']) await put(root, `${dir}/x.ts`, TERM);
    await put(root, 'src/var.ts', TERM);
    await put(root, 'src/distant/keep.ts', TERM);
    expect(await walkedPaths(root)).toEqual(['src/distant/keep.ts', 'src/var.ts']);
  });

  it('skips files over 1 MiB, with a NUL byte in the first 8 KiB, or not valid UTF-8', async () => {
    const root = await tempDir();
    await put(root, 'at-limit.txt', 'a'.repeat(AREA_SIZE_LIMIT));
    await put(root, 'over-limit.txt', 'a'.repeat(AREA_SIZE_LIMIT + 1));
    await put(root, 'nul.bin', `${TERM}\u0000`);
    await put(root, 'late-nul.txt', `${'a'.repeat(8 * 1024)}\u0000`);
    await put(root, 'bad-utf8.txt', new Uint8Array([0x47, 0x45, 0x54, 0xc3, 0x28]));
    await put(root, 'utf8.txt', 'café ☕');
    expect(await walkedPaths(root)).toEqual(['at-limit.txt', 'late-nul.txt', 'utf8.txt']);
  });

  it('follows no symbolic link, to a file or a directory, inside or outside the Repo_Dir', async () => {
    const root = await tempDir();
    const outside = await tempDir();
    await put(outside, 'secret.ts', TERM);
    await put(root, 'real.ts', TERM);
    await symlink(join(outside, 'secret.ts'), join(root, 'link-out.ts'));
    await symlink(outside, join(root, 'dir-out'));
    await symlink(join(root, 'real.ts'), join(root, 'link-in.ts'));
    expect(await walkedPaths(root)).toEqual(['real.ts']);
  });

  it('gives the same list for the same tree created in two entry orders', async () => {
    const files = ['b/z.ts', 'a.ts', 'Z.ts', 'b/a/y.ts', 'b.ts', 'c/x.ts', '_.ts'];
    const first = await tempDir();
    const second = await tempDir();
    for (const f of files) await put(first, f, TERM);
    for (const f of [...files].reverse()) await put(second, f, TERM);
    const expected = ['Z.ts', '_.ts', 'a.ts', 'b/a/y.ts', 'b/z.ts', 'b.ts', 'c/x.ts'];
    expect(await walkedPaths(first)).toEqual(expected);
    expect(await walkedPaths(second)).toEqual(expected);
    expect(await searchArea(first, [TERM])).toEqual(await searchArea(second, [TERM]));
  });

  it('lists files under a src folder first, then the rest, each in walk order', async () => {
    const root = await tempDir();
    for (const f of ['a.ts', 'b/z.ts', 'scripts/run.ts', 'x/src/y.ts', 'src/a.ts', 'src.ts']) await put(root, f, TERM);
    expect(await walkedPaths(root)).toEqual(['src/a.ts', 'x/src/y.ts', 'a.ts', 'b/z.ts', 'scripts/run.ts', 'src.ts']);
  });

  it('skips tests, fixtures, e2e, docs, .kiro and markdown files', async () => {
    const root = await tempDir();
    for (const f of [
      'test/a.ts',
      'tests/a.ts',
      'src/e2e/flow.ts',
      'test/fixtures/x.json',
      'pkg/fixtures/x.json',
      'docs/guide.ts',
      '.kiro/specs/s/requirements.md',
      'src/pay.test.ts',
      'src/pay.spec.js',
      'README.md',
      'src/notes.MD',
      'src/pay.ts',
      'src/testing.ts',
      'src/latest.ts',
    ]) {
      await put(root, f, TERM);
    }
    expect(await walkedPaths(root)).toEqual(['src/latest.ts', 'src/pay.ts', 'src/testing.ts']);
  });
});

describe('isSkippedPath', () => {
  it.each([
    'test/a.ts', 'a/tests/b.ts', 'demo/shop/e2e/x.ts', 'test/fixtures/y.json', 'docs/z.ts', '.kiro/a.json',
    'src/a.test.ts', 'src/a.test.tsx', 'src/a.spec.mjs', 'README.md', 'node_modules/a.js', 'dist/a.js', '.env.local', 'CLAUDE.md',
  ])('skips %s', (path) => {
    expect(isSkippedPath(path)).toBe(true);
  });
  it.each(['src/a.ts', 'src/test-helpers.ts', 'src/docs.ts', 'contest/a.ts', 'src/fixtures.ts', 'Dockerfile', 'src/a.mdx'])(
    'keeps %s',
    (path) => {
      expect(isSkippedPath(path)).toBe(false);
    },
  );
});

describe('searchArea', () => {
  it('searches only tracked files in a git work tree, also from a subfolder', async () => {
    const root = await tempDir();
    git(root, 'init', '-q');
    await put(root, '.gitignore', 'notes/\nsrc/private.ts\n');
    await put(root, 'src/routes.ts', TERM);
    await put(root, 'src/private.ts', TERM);
    await put(root, 'notes/plan.md', TERM);
    await put(root, 'src/untracked.ts', TERM);
    git(root, 'add', '.gitignore', 'src/routes.ts');
    git(root, 'commit', '-q', '-m', 'init');
    expect(await searchArea(root, [TERM])).toEqual({
      kind: 'searched',
      terms: [TERM],
      files: [{ path: 'src/routes.ts', matches: [{ line: 1, term: TERM }] }],
      stoppedAtLimit: false,
    });
    expect(await searchArea(join(root, 'src'), [TERM])).toMatchObject({
      files: [{ path: 'routes.ts' }],
    });
  });

  it('orders tracked files src first, then as the walk does, and skips private names, tests and docs even when tracked', async () => {
    const root = await tempDir();
    git(root, 'init', '-q');
    for (const f of ['b/z.ts', 'b.ts', 'a.ts', 'x/src/y.ts', 'src.ts', 'src/a.ts', 'CLAUDE.md', '.claude/x.md', '.env.local', 'dist/x.ts', 'test/a.ts', 'src/a.test.ts', 'docs/a.md', '.kiro/x.json', 'notes.md']) {
      await put(root, f, TERM);
    }
    git(root, 'add', '-f', '.');
    const result = await searchArea(root, [TERM]);
    expect(result.kind === 'searched' && result.files.map((f) => f.path)).toEqual([
      'src/a.ts',
      'x/src/y.ts',
      'a.ts',
      'b/z.ts',
      'b.ts',
      'src.ts',
    ]);
  });

  it('walks a folder that is not a git work tree, skipping private names', async () => {
    const root = await tempDir();
    await put(root, 'src/routes.ts', TERM);
    await put(root, 'CLAUDE.md', TERM);
    await put(root, '.claude/notes.md', TERM);
    await put(root, '.env', TERM);
    const result = await searchArea(root, [TERM]);
    expect(result.kind === 'searched' && result.files.map((f) => f.path)).toEqual(['src/routes.ts']);
  });

  it('gives no-repo-dir with the terms when no Repo_Dir is set', async () => {
    expect(await searchArea(undefined, [TERM, 'products'])).toEqual({ kind: 'no-repo-dir', terms: [TERM, 'products'] });
  });

  it('lists matching files with line and term, and an empty list when nothing matches', async () => {
    const root = await tempDir();
    await put(root, 'src/routes.ts', `// shop\napp.get('${TERM}')\n`);
    await put(root, 'src/other.ts', 'nothing');
    expect(await searchArea(root, [TERM])).toEqual({
      kind: 'searched',
      terms: [TERM],
      files: [{ path: 'src/routes.ts', matches: [{ line: 2, term: TERM }] }],
      stoppedAtLimit: false,
    });
    expect(await searchArea(root, ['absent'])).toEqual({
      kind: 'searched',
      terms: ['absent'],
      files: [],
      stoppedAtLimit: false,
    });
  });

  it('stops after the 10th matching file', async () => {
    expect(AREA_FILE_LIMIT).toBe(10);
    const root = await tempDir();
    for (let i = 0; i < 15; i += 1) await put(root, `f${String(i).padStart(2, '0')}.ts`, TERM);
    await put(root, 'a-miss.ts', 'nothing');
    const result = await searchArea(root, [TERM]);
    expect(result.kind).toBe('searched');
    if (result.kind !== 'searched') return;
    expect(result.files.map((f) => f.path)).toEqual(
      Array.from({ length: 10 }, (_, i) => `f${String(i).padStart(2, '0')}.ts`),
    );
    expect(result.stoppedAtLimit).toBe(true);
  });

  it('does not set stoppedAtLimit below 10 matching files', async () => {
    const root = await tempDir();
    for (let i = 0; i < 9; i += 1) await put(root, `f${i}.ts`, TERM);
    const result = await searchArea(root, [TERM]);
    expect(result).toMatchObject({ kind: 'searched', stoppedAtLimit: false });
  });

  it('gives an empty searched result for a missing Repo_Dir', async () => {
    const root = await tempDir();
    expect(await searchArea(join(root, 'missing'), [TERM])).toEqual({
      kind: 'searched',
      terms: [TERM],
      files: [],
      stoppedAtLimit: false,
    });
  });
});
