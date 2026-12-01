import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SITE_CSP, applySiteHeaders } from '../../src/site/headers.js';
import { defaultAssetsDir, pageEntry, serveStatic } from '../../src/site/static.js';

const SECRET = 'outside-the-assets-folder-7c2e';

let root: string;
let assets: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'spechunter-static-'));
  assets = join(root, 'site-assets');
  mkdirSync(join(assets, 'docs'), { recursive: true });
  mkdirSync(join(assets, 'assets'));
  mkdirSync(join(root, 'outside'));
  for (const page of ['index', 'lab', 'autopsy', 'judges']) writeFileSync(join(assets, `${page}.html`), `<h1>${page}</h1>`);
  writeFileSync(join(assets, 'docs', 'index.html'), '<h1>docs</h1>');
  writeFileSync(join(assets, 'docs', 'sending-traces.html'), '<h1>sending traces</h1>');
  writeFileSync(join(assets, 'assets', 'app.js'), 'console.log(1);');
  writeFileSync(join(root, 'outside', 'secret.txt'), SECRET);
  writeFileSync(join(root, 'site-assets-sibling.txt'), SECRET);
  symlinkSync(join(root, 'outside', 'secret.txt'), join(assets, 'assets', 'link.txt'));
  symlinkSync(join(root, 'outside'), join(assets, 'linkdir'));
  symlinkSync(join(root, 'outside', 'secret.txt'), join(assets, 'docs', 'leak.html'));
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

const get = (url: string, method = 'GET') => serveStatic({ method, url }, assets);

describe('pageEntry', () => {
  it('maps each Site_Page path to its HTML entry', () => {
    expect(pageEntry('/')).toBe('index.html');
    expect(pageEntry('/lab')).toBe('lab.html');
    expect(pageEntry('/autopsy')).toBe('autopsy.html');
    expect(pageEntry('/autopsy/12')).toBe('autopsy.html');
    expect(pageEntry('/autopsy/abc')).toBe('autopsy.html');
    expect(pageEntry('/judges')).toBe('judges.html');
    expect(pageEntry('/docs')).toBe('docs/index.html');
    expect(pageEntry('/docs/sending-traces')).toBe('docs/sending-traces.html');
    for (const path of ['/lab/', '/autopsy/', '/autopsy/1/2', '/docs/Sending', '/docs/a.b', '/judge', '/index.html']) {
      expect(pageEntry(path), path).toBeUndefined();
    }
  });

  it('serves the Site_Assets from dist/site-assets, not the dist/site folder tsc writes', () => {
    expect(defaultAssetsDir().endsWith(join('dist', 'site-assets'))).toBe(true);
  });
});

describe('serveStatic', () => {
  it('serves each page with its HTML and ignores the query string', async () => {
    const cases: [string, string][] = [
      ['/', 'index'],
      ['/lab?filter=violated', 'lab'],
      ['/autopsy', 'autopsy'],
      ['/autopsy/7', 'autopsy'],
      ['/judges', 'judges'],
      ['/docs', 'docs'],
      ['/docs/sending-traces', 'sending traces'],
    ];
    for (const [url, heading] of cases) {
      const res = await get(url);
      expect(res.status, url).toBe(200);
      expect(res.headers['Content-Type']).toBe('text/html; charset=utf-8');
      expect(res.body.toString()).toBe(`<h1>${heading}</h1>`);
    }
    expect((await get('/docs/missing')).status).toBe(404);
  });

  it('serves an asset with its type, and HEAD with the length but no body', async () => {
    const res = await get('/assets/app.js');
    expect(res.status).toBe(200);
    expect(res.headers['Content-Type']).toBe('text/javascript; charset=utf-8');
    expect(res.body.toString()).toBe('console.log(1);');
    const head = await get('/assets/app.js', 'HEAD');
    expect(head.status).toBe(200);
    expect(head.headers['Content-Length']).toBe('15');
    expect(head.body.length).toBe(0);
  });

  it('answers 405 with Allow: GET, HEAD for other methods on pages and assets (1.5)', async () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
      for (const url of ['/', '/lab', '/assets/app.js']) {
        const res = await get(url, method);
        expect(res.status, `${method} ${url}`).toBe(405);
        expect(res.headers.Allow).toBe('GET, HEAD');
      }
    }
  });

  it('answers 404 for traversal, encoded traversal, backslashes and links out of the folder (1.6, 19.4)', async () => {
    const attempts = [
      '/../outside/secret.txt',
      '/assets/../../outside/secret.txt',
      '/%2e%2e/outside/secret.txt',
      '/assets/%2E%2E/%2e%2e/outside/secret.txt',
      '/..%2Foutside%2Fsecret.txt',
      '/%2e%2e%2f%2e%2e%2fsite-assets-sibling.txt',
      '/../site-assets-sibling.txt',
      '/assets\\..\\..\\outside\\secret.txt',
      '/assets%5c..%5c..%5coutside%5csecret.txt',
      '/assets/link.txt',
      '/linkdir/secret.txt',
      '/docs/leak',
      '/docs/leak.html',
      '/assets/app.js%00.html',
      '/%E0%A4%A',
      '/assets',
    ];
    for (const url of attempts) {
      const res = await get(url);
      expect(res.status, url).toBe(404);
      expect(res.body.toString()).not.toContain(SECRET);
    }
  });

  it('answers 404 for a path that is neither a page nor a file', async () => {
    for (const url of ['/nope', '/lab/', '/api', '/site-api', '/favicon.ico']) {
      expect((await get(url)).status, url).toBe(404);
    }
  });

  it('answers 503 for pages and 404 for assets when the folder is missing (1.3)', async () => {
    const missing = join(root, 'not-built');
    for (const url of ['/', '/lab', '/autopsy/3', '/judges', '/docs', '/docs/sending-traces']) {
      const res = await serveStatic({ method: 'GET', url }, missing);
      expect(res.status, url).toBe(503);
      expect(res.body.toString()).toContain('npm run build:site');
    }
    expect((await serveStatic({ method: 'GET', url: '/assets/app.js' }, missing)).status).toBe(404);
  });
});

describe('applySiteHeaders', () => {
  it('sets the CSP, nosniff and no-referrer of design component 1 (1.7)', () => {
    const headers: Record<string, string> = {};
    applySiteHeaders({ setHeader: (name: string, value: string) => ((headers[name] = value), undefined as never) });
    expect(headers).toEqual({
      'Content-Security-Policy': SITE_CSP,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    for (const directive of [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      "font-src 'self'",
      "img-src 'self' data:",
      "connect-src 'self'",
      "frame-ancestors 'none'",
    ]) {
      expect(SITE_CSP.split('; ')).toContain(directive);
    }
    expect(SITE_CSP).not.toContain('unsafe');
  });
});
