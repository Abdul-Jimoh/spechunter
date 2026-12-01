// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { CHECK_SHAPES } from '../../../src/checks/shapes.js';
import {
  checkContentPath,
  checkListPath,
  collectFacts,
  frontMatterInclusion,
  MCP_SERVER_MODULE,
  nodeReader,
  REPO_ROOT,
  type FactsReader,
} from '../build/facts.js';
import type { SiteFacts } from '../src/facts/types.js';

// The paths of interface 16.6, written out here rather than imported, so the test does not trust the code it checks.
const ALLOWED_CONTENT: readonly RegExp[] = [
  /^\.kiro\/specs\/[^/]+\/\.config\.kiro$/,
  /^\.kiro\/hooks\/[^/]+\.json$/,
  /^\.kiro\/steering\/[^/]+\.md$/,
  /^docs\/guide\/.+$/,
  /^apps\/site\/.+$/,
  /^package\.json$/,
  /^dist\/mcp\/.+$/,
  /^test\/fixtures\/bugfix-golden\/error-rate\/.+$/,
];

const rel = (path: string): string => relative(REPO_ROOT, path).split(sep).join('/');

function isNamedPrivate(path: string): boolean {
  const name = path.split('/').pop()!;
  return path === 'docs/PROGRESS.md' || path === 'CLAUDE.md' || path === '.claude' || path.startsWith('.claude/') || name === '.env' || name.startsWith('.env.');
}

function gitIgnored(path: string): boolean {
  return spawnSync('git', ['check-ignore', '-q', '--', path], { cwd: REPO_ROOT }).status === 0;
}

const reads: string[] = [];
const listed: string[] = [];
const tokenEnvReads: string[] = [];
let envEnumerated = false;
let facts: SiteFacts;

beforeAll(async () => {
  if (!existsSync(join(REPO_ROOT, MCP_SERVER_MODULE))) {
    execFileSync(process.execPath, [join(REPO_ROOT, 'node_modules/typescript/bin/tsc')], { cwd: REPO_ROOT });
  }
  const real = nodeReader(REPO_ROOT);
  const recording: FactsReader = {
    readText: (path) => (reads.push(rel(path)), real.readText(path)),
    listDir: (path) => (listed.push(rel(path)), real.listDir(path)),
    importModule: (path) => (reads.push(rel(path)), real.importModule(path)),
  };
  const env = process.env;
  const note = (key: string | symbol): void => {
    if (typeof key === 'string' && key.endsWith('_TOKEN')) tokenEnvReads.push(key);
  };
  process.env = new Proxy(env, {
    get: (target, key) => (note(key), Reflect.get(target, key)),
    has: (target, key) => (note(key), Reflect.has(target, key)),
    getOwnPropertyDescriptor: (target, key) => (note(key), Reflect.getOwnPropertyDescriptor(target, key)),
    ownKeys: (target) => ((envEnumerated = true), Reflect.ownKeys(target)),
  });
  try {
    facts = await collectFacts(recording);
  } finally {
    process.env = env;
  }
}, 120_000);

describe('site facts read only public, allowed files (interface 19.2, 19.5)', () => {
  it('opens only files inside the paths of 16.6', () => {
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.filter((p) => !ALLOWED_CONTENT.some((re) => re.test(p)))).toEqual([]);
  });

  it('opens no Private_File and lists no private folder', () => {
    expect(reads.filter(isNamedPrivate)).toEqual([]);
    expect(listed.filter(isNamedPrivate)).toEqual([]);
    expect(reads.filter((p) => p.endsWith('.md') && gitIgnored(p))).toEqual([]);
  });

  it('lists names only in folders inside the repository', () => {
    expect(listed.filter((p) => p.startsWith('..'))).toEqual([]);
  });

  it('reads no *_TOKEN environment variable and does not enumerate the environment (interface 2.4)', () => {
    expect(tokenEnvReads).toEqual([]);
    expect(envEnumerated).toBe(false);
  });
});

describe('site facts', () => {
  it('holds the inventory, tools, shapes, count, fixture excerpt and build date', () => {
    expect(facts.kiro.specs.map((s) => s.name)).toContain('interface');
    expect(facts.kiro.specs.find((s) => s.name === 'interface')).toMatchObject({
      specType: 'feature',
      files: { requirements: true, design: true, tasks: true, bugfix: false },
    });
    expect(facts.kiro.hooks).toContainEqual({
      file: 'recompile-on-save.json',
      name: expect.any(String),
      trigger: 'PostFileSave',
      actionType: 'command',
    });
    expect(facts.kiro.steering).toContainEqual({ file: 'docs-refresh.md', inclusion: 'manual' });
    expect(facts.mcpTools.map((t) => t.name).sort()).toEqual(
      ['get_trace', 'get_violation', 'list_checks', 'list_violations', 'write_bugfix_spec'],
    );
    expect(facts.checkShapes).toEqual([...CHECK_SHAPES]);
    expect(facts.propertySuiteCount).toBeGreaterThan(0);
    expect(facts.bugfixExample.excerpt.startsWith('# Bugfix Requirements Document\n')).toBe(true);
    expect(facts.bugfixExample.excerpt).not.toContain('## Evidence');
    expect(Number.isNaN(Date.parse(facts.builtAt))).toBe(false);
  });
});

describe('input path checks (interface 19.3)', () => {
  it('fails naming a path outside the paths of 16.6', () => {
    expect(() => checkContentPath(REPO_ROOT, join(REPO_ROOT, 'CLAUDE.md'))).toThrow('CLAUDE.md');
    expect(() => checkContentPath(REPO_ROOT, join(REPO_ROOT, 'docs/PROGRESS.md'))).toThrow('docs/PROGRESS.md');
    expect(() => checkContentPath(REPO_ROOT, join(REPO_ROOT, 'src/index.ts'))).toThrow('src/index.ts');
    expect(() => checkContentPath(REPO_ROOT, join(REPO_ROOT, 'apps/site/.env'))).toThrow('apps/site/.env');
    expect(() => checkContentPath(REPO_ROOT, join(REPO_ROOT, '.kiro/specs/x/../../../CLAUDE.md'))).toThrow('CLAUDE.md');
    expect(() => checkListPath(REPO_ROOT, join(REPO_ROOT, '.claude'))).toThrow('.claude');
    expect(() => checkListPath(REPO_ROOT, join(REPO_ROOT, '..'))).toThrow();
    expect(checkContentPath(REPO_ROOT, join(REPO_ROOT, '.kiro/hooks/a.json'))).toBe('.kiro/hooks/a.json');
  });

  it('reads the inclusion from front matter only', () => {
    expect(frontMatterInclusion('---\ninclusion: always\n---\n# x')).toBe('always');
    expect(frontMatterInclusion('# x\ninclusion: always\n')).toBeNull();
    expect(frontMatterInclusion('---\nname: a\n---\ninclusion: manual\n')).toBeNull();
  });
});
