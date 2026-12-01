import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const manifest = JSON.parse(readFileSync(join(repoRoot, 'docs', 'guide', 'manifest.json'), 'utf8')) as {
  pages: { file: string }[];
};

/** The paths `git check-ignore` reports as ignored, judged by the ignore rules alone (not the index). */
function ignored(paths: string[]): string[] {
  const result = spawnSync('git', ['check-ignore', '--no-index', '--stdin'], {
    cwd: repoRoot,
    encoding: 'utf8',
    input: paths.join('\n') + '\n',
  });
  // Exit 0: some path is ignored; 1: none is; anything else is a git failure.
  expect([0, 1], result.stderr).toContain(result.status);
  return result.stdout.split('\n').filter((line) => line.length > 0);
}

// **Validates: Requirements 19.1, 19.6**
describe('Docs_Folder and git', () => {
  it('ignores no Docs_Page and not the Docs_Manifest', () => {
    const paths = ['docs/guide/manifest.json', ...manifest.pages.map((page) => `docs/guide/${page.file}`)];
    expect(paths).toHaveLength(11);
    expect(ignored(paths)).toEqual([]);
  });

  it('keeps docs/PROGRESS.md ignored', () => {
    expect(ignored(['docs/PROGRESS.md'])).toEqual(['docs/PROGRESS.md']);
  });

  it('makes no exception beyond the Docs_Folder pages and manifest', () => {
    expect(ignored(['docs/notes.md', 'docs/guide/drafts/page.md'])).toEqual(['docs/notes.md', 'docs/guide/drafts/page.md']);
  });
});
