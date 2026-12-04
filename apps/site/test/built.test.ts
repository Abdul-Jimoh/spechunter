// @vitest-environment node
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { JSDOM } from 'jsdom';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pageEntry } from '../../../src/site/static.js';
import { writeDocs } from '../build/docs.js';
import { collectFacts, nodeReader, REPO_ROOT } from '../build/facts.js';
import { siteViteConfig } from '../build/vite.js';

let workDir: string;
let outDir: string;

function allFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? allFiles(path) : [path];
  });
}

const htmlFiles = (): string[] => allFiles(outDir).filter((f) => f.endsWith('.html'));

/** A same-origin, root-relative reference that names a file in the build output. */
function assertLocal(ref: string, from: string): void {
  expect(ref, `${from}: ${ref}`).toMatch(/^\/(?!\/)/);
  const file = join(outDir, ref.split(/[?#]/, 1)[0]!);
  expect(existsSync(file), `${from}: ${ref} is not in the build output`).toBe(true);
}

// The test writes its own Site_Facts rather than reading dist/site-facts.json, so it needs no `npm run build:site`
// first; `global-setup.ts` compiles the dist/mcp/tools.js the facts read when it is missing.
beforeAll(async () => {
  workDir = mkdtempSync(join(tmpdir(), 'site-build-'));
  outDir = join(workDir, 'site-assets');
  const factsPath = join(workDir, 'site-facts.json');
  writeFileSync(factsPath, JSON.stringify(await collectFacts(nodeReader(REPO_ROOT))));
  await build({ ...siteViteConfig(outDir, undefined, factsPath), logLevel: 'silent' });
  writeDocs(outDir);
}, 60000);

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

describe('built Site_Assets', () => {
  it('holds the HTML entry of every Site_Page path that src/site/static.ts serves', () => {
    const docs = (JSON.parse(readFileSync('docs/guide/manifest.json', 'utf8')) as { pages: { slug: string }[] }).pages;
    for (const path of ['/', '/lab', '/autopsy', '/autopsy/12', '/judges', '/docs', ...docs.map((p) => `/docs/${p.slug}`)]) {
      const entry = pageEntry(path);
      expect(entry, path).toBeDefined();
      expect(existsSync(join(outDir, entry!)), `${path} -> ${entry}`).toBe(true);
    }
  });

  it('references only same-origin files that exist, with no inline script or style (interface 1.7, 1.8)', () => {
    for (const file of htmlFiles()) {
      const from = relative(outDir, file);
      const doc = new JSDOM(readFileSync(file, 'utf8')).window.document;
      for (const script of Array.from(doc.querySelectorAll('script'))) {
        expect(script.getAttribute('src'), `${from}: inline script`).not.toBeNull();
        assertLocal(script.getAttribute('src')!, from);
      }
      for (const link of Array.from(doc.querySelectorAll('link[href]'))) assertLocal(link.getAttribute('href')!, from);
      for (const img of Array.from(doc.querySelectorAll('img[src]'))) assertLocal(img.getAttribute('src')!, from);
      expect(doc.querySelectorAll('style'), `${from}: style element`).toHaveLength(0);
      for (const el of Array.from(doc.querySelectorAll('*'))) {
        const names = el.getAttributeNames();
        expect(names.filter((n) => n === 'style' || n.startsWith('on')), `${from}: <${el.tagName}>`).toEqual([]);
      }
      for (const a of Array.from(doc.querySelectorAll('a[href]'))) {
        expect(a.getAttribute('href'), `${from}: link`).toMatch(/^(\/(?!\/)|#)/);
      }
    }
  });

  it('loads fonts from the Site_Assets with each licence file beside them (interface 21.4)', () => {
    const css = allFiles(outDir).filter((f) => f.endsWith('.css'));
    expect(css.length).toBeGreaterThan(0);
    const urls = css.flatMap((f) => Array.from(readFileSync(f, 'utf8').matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g), (m) => m[1]!));
    const fonts = urls.filter((u) => u.endsWith('.woff2'));
    expect(fonts).toHaveLength(5);
    for (const url of urls) assertLocal(url, 'css');
    for (const url of fonts) {
      expect(url).toMatch(/^\/fonts\/[a-z-]+\/[^/]+\.woff2$/);
      expect(existsSync(join(outDir, url.slice(1).replace(/[^/]+$/, 'OFL.txt'))), url).toBe(true);
    }
  });

  it('gives each page a unique title, one h1, a skip link to main and the landmarks (interface 23.10)', () => {
    const titles = new Set<string>();
    for (const file of htmlFiles()) {
      const from = relative(outDir, file);
      const doc = new JSDOM(readFileSync(file, 'utf8')).window.document;
      titles.add(doc.title);
      expect(doc.querySelectorAll('h1'), from).toHaveLength(1);
      expect(doc.querySelector('a.skip-link')?.getAttribute('href'), from).toBe('#main');
      expect(doc.querySelector('main#main'), from).not.toBeNull();
      expect(doc.querySelectorAll('header'), from).toHaveLength(1);
      // The Docs pages add their own labelled sidebar navigation beside the main one.
      expect(doc.querySelectorAll('nav[aria-label="Main"]'), from).toHaveLength(1);
      expect(doc.querySelectorAll('[aria-live]'), from).toHaveLength(1);
    }
    expect(titles.size).toBe(htmlFiles().length);
  });

  it('gives every page a description and Open Graph tags with its own URL and a same-origin image (interface 1.10)', () => {
    const descriptions = new Map<string, string>();
    const urls = new Set<string>();
    for (const file of htmlFiles()) {
      const from = relative(outDir, file);
      const doc = new JSDOM(readFileSync(file, 'utf8')).window.document;
      const meta = (selector: string): string => {
        const els = doc.querySelectorAll(`meta[${selector}]`);
        expect(els, `${from}: ${selector}`).toHaveLength(1);
        return els[0]!.getAttribute('content') ?? '';
      };
      const description = meta('name="description"');
      expect(description.length, from).toBeGreaterThan(20);
      expect(description.length, from).toBeLessThanOrEqual(160);
      expect(meta('property="og:description"'), from).toBe(description);
      expect(meta('property="og:title"'), from).toBe(doc.title);
      expect(meta('property="og:type"'), from).toBe('website');
      const url = meta('property="og:url"');
      expect(url, from).toMatch(/^https:\/\/spechunter\.fly\.dev\//);
      // docs/index.html serves /docs; every other file serves the path of its name.
      const path = from === 'index.html' ? '/' : `/${from.replace(/(\/index)?\.html$/, '')}`;
      expect(new URL(url).pathname, from).toBe(path);
      urls.add(url);
      const image = new URL(meta('property="og:image"'));
      expect(image.origin, from).toBe('https://spechunter.fly.dev');
      assertLocal(image.pathname, from);
      descriptions.set(from, description);
    }
    expect(urls.size).toBe(htmlFiles().length);
    // Each Docs page is described by its own opening text.
    const docsPages = [...descriptions].filter(([f]) => f.startsWith('docs/') && f !== 'docs/index.html');
    expect(new Set(docsPages.map(([, d]) => d)).size).toBe(docsPages.length);
    expect(new Set([...descriptions].filter(([f]) => !f.startsWith('docs/')).map(([, d]) => d)).size).toBe(4);
  });
  it('writes no GitHub or video link into the Site_Assets (interface 20.4)', () => {
    const text = allFiles(outDir)
      .filter((f) => /\.(html|js|css|json)$/.test(f))
      .map((f) => readFileSync(f, 'utf8'));
    for (const t of text) expect(t).not.toMatch(/github\.com|youtube\.com|youtu\.be|vimeo\.com/i);
  });
});
