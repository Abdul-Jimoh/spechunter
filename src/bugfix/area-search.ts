import { execFile } from 'node:child_process';
import type { Dirent } from 'node:fs';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { AreaFile, AreaResult } from './report.js';

/** A text file found under the Repo_Dir; `path` is relative to it with `/` separators. */
export interface RepoFile {
  path: string;
  text: string;
}

export const AREA_FILE_LIMIT = 10;
export const AREA_SIZE_LIMIT = 1024 * 1024;
const SKIPPED_DIRS = new Set(['node_modules', 'dist', '.git', 'var']);
/** Folders of tests, fixtures, specs and docs: they name the span names too, but are not where the bug lives. */
const NON_SOURCE_DIRS = new Set(['test', 'tests', 'e2e', 'fixtures', '.kiro', 'docs']);
const NON_SOURCE_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$|\.md$/i;
const BINARY_SNIFF_BYTES = 8 * 1024;
const GIT_OUTPUT_LIMIT = 16 * 1024 * 1024;
const GIT_TIMEOUT_MS = 10_000;
const execFileAsync = promisify(execFile);

/** Private files that must never reach a Bugfix_Spec or the Site, even when git does not ignore them. */
function isPrivateName(name: string): boolean {
  return name === '.claude' || name === 'CLAUDE.md' || name.startsWith('.env');
}

function isSkippedSegment(name: string, isDir: boolean): boolean {
  return isPrivateName(name) || (isDir && (SKIPPED_DIRS.has(name) || NON_SOURCE_DIRS.has(name)));
}

/** True when a Repo_Dir-relative path is skipped: a private name, a skipped folder, a test file or markdown. */
export function isSkippedPath(path: string): boolean {
  const segments = path.split('/');
  if (segments.some((segment, i) => isSkippedSegment(segment, i < segments.length - 1))) return true;
  return NON_SOURCE_FILE.test(segments[segments.length - 1] as string);
}

const byName = (a: Dirent, b: Dirent): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

async function readEntries(dir: string): Promise<Dirent[] | undefined> {
  try {
    return (await readdir(dir, { withFileTypes: true })).sort(byName);
  } catch {
    return undefined;
  }
}

async function readTextFile(absPath: string): Promise<string | undefined> {
  try {
    if ((await lstat(absPath)).size > AREA_SIZE_LIMIT) return undefined;
    const bytes = await readFile(absPath);
    // The file can change between lstat and read, so the size is checked again.
    if (bytes.length > AREA_SIZE_LIMIT) return undefined;
    if (bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0)) return undefined;
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** The Repo_Dir-relative paths of the regular files the directory walk reaches, skipping symbolic links. */
async function listRepo(repoDir: string): Promise<string[]> {
  const paths: string[] = [];
  async function walk(absDir: string, relDir: string): Promise<void> {
    const entries = await readEntries(absDir);
    if (entries === undefined) return;
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const relPath = relDir === '' ? entry.name : `${relDir}/${entry.name}`;
      if (isSkippedSegment(entry.name, entry.isDirectory())) continue;
      if (entry.isDirectory()) await walk(join(absDir, entry.name), relPath);
      else if (entry.isFile()) paths.push(relPath);
    }
  }
  await walk(repoDir, '');
  return paths;
}

/** Reads the listed files in order, calling `onFile` for each text file until it returns false. */
async function readListed(repoDir: string, paths: readonly string[], onFile: (file: RepoFile) => boolean): Promise<void> {
  for (const path of paths) {
    const absPath = join(repoDir, ...path.split('/'));
    try {
      if (!(await lstat(absPath)).isFile()) continue;
    } catch {
      continue;
    }
    const text = await readTextFile(absPath);
    if (text !== undefined && !onFile({ path, text })) return;
  }
}

/**
 * Walks the Repo_Dir and calls `onFile` for each text file that is not skipped, files under a `src` folder first
 * and each group in walk order (depth first, entry names in code unit order), until it returns false. Symbolic
 * links are never followed, so the walk cannot leave the Repo_Dir.
 */
export async function walkRepo(repoDir: string, onFile: (file: RepoFile) => boolean): Promise<void> {
  const paths = (await listRepo(repoDir)).filter((path) => !isSkippedPath(path)).sort(compareSourceFirst);
  await readListed(repoDir, paths, onFile);
}

async function git(repoDir: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd: repoDir,
    encoding: 'utf8',
    maxBuffer: GIT_OUTPUT_LIMIT,
    timeout: GIT_TIMEOUT_MS,
    windowsHide: true,
  });
  return stdout;
}

/** True when the Repo_Dir is inside a git work tree; false when it is not, git is missing or the directory is. */
async function isGitWorkTree(repoDir: string): Promise<boolean> {
  try {
    return (await git(repoDir, ['rev-parse', '--is-inside-work-tree'])).trim() === 'true';
  } catch {
    return false;
  }
}

/** Orders paths as the directory walk does: segment by segment, in code unit order. */
function comparePaths(a: string, b: string): number {
  const as = a.split('/');
  const bs = b.split('/');
  for (let i = 0; i < Math.min(as.length, bs.length); i += 1) {
    if (as[i] !== bs[i]) return (as[i] as string) < (bs[i] as string) ? -1 : 1;
  }
  return as.length - bs.length;
}

const isSource = (path: string): boolean => path.split('/').slice(0, -1).includes('src');

/** Files under a `src` folder first, so the file cap is spent on source code before scripts and config. */
function compareSourceFirst(a: string, b: string): number {
  return Number(isSource(b)) - Number(isSource(a)) || comparePaths(a, b);
}

/**
 * Calls `onFile` for each text file git tracks under the Repo_Dir that is not skipped, files under a `src` folder
 * first and each group in walk order, until it returns false, so git-ignored files are never read. Symbolic links
 * and submodules are skipped. When `git ls-files` fails inside a work tree nothing is searched, rather than falling
 * back to a walk that would reach ignored files.
 */
export async function walkTracked(repoDir: string, onFile: (file: RepoFile) => boolean): Promise<void> {
  let listed: string;
  try {
    listed = await git(repoDir, ['-c', 'core.quotePath=false', 'ls-files', '-z', '--cached']);
  } catch {
    return;
  }
  const paths = [...new Set(listed.split('\0').filter((p) => p !== ''))]
    .filter((path) => !isSkippedPath(path))
    .sort(compareSourceFirst);
  await readListed(repoDir, paths, onFile);
}

/** The 1-based lines of a file that contain a term, as literal case-sensitive substrings, in line then term order. */
export function searchText(file: RepoFile, terms: readonly string[]): AreaFile | undefined {
  const matches: AreaFile['matches'] = [];
  file.text.split('\n').forEach((line, index) => {
    for (const term of terms) {
      if (line.includes(term)) matches.push({ line: index + 1, term });
    }
  });
  return matches.length === 0 ? undefined : { path: file.path, matches };
}

/**
 * Searches the Repo_Dir for the Search_Terms, stopping after the 10th file with a match. In a git work tree only
 * tracked files are searched; elsewhere the directory is walked.
 */
export async function searchArea(repoDir: string | undefined, terms: string[]): Promise<AreaResult> {
  if (repoDir === undefined) return { kind: 'no-repo-dir', terms };
  const files: AreaFile[] = [];
  const walk = (await isGitWorkTree(repoDir)) ? walkTracked : walkRepo;
  await walk(repoDir, (file) => {
    const found = searchText(file, terms);
    if (found !== undefined) files.push(found);
    return files.length < AREA_FILE_LIMIT;
  });
  return { kind: 'searched', terms, files, stoppedAtLimit: files.length >= AREA_FILE_LIMIT };
}
