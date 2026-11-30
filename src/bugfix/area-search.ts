import type { Dirent } from 'node:fs';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AreaFile, AreaResult } from './report.js';

/** A text file found under the Repo_Dir; `path` is relative to it with `/` separators. */
export interface RepoFile {
  path: string;
  text: string;
}

export const AREA_FILE_LIMIT = 20;
export const AREA_SIZE_LIMIT = 1024 * 1024;
const SKIPPED_DIRS = new Set(['node_modules', 'dist', '.git', 'var']);
const BINARY_SNIFF_BYTES = 8 * 1024;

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

/**
 * Walks the Repo_Dir depth first in code unit order of entry names, calling `onFile` for each text file until it
 * returns false. Symbolic links are never followed, so the walk cannot leave the Repo_Dir.
 */
export async function walkRepo(repoDir: string, onFile: (file: RepoFile) => boolean): Promise<void> {
  async function walk(absDir: string, relDir: string): Promise<boolean> {
    const entries = await readEntries(absDir);
    if (entries === undefined) return true;
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const absPath = join(absDir, entry.name);
      const relPath = relDir === '' ? entry.name : `${relDir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (SKIPPED_DIRS.has(entry.name)) continue;
        if (!(await walk(absPath, relPath))) return false;
      } else if (entry.isFile()) {
        const text = await readTextFile(absPath);
        if (text !== undefined && !onFile({ path: relPath, text })) return false;
      }
    }
    return true;
  }
  await walk(repoDir, '');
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

/** Searches the Repo_Dir for the Search_Terms, stopping after the 20th file with a match. */
export async function searchArea(repoDir: string | undefined, terms: string[]): Promise<AreaResult> {
  if (repoDir === undefined) return { kind: 'no-repo-dir', terms };
  const files: AreaFile[] = [];
  await walkRepo(repoDir, (file) => {
    const found = searchText(file, terms);
    if (found !== undefined) files.push(found);
    return files.length < AREA_FILE_LIMIT;
  });
  return { kind: 'searched', terms, files, stoppedAtLimit: files.length >= AREA_FILE_LIMIT };
}
