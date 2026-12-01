import { existsSync } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * `dist/site-assets/` at the repository root, from both `src/site/` and the compiled `dist/site/`. The Site_Assets
 * are not in `dist/site/` because `tsc` writes this server code there.
 */
export function defaultAssetsDir(): string {
  return fileURLToPath(new URL('../../dist/site-assets', import.meta.url));
}

export function assetsDirExists(assetsDir: string): boolean {
  return existsSync(assetsDir);
}

export interface StaticRequest {
  method: string;
  /** The request target as received, query string included. */
  url: string;
}

export interface StaticResponse {
  status: number;
  headers: Record<string, string>;
  /** Empty for HEAD; Content-Length still gives the file size. */
  body: Buffer;
}

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const DOCS_SLUG = /^[a-z0-9][a-z0-9-]*$/;

/** The HTML entry of a Site_Page path, or undefined when the path is not a Site_Page. */
export function pageEntry(path: string): string | undefined {
  switch (path) {
    case '/':
      return 'index.html';
    case '/lab':
      return 'lab.html';
    case '/autopsy':
      return 'autopsy.html';
    case '/judges':
      return 'judges.html';
    case '/docs':
      return 'docs/index.html';
  }
  const [, first, second, ...rest] = path.split('/');
  if (rest.length > 0 || second === undefined || second === '') return undefined;
  // The Autopsy_Page itself states "not found" for an id that is not a positive integer (interface 7.12).
  if (first === 'autopsy') return 'autopsy.html';
  if (first === 'docs' && DOCS_SLUG.test(second)) return `docs/${second}.html`;
  return undefined;
}

function json(status: number, message: string, extra: Record<string, string> = {}): StaticResponse {
  return {
    status,
    headers: { 'Content-Type': 'application/json', ...extra },
    body: Buffer.from(JSON.stringify({ error: { message } })),
  };
}

const notFound = (): StaticResponse => json(404, 'not found');

/** Decoded path segments, or undefined for anything that could step out of the folder or is not a plain name. */
function safeSegments(rawPath: string): string[] | undefined {
  if (rawPath.includes('\\') || /%5c/i.test(rawPath)) return undefined;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return undefined;
  }
  if (!decoded.startsWith('/') || decoded.includes('\\') || decoded.includes('\0')) return undefined;
  const segments = decoded.split('/').slice(1);
  if (segments.some((s) => s === '..' || s === '.')) return undefined;
  return segments;
}

/** The real path of a regular file inside the folder, or undefined (missing, a directory, or a link out). */
async function containedFile(assetsDir: string, relative: string[]): Promise<string | undefined> {
  try {
    const root = await realpath(assetsDir);
    const real = await realpath(join(root, ...relative));
    if (!real.startsWith(root + sep)) return undefined;
    return (await stat(real)).isFile() ? real : undefined;
  } catch {
    return undefined;
  }
}

async function fileResponse(file: string, method: string, extra: Record<string, string> = {}): Promise<StaticResponse> {
  const content = await readFile(file);
  return {
    status: 200,
    headers: {
      'Content-Type': CONTENT_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': String(content.length),
      ...extra,
    },
    body: method === 'HEAD' ? Buffer.alloc(0) : content,
  };
}

const methodAllowed = (method: string): boolean => method === 'GET' || method === 'HEAD';
const notAllowed = (): StaticResponse => json(405, 'method not allowed', { Allow: 'GET, HEAD' });

/**
 * Answers a Site_Page or Site_Assets request from files inside `assetsDir` only (interface 1.3, 1.5, 1.6, 19.4).
 * Every other path is 404.
 */
export async function serveStatic(request: StaticRequest, assetsDir: string): Promise<StaticResponse> {
  const rawPath = request.url.split('?', 1)[0]!;
  const segments = safeSegments(rawPath);
  if (segments === undefined) return notFound();
  const path = `/${segments.join('/')}`;

  const entry = pageEntry(path);
  if (entry !== undefined) {
    if (!methodAllowed(request.method)) return notAllowed();
    if (!assetsDirExists(assetsDir)) return siteNotBuilt();
    const file = await containedFile(assetsDir, entry.split('/'));
    if (file === undefined) return entry.startsWith('docs/') && entry !== 'docs/index.html' ? notFound() : siteNotBuilt();
    return fileResponse(file, request.method, { 'Cache-Control': 'no-cache' });
  }

  const file = await containedFile(assetsDir, segments);
  if (file === undefined) return notFound();
  if (!methodAllowed(request.method)) return notAllowed();
  return fileResponse(file, request.method);
}

function siteNotBuilt(): StaticResponse {
  return {
    status: 503,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    body: Buffer.from('The Site is not built: run npm run build:site\n'),
  };
}
