import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { mkdirSync, writeFileSync } from 'node:fs';
import { readdir, readFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CHECK_SHAPES } from '../../../src/checks/shapes.js';
import { DEFAULT_FACTS_PATH } from './vite.js';
import type { KiroHookFact, KiroInventory, KiroSpecFact, KiroSteeringFact, SiteFacts } from '../src/facts/types.js';

/** The repository root. */
export const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
/** The built MCP_Server module whose tools the MCP_Tool_List lists. */
export const MCP_SERVER_MODULE = 'dist/mcp/tools.js';
/** The fixture of interface 15.7. */
export const BUGFIX_EXAMPLE = 'test/fixtures/bugfix-golden/error-rate/bugfix.md';

export interface DirEntry {
  name: string;
  dir: boolean;
}

/** Every file access of the facts step goes through this, so a test can record it (interface 19.5). Paths are absolute. */
export interface FactsReader {
  readText(path: string): Promise<string>;
  /** Names only; a symbolic link is reported as a file, so the walk never follows one out of the tree. */
  listDir(path: string): Promise<DirEntry[]>;
  importModule(path: string): Promise<unknown>;
}

const CONTENT_PATHS: readonly RegExp[] = [
  /^\.kiro\/specs\/[^/]+\/\.config\.kiro$/,
  /^\.kiro\/hooks\/[^/]+\.json$/,
  /^\.kiro\/steering\/[^/]+\.md$/,
  /^docs\/guide(\/.+)?$/,
  /^apps\/site(\/.+)?$/,
  /^package\.json$/,
  /^dist\/mcp\/.+$/,
  /^test\/fixtures\/bugfix-golden\/error-rate\/.+$/,
];

/** Folders whose names the facts step never lists: private, or never holding source. */
const SKIPPED_DIRS = new Set(['node_modules', 'dist', '.git', '.claude']);

function repoPath(root: string, path: string): string {
  const rel = relative(root, resolve(root, path));
  return rel.split(sep).join('/');
}

function isPrivate(rel: string): boolean {
  const name = basename(rel);
  return (
    rel === 'docs/PROGRESS.md' ||
    rel === 'CLAUDE.md' ||
    rel === '.claude' ||
    rel.startsWith('.claude/') ||
    name === '.env' ||
    name.startsWith('.env.')
  );
}

function outside(rel: string): boolean {
  return rel === '..' || rel.startsWith('../') || isAbsolute(rel);
}

/**
 * Returns the repository path of a file whose contents the Site_Build may read (interface 16.6), or throws naming
 * the path (19.3). Ignored markdown other than the named Private_Files is caught by `apps/site/test/facts-private.test.ts`.
 */
export function checkContentPath(root: string, path: string): string {
  const rel = repoPath(root, path);
  if (outside(rel) || isPrivate(rel) || !CONTENT_PATHS.some((p) => p.test(rel))) {
    throw new Error(`Site_Build input outside the allowed paths: ${outside(rel) ? resolve(root, path) : rel}`);
  }
  return rel;
}

/** Returns the repository path of a folder whose file names the Site_Build may list, or throws naming the path. */
export function checkListPath(root: string, path: string): string {
  const rel = repoPath(root, path);
  if (outside(rel) || isPrivate(rel)) {
    throw new Error(`Site_Build input outside the allowed paths: ${outside(rel) ? resolve(root, path) : rel}`);
  }
  return rel;
}

export type ModuleLoader = (href: string) => Promise<unknown>;

/**
 * The file system reader, which also checks the real path so that a symbolic link cannot lead out. `load` imports a
 * module natively; `build/run-facts.mjs` passes its own, since Vite's module runner closes once it has loaded this file.
 */
export function nodeReader(root: string, load: ModuleLoader = (href) => import(/* @vite-ignore */ href)): FactsReader {
  const realRoot = realpath(root);
  const checked = async (path: string, check: (root: string, path: string) => string): Promise<string> => {
    const real = await realpath(path);
    check(await realRoot, real);
    return real;
  };
  return {
    readText: async (path) => readFile(await checked(path, checkContentPath), 'utf8'),
    listDir: async (path) => {
      const entries = await readdir(await checked(path, checkListPath), { withFileTypes: true });
      return entries.map((e) => ({ name: e.name, dir: e.isDirectory() }));
    },
    importModule: async (path) => load(pathToFileURL(await checked(path, checkContentPath)).href),
  };
}

/** Wraps a reader so that every path is checked against the allowed paths before the reader sees it. */
function guarded(reader: FactsReader, root: string): FactsReader {
  return {
    readText: (path) => (checkContentPath(root, path), reader.readText(path)),
    listDir: (path) => (checkListPath(root, path), reader.listDir(path)),
    importModule: (path) => (checkContentPath(root, path), reader.importModule(path)),
  };
}

async function listOrEmpty(reader: FactsReader, path: string): Promise<DirEntry[]> {
  try {
    return await reader.listDir(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

const byName = (a: DirEntry, b: DirEntry): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function specFacts(reader: FactsReader, root: string): Promise<KiroSpecFact[]> {
  const specsDir = join(root, '.kiro', 'specs');
  const folders = (await listOrEmpty(reader, specsDir)).filter((e) => e.dir).sort(byName);
  const specs: KiroSpecFact[] = [];
  for (const folder of folders) {
    const dir = join(specsDir, folder.name);
    const names = new Set((await reader.listDir(dir)).filter((e) => !e.dir).map((e) => e.name));
    let specType: string | null = null;
    if (names.has('.config.kiro')) {
      const path = `.kiro/specs/${folder.name}/.config.kiro`;
      let config: unknown;
      try {
        config = JSON.parse(await reader.readText(join(dir, '.config.kiro')));
      } catch (error) {
        throw new Error(`${path} is not valid JSON: ${(error as Error).message}`);
      }
      if (isRecord(config) && typeof config.specType === 'string') specType = config.specType;
    }
    specs.push({
      name: folder.name,
      specType,
      files: {
        requirements: names.has('requirements.md'),
        bugfix: names.has('bugfix.md'),
        design: names.has('design.md'),
        tasks: names.has('tasks.md'),
      },
    });
  }
  return specs;
}

async function hookFacts(reader: FactsReader, root: string): Promise<KiroHookFact[]> {
  const hooksDir = join(root, '.kiro', 'hooks');
  const files = (await listOrEmpty(reader, hooksDir)).filter((e) => !e.dir && e.name.endsWith('.json')).sort(byName);
  const hooks: KiroHookFact[] = [];
  for (const file of files) {
    const path = `.kiro/hooks/${file.name}`;
    let parsed: unknown;
    try {
      parsed = JSON.parse(await reader.readText(join(hooksDir, file.name)));
    } catch (error) {
      throw new Error(`${path} is not valid JSON: ${(error as Error).message}`);
    }
    const list = isRecord(parsed) ? parsed.hooks : undefined;
    if (!Array.isArray(list)) throw new Error(`${path} has no "hooks" list`);
    for (const hook of list) {
      const action = isRecord(hook) ? hook.action : undefined;
      if (
        !isRecord(hook) ||
        typeof hook.name !== 'string' ||
        typeof hook.trigger !== 'string' ||
        !isRecord(action) ||
        typeof action.type !== 'string'
      ) {
        throw new Error(`${path} holds a hook without a name, trigger or action type`);
      }
      hooks.push({ file: file.name, name: hook.name, trigger: hook.trigger, actionType: action.type });
    }
  }
  return hooks;
}

/** The `inclusion` value of a markdown file's front matter, or null. */
export function frontMatterInclusion(text: string): string | null {
  const lines = text.split(/\r?\n/);
  if (lines[0] !== '---') return null;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (line === '---') return null;
    const match = /^inclusion:\s*(.*?)\s*$/.exec(line);
    if (match) return match[1]!.replace(/^(['"])(.*)\1$/, '$2') || null;
  }
  return null;
}

async function steeringFacts(reader: FactsReader, root: string): Promise<KiroSteeringFact[]> {
  const steeringDir = join(root, '.kiro', 'steering');
  const files = (await listOrEmpty(reader, steeringDir)).filter((e) => !e.dir && e.name.endsWith('.md')).sort(byName);
  const steering: KiroSteeringFact[] = [];
  for (const file of files) {
    steering.push({ file: file.name, inclusion: frontMatterInclusion(await reader.readText(join(steeringDir, file.name))) });
  }
  return steering;
}

/** Counts `*.property.test.ts` files by name, never opening one (interface 16.4). */
export async function countPropertySuites(reader: FactsReader, root: string): Promise<number> {
  let count = 0;
  const pending = [root];
  while (pending.length > 0) {
    const dir = pending.pop()!;
    for (const entry of await reader.listDir(dir)) {
      if (entry.dir) {
        if (!SKIPPED_DIRS.has(entry.name)) pending.push(join(dir, entry.name));
      } else if (entry.name.endsWith('.property.test.ts')) {
        count++;
      }
    }
  }
  return count;
}

interface McpModule {
  createSpecHunterMcpServer(deps: {
    bugfix: { bugfixDir: string; spechunterRoot: string };
    log: { info(message: string): void; error(message: string): void };
    missingToken: 'unset';
  }): { connect(transport: unknown): Promise<void>; close(): Promise<void> };
}

async function mcpTools(reader: FactsReader, root: string): Promise<SiteFacts['mcpTools']> {
  let mod: unknown;
  try {
    mod = await reader.importModule(join(root, MCP_SERVER_MODULE));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`${MCP_SERVER_MODULE} is missing: run npm run build before the facts step`);
    }
    throw error;
  }
  if (!isRecord(mod) || typeof mod.createSpecHunterMcpServer !== 'function') {
    throw new Error(`${MCP_SERVER_MODULE} does not export createSpecHunterMcpServer`);
  }
  // No Hunt_API client: listing tools calls none of them, so no token is needed or read.
  const server = (mod as unknown as McpModule).createSpecHunterMcpServer({
    bugfix: { bugfixDir: join(tmpdir(), 'spechunter-site-facts-unused'), spechunterRoot: root },
    log: { info: () => {}, error: () => {} },
    missingToken: 'unset',
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'spechunter-site-facts', version: '1.0.0' });
  try {
    await client.connect(clientSide);
    const tools: SiteFacts['mcpTools'] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listTools(cursor === undefined ? {} : { cursor });
      for (const tool of page.tools) tools.push({ name: tool.name, description: tool.description ?? '' });
      cursor = page.nextCursor;
    } while (cursor !== undefined);
    return tools;
  } finally {
    await client.close();
    await server.close();
  }
}

async function bugfixExample(reader: FactsReader, root: string): Promise<SiteFacts['bugfixExample']> {
  const text = await reader.readText(join(root, BUGFIX_EXAMPLE));
  const end = text.indexOf('\n## Evidence');
  if (end < 0) throw new Error(`${BUGFIX_EXAMPLE} has no Evidence section`);
  return { source: BUGFIX_EXAMPLE, excerpt: text.slice(0, end + 1) };
}

export interface CollectOptions {
  root?: string;
  now?: () => Date;
}

/** Collects the Site_Facts from the repository (interface 16.1-16.6). Reads no environment variable (2.4). */
export async function collectFacts(reader: FactsReader, options: CollectOptions = {}): Promise<SiteFacts> {
  const root = resolve(options.root ?? REPO_ROOT);
  const r = guarded(reader, root);
  const kiro: KiroInventory = {
    specs: await specFacts(r, root),
    hooks: await hookFacts(r, root),
    steering: await steeringFacts(r, root),
  };
  return {
    kiro,
    mcpTools: await mcpTools(r, root),
    checkShapes: [...CHECK_SHAPES],
    propertySuiteCount: await countPropertySuites(r, root),
    bugfixExample: await bugfixExample(r, root),
    builtAt: (options.now ?? (() => new Date()))().toISOString(),
  };
}

/** The facts step of `npm run build:site`, run through `build/run-facts.mjs`. */
export async function main(load?: ModuleLoader, outPath: string = DEFAULT_FACTS_PATH): Promise<void> {
  const facts = await collectFacts(nodeReader(REPO_ROOT, load));
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(facts, null, 2)}\n`);
  process.stdout.write(`site facts: wrote ${repoPath(REPO_ROOT, outPath)}\n`);
}
