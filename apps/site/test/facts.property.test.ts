// @vitest-environment node
// Feature: interface, Property 4: Build-time facts match the repository
/**
 * **Validates: Requirements 16.7**
 *
 * Each run writes a generated repository tree to a temporary folder (specs with or without `.config.kiro`, hooks,
 * steering files with and without front matter, and `*.property.test.ts` files, some under `node_modules` and
 * `dist`), runs `collectFacts` over it with the file system reader, and compares the Kiro_Inventory and the
 * Property_Suite_Count with values worked out from the generated description alone. The MCP_Tool_List is not part of
 * the tree: the reader's `importModule` returns the real built tools module.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHECK_SHAPES } from '../../../src/checks/shapes.js';
import { BUGFIX_EXAMPLE, collectFacts, MCP_SERVER_MODULE, nodeReader, REPO_ROOT, type FactsReader } from '../build/facts.js';
import type { KiroHookFact, KiroSpecFact, KiroSteeringFact } from '../src/facts/types.js';

const SPEC_FILES = ['requirements.md', 'bugfix.md', 'design.md', 'tasks.md'] as const;

type ConfigKind = { kind: 'none' } | { kind: 'type'; specType: string } | { kind: 'noType' } | { kind: 'nonString' };

interface SpecDesc {
  name: string;
  config: ConfigKind;
  files: (typeof SPEC_FILES)[number][];
  extras: string[];
  subdir: boolean;
}

interface HookDesc {
  file: string;
  hooks: { name: string; trigger: string; actionType: string }[];
}

type FrontMatter =
  | { kind: 'none' }
  | { kind: 'noInclusion' }
  | { kind: 'inclusion'; value: string; quote: '' | '"' | "'" }
  | { kind: 'afterFrontMatter'; value: string };

interface SteeringDesc {
  file: string;
  front: FrontMatter;
}

interface TestFileDesc {
  dirs: string[];
  file: string;
}

interface TreeDesc {
  specs: SpecDesc[];
  strayInSpecs: boolean;
  hooks: HookDesc[];
  otherInHooks: boolean;
  steering: SteeringDesc[];
  otherInSteering: boolean;
  testFiles: TestFileDesc[];
}

const word = fc.stringMatching(/^[a-z][a-z0-9]{0,7}$/);
const value = fc.constantFrom('always', 'manual', 'fileMatch', 'auto');

const configArb: fc.Arbitrary<ConfigKind> = fc.oneof(
  fc.constant({ kind: 'none' as const }),
  fc.constantFrom('feature', 'bugfix').map((specType) => ({ kind: 'type' as const, specType })),
  fc.constant({ kind: 'noType' as const }),
  fc.constant({ kind: 'nonString' as const }),
);

const specArb: fc.Arbitrary<Omit<SpecDesc, 'name'>> = fc.record({
  config: configArb,
  files: fc.subarray([...SPEC_FILES]),
  extras: fc.uniqueArray(fc.constantFrom('notes.txt', 'tasks.meta.json', 'README.md')),
  subdir: fc.boolean(),
});

const hookArb = fc.array(
  fc.record({
    name: word,
    trigger: fc.constantFrom('PostFileSave', 'PreToolUse', 'Stop'),
    actionType: fc.constantFrom('command', 'agent'),
  }),
  { minLength: 1, maxLength: 3 },
);

const frontArb: fc.Arbitrary<FrontMatter> = fc.oneof(
  fc.constant({ kind: 'none' as const }),
  fc.constant({ kind: 'noInclusion' as const }),
  fc.record({ kind: fc.constant('inclusion' as const), value, quote: fc.constantFrom('' as const, '"' as const, "'" as const) }),
  fc.record({ kind: fc.constant('afterFrontMatter' as const), value }),
);

// Folder names a test file may sit under; `node_modules` and `dist` must not count at any depth.
const dirName = fc.constantFrom('src', 'test', 'apps', 'deep', 'node_modules', 'dist');
const testFileArb: fc.Arbitrary<TestFileDesc> = fc.record({
  dirs: fc.array(dirName, { maxLength: 3 }),
  file: fc.tuple(word, fc.constantFrom('.property.test.ts', '.test.ts', '.property.test.tsx', '.property.ts')).map(([w, s]) => w + s),
});

const treeArb: fc.Arbitrary<TreeDesc> = fc.record({
  specs: fc
    .uniqueArray(word, { maxLength: 4 })
    .chain((names) => fc.tuple(...names.map(() => specArb)).map((rest) => rest.map((r, i) => ({ name: names[i]!, ...r })))),
  strayInSpecs: fc.boolean(),
  hooks: fc
    .uniqueArray(word, { maxLength: 3 })
    .chain((names) => fc.tuple(...names.map(() => hookArb)).map((lists) => lists.map((hooks, i) => ({ file: `${names[i]!}.json`, hooks })))),
  otherInHooks: fc.boolean(),
  steering: fc
    .uniqueArray(word, { maxLength: 3 })
    .chain((names) => fc.tuple(...names.map(() => frontArb)).map((fronts) => fronts.map((front, i) => ({ file: `${names[i]!}.md`, front })))),
  otherInSteering: fc.boolean(),
  testFiles: fc.uniqueArray(testFileArb, { maxLength: 12, selector: (t) => [...t.dirs, t.file].join('/') }),
});

function configText(config: ConfigKind): string | null {
  switch (config.kind) {
    case 'none':
      return null;
    case 'type':
      return JSON.stringify({ specType: config.specType, workflowType: 'requirements-first' });
    case 'noType':
      return JSON.stringify({ workflowType: 'requirements-first' });
    case 'nonString':
      return JSON.stringify({ specType: 3 });
  }
}

function steeringText(front: FrontMatter): string {
  switch (front.kind) {
    case 'none':
      return '# Steering\n\ninclusion: always\n';
    case 'noInclusion':
      return '---\nname: x\n---\n# Steering\n';
    case 'inclusion':
      return `---\nname: x\ninclusion: ${front.quote}${front.value}${front.quote}\n---\n# Steering\n`;
    case 'afterFrontMatter':
      return `---\nname: x\n---\ninclusion: ${front.value}\n`;
  }
}

function write(root: string, rel: string, text: string): void {
  const path = join(root, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function writeTree(root: string, tree: TreeDesc): void {
  write(root, BUGFIX_EXAMPLE, '# Bugfix Requirements Document\n\n## Introduction\n\nx\n\n## Evidence\n\ny\n');
  mkdirSync(join(root, '.kiro', 'specs'), { recursive: true });
  for (const spec of tree.specs) {
    const dir = `.kiro/specs/${spec.name}`;
    mkdirSync(join(root, dir), { recursive: true });
    const config = configText(spec.config);
    if (config !== null) write(root, `${dir}/.config.kiro`, config);
    for (const file of [...spec.files, ...spec.extras]) {
      if (!(spec.subdir && file === 'design.md')) write(root, `${dir}/${file}`, '# x\n');
    }
    // A folder named like a spec file must not count as that file.
    if (spec.subdir) mkdirSync(join(root, dir, 'design.md', 'inner'), { recursive: true });
  }
  if (tree.strayInSpecs) write(root, '.kiro/specs/stray.md', '# not a spec\n');
  for (const hook of tree.hooks) {
    write(root, `.kiro/hooks/${hook.file}`, JSON.stringify({
      version: 'v1',
      hooks: hook.hooks.map((h) => ({ name: h.name, trigger: h.trigger, action: { type: h.actionType, command: 'true' } })),
    }));
  }
  if (tree.otherInHooks) write(root, '.kiro/hooks/README.md', '# not a hook\n');
  for (const s of tree.steering) write(root, `.kiro/steering/${s.file}`, steeringText(s.front));
  if (tree.otherInSteering) write(root, '.kiro/steering/notes.txt', 'inclusion: always\n');
  for (const t of tree.testFiles) write(root, [...t.dirs, t.file].join('/'), 'not opened\n');
}

const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function expectedSpecs(tree: TreeDesc): KiroSpecFact[] {
  return [...tree.specs]
    .sort((a, b) => byName(a.name, b.name))
    .map((s) => ({
      name: s.name,
      specType: s.config.kind === 'type' ? s.config.specType : null,
      files: {
        requirements: s.files.includes('requirements.md'),
        bugfix: s.files.includes('bugfix.md'),
        design: s.files.includes('design.md') && !s.subdir,
        tasks: s.files.includes('tasks.md'),
      },
    }));
}

function expectedHooks(tree: TreeDesc): KiroHookFact[] {
  return [...tree.hooks]
    .sort((a, b) => byName(a.file, b.file))
    .flatMap((f) => f.hooks.map((h) => ({ file: f.file, ...h })));
}

function expectedSteering(tree: TreeDesc): KiroSteeringFact[] {
  return [...tree.steering]
    .sort((a, b) => byName(a.file, b.file))
    .map((s) => ({ file: s.file, inclusion: s.front.kind === 'inclusion' ? s.front.value : null }));
}

function expectedCount(tree: TreeDesc): number {
  return tree.testFiles.filter(
    (t) => t.file.endsWith('.property.test.ts') && !t.dirs.includes('node_modules') && !t.dirs.includes('dist'),
  ).length;
}

let base: string;
let toolsModule: unknown;

beforeAll(async () => {
  if (!existsSync(join(REPO_ROOT, MCP_SERVER_MODULE))) {
    execFileSync(process.execPath, [join(REPO_ROOT, 'node_modules/typescript/bin/tsc')], { cwd: REPO_ROOT });
  }
  toolsModule = await import(/* @vite-ignore */ pathToFileURL(join(REPO_ROOT, MCP_SERVER_MODULE)).href);
  base = mkdtempSync(join(tmpdir(), 'spechunter-facts-prop-'));
}, 120_000);

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

describe('Property 4: build-time facts match the repository', () => {
  it('lists exactly the specs, hooks and steering files present and counts property suites outside node_modules and dist', async () => {
    const now = new Date('2025-01-02T03:04:05.000Z');
    await fc.assert(
      fc.asyncProperty(treeArb, async (tree) => {
        const root = mkdtempSync(join(base, 'tree-'));
        try {
          writeTree(root, tree);
          const files = nodeReader(root);
          const imported: string[] = [];
          const reader: FactsReader = {
            readText: files.readText,
            listDir: files.listDir,
            importModule: async (path) => (imported.push(path), toolsModule),
          };
          const facts = await collectFacts(reader, { root, now: () => now });
          expect(facts.kiro.specs).toEqual(expectedSpecs(tree));
          expect(facts.kiro.hooks).toEqual(expectedHooks(tree));
          expect(facts.kiro.steering).toEqual(expectedSteering(tree));
          expect(facts.propertySuiteCount).toBe(expectedCount(tree));
          expect(imported).toEqual([join(root, MCP_SERVER_MODULE)]);
          expect(facts.checkShapes).toEqual([...CHECK_SHAPES]);
          expect(facts.builtAt).toBe(now.toISOString());
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }),
      { numRuns: 100 },
    );
  }, 120_000);
});
