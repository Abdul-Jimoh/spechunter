// @vitest-environment node
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SITE = fileURLToPath(new URL('..', import.meta.url));

function filesUnder(dir: string, skip: ReadonlySet<string> = new Set()): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (skip.has(relative(SITE, path))) continue;
    if (statSync(path).isDirectory()) out.push(...filesUnder(path, skip));
    else out.push(path);
  }
  return out;
}

function matches(files: string[], pattern: RegExp): string[] {
  return files.flatMap((file) =>
    readFileSync(file, 'utf8')
      .split('\n')
      .flatMap((line, i) => (pattern.test(line) ? [`${relative(SITE, file)}:${i + 1}: ${line.trim()}`] : [])),
  );
}

describe('Site_Source scan', () => {
  it('uses no HTML-writing DOM API under apps/site/src (interface 10.2)', () => {
    const files = filesUnder(join(SITE, 'src'));
    expect(files.length).toBeGreaterThan(0);
    expect(matches(files, /innerHTML|insertAdjacentHTML|outerHTML/)).toEqual([]);
  });

  it('holds no hard-coded GitHub or video link in any source file (interface 20.4)', () => {
    // fonts/ holds the licence texts and their source notes, which are not Site source; test/ holds this pattern.
    const files = filesUnder(SITE, new Set(['fonts', 'test', 'node_modules', 'e2e'])).filter((f) =>
      /\.(ts|html|css|json|svg)$/.test(f),
    );
    expect(files.length).toBeGreaterThan(0);
    expect(matches(files, /github\.com|youtube\.com|youtu\.be|vimeo\.com|loom\.com|\.(mp4|webm|mov)\b/i)).toEqual([]);
  });
});
