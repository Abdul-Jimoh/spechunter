import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { afterEach, describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('../../src', import.meta.url));

/** Relative module specifiers a file loads at run time. Type-only imports and re-exports are erased by tsc. */
function runtimeSpecifiers(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const typeOnly =
        clause !== undefined &&
        (clause.isTypeOnly ||
          (clause.name === undefined &&
            clause.namedBindings !== undefined &&
            ts.isNamedImports(clause.namedBindings) &&
            clause.namedBindings.elements.length > 0 &&
            clause.namedBindings.elements.every((element) => element.isTypeOnly)));
      if (!typeOnly) found.push(node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.exportClause;
      const typeOnly =
        node.isTypeOnly ||
        (clause !== undefined &&
          ts.isNamedExports(clause) &&
          clause.elements.length > 0 &&
          clause.elements.every((element) => element.isTypeOnly));
      if (!typeOnly) found.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] !== undefined &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      found.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found.filter((specifier) => specifier.startsWith('.'));
}

function resolveSpecifier(from: string, specifier: string): string {
  const base = resolve(dirname(from), specifier);
  const candidates = [base.replace(/\.js$/, '.ts'), `${base}.ts`, join(base, 'index.ts')];
  const hit = candidates.find((candidate) => existsSync(candidate) && candidate.endsWith('.ts'));
  if (hit === undefined) throw new Error(`cannot resolve ${specifier} from ${from}`);
  return hit;
}

function tsFilesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts'))
    .map((name) => join(dir, name));
}

/** Every source file reachable at run time from `entries`, mapped to the file that first imported it. */
function runtimeGraph(entries: string[]): Map<string, string | undefined> {
  const reached = new Map<string, string | undefined>(entries.map((entry) => [entry, undefined]));
  const queue = [...entries];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    for (const specifier of runtimeSpecifiers(file)) {
      const target = resolveSpecifier(file, specifier);
      if (!reached.has(target)) {
        reached.set(target, file);
        queue.push(target);
      }
    }
  }
  return reached;
}

/** Import chains from an entry to any file under `forbiddenDir`, as paths relative to `root`. */
function chainsInto(root: string, entries: string[], forbiddenDir: string): string[] {
  const graph = runtimeGraph(entries);
  const chains: string[] = [];
  for (const file of graph.keys()) {
    if (!file.startsWith(forbiddenDir + sep)) continue;
    const chain: string[] = [];
    for (let at: string | undefined = file; at !== undefined; at = graph.get(at)) chain.unshift(relative(root, at));
    chains.push(chain.join(' -> '));
  }
  return chains;
}

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'spechunter-imports-'));
  tempDirs.push(root);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
}

describe('MCP server import graph', () => {
  it('reaches nothing under src/store/ at run time from src/mcp/', () => {
    const entries = tsFilesUnder(join(SRC, 'mcp'));
    expect(entries.map((file) => relative(SRC, file))).toContain(join('mcp', 'main.ts'));

    expect(chainsInto(SRC, entries, join(SRC, 'store'))).toEqual([]);
    // The walk follows the real chain through the bugfix writer into the API views.
    expect([...runtimeGraph(entries).keys()]).toContain(join(SRC, 'api', 'views.ts'));
  });

  it('ignores type-only imports and re-exports but catches a runtime import (control)', () => {
    const typeOnly = fixture({
      'mcp/a.ts': [
        "import type { Row } from '../store/one.js';",
        "import { type Reader } from '../store/two.js';",
        "export type { Row } from '../store/one.js';",
        "export { type Reader } from '../store/two.js';",
        "import { helper } from '../mid.js';",
        'export const x: Row | Reader | number = helper;',
      ].join('\n'),
      'mid.ts': "import type { Row } from './store/one.js';\nexport const helper = 1 as unknown as Row;",
      'store/one.ts': 'export type Row = number;',
      'store/two.ts': 'export type Reader = number;',
    });
    expect(chainsInto(typeOnly, [join(typeOnly, 'mcp/a.ts')], join(typeOnly, 'store'))).toEqual([]);

    const runtime = fixture({
      'mcp/a.ts': "import { helper } from '../mid.js';\nexport const x = helper;",
      'mid.ts': "import { type Row, open } from './store/one.js';\nexport const helper: Row = open();",
      'store/one.ts': 'export type Row = number;\nexport function open(): Row { return 1; }',
    });
    expect(chainsInto(runtime, [join(runtime, 'mcp/a.ts')], join(runtime, 'store'))).toEqual([
      ['mcp/a.ts', 'mid.ts', 'store/one.ts'].join(' -> '),
    ]);
  });
});
