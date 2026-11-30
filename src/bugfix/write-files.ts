import { existsSync, readFileSync } from 'node:fs';
import { lstat, mkdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RenderedBugfixSpec } from './writer.js';

export type WriteOutcome =
  | { status: 'written' | 'overwritten' | 'exists'; folderPath: string; paths: string[] }
  | { status: 'refused'; message: string };

/** Bugfix_Dir when `SPECHUNTER_BUGFIX_DIR` is unset or empty, relative to the working directory. */
export const DEFAULT_BUGFIX_DIR = 'var/bugfix-specs';
export const OWN_ROOT_REFUSAL = "bugfix specs cannot be written into SpecHunter's own .kiro/specs";

const SAFE_FOLDER = /^[a-z0-9][a-z0-9-]*$/;
const FILE_NAMES = new Set(['bugfix.md', '.config.kiro']);

let tempCounter = 0;

/** SpecHunter's own repository root: the nearest directory above `from` whose package.json is named `spechunter`. */
export function findSpechunterRoot(from: string = dirname(fileURLToPath(import.meta.url))): string {
  let dir = resolve(from);
  for (;;) {
    const manifest = join(dir, 'package.json');
    if (existsSync(manifest)) {
      const parsed = JSON.parse(readFileSync(manifest, 'utf8')) as { name?: unknown };
      if (parsed.name === 'spechunter') return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) throw new Error(`cannot find the spechunter package directory above ${from}`);
    dir = parent;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

// Written beside the target and renamed over it, so a reader never sees a half-written file.
async function replaceFile(folderPath: string, name: string, content: string): Promise<string> {
  const target = join(folderPath, name);
  const temp = join(folderPath, `.${name}.${process.pid}.${tempCounter++}.tmp`);
  try {
    await writeFile(temp, content, { encoding: 'utf8', flag: 'wx' });
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
  return target;
}

/**
 * Writes `bugfix.md` and `.config.kiro` into `<bugfixDir>/.kiro/specs/<folder>`. Refuses SpecHunter's own root,
 * leaves an existing folder alone unless `overwrite`, and never touches any other file in the folder.
 */
export async function writeBugfixFiles(
  rendered: RenderedBugfixSpec,
  options: { bugfixDir: string; overwrite: boolean; spechunterRoot: string },
): Promise<WriteOutcome> {
  if (!SAFE_FOLDER.test(rendered.folder)) throw new Error(`unsafe bugfix folder name: ${JSON.stringify(rendered.folder)}`);
  for (const file of rendered.files) {
    if (!FILE_NAMES.has(file.name)) throw new Error(`unexpected bugfix file name: ${JSON.stringify(file.name)}`);
  }
  const ownRoot = await realpath(options.spechunterRoot);
  const requested = resolve(options.bugfixDir);
  // The root always exists, so checking before creating anything means a refusal writes nothing.
  if ((await exists(requested)) && (await realpath(requested)) === ownRoot) {
    return { status: 'refused', message: OWN_ROOT_REFUSAL };
  }
  await mkdir(requested, { recursive: true });
  const bugfixDir = await realpath(requested);

  const folderPath = join(bugfixDir, '.kiro', 'specs', rendered.folder);
  const folderExisted = await exists(folderPath);
  if (folderExisted && !options.overwrite) {
    const paths: string[] = [];
    for (const file of rendered.files) {
      const path = join(folderPath, file.name);
      if (await exists(path)) paths.push(path);
    }
    return { status: 'exists', folderPath, paths };
  }
  await mkdir(folderPath, { recursive: true });
  const paths: string[] = [];
  for (const file of rendered.files) paths.push(await replaceFile(folderPath, file.name, file.content));
  return { status: folderExisted ? 'overwritten' : 'written', folderPath, paths };
}
