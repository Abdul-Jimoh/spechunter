import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { handleApiRequest, type ApiDeps } from '../../src/api/handler.js';
import { FAULT_NAMES, FAULTS_PATH, isFaultsPath } from '../../src/site/faults.js';
import { answerSiteRequest, type SiteViewsDeps } from '../../src/site/views.js';

/** The Docs_Folder's manifest entry for one Docs_Page. */
export interface ManifestPage {
  slug: string;
  title: string;
  file: string;
  group: string;
}

export const ENV_NAME = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g;

/**
 * Standard OpenTelemetry variables read by the exporter the demo shop builds with no options
 * (`demo/shop/src/telemetry.ts`), inside the installed SDK rather than in this repository's source.
 */
export const OTEL_SDK_VARIABLES: readonly string[] = [
  'OTEL_EXPORTER_OTLP_ENDPOINT',
  'OTEL_EXPORTER_OTLP_TRACES_ENDPOINT',
  'OTEL_EXPORTER_OTLP_HEADERS',
];

/** The source folders whose environment reads the Environment variables page must cover (interface 18.2). */
export const ENV_SOURCE_DIRS: readonly string[] = ['src', 'demo/shop/src', 'demo/shop/scripts', 'apps/site/build'];

function codeFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...codeFiles(path));
    else if (/\.(ts|mjs|js)$/.test(name) && !name.endsWith('.d.ts')) out.push(path);
  }
  return out;
}

const PROJECT_PREFIX = /^(SPECHUNTER|SHOP|TRAFFIC|OTEL)_/;

/**
 * The environment variables one source text reads: `env.X`, `parent.X` (the demo launcher's name for the parent
 * environment), `env['X']`, and, in a file that indexes an env object by a variable, a quoted project-prefixed
 * name, the form `readNumber(env, 'TRAFFIC_X')` and the Site_Links table use.
 */
export function envReadsIn(text: string): Set<string> {
  const names = new Set<string>();
  for (const m of text.matchAll(/\b(?:env|parent)\.([A-Z][A-Z0-9_]*)\b/g)) names.add(m[1]!);
  for (const m of text.matchAll(/\benv\[\s*['"]([A-Z][A-Z0-9_]*)['"]\s*\]/g)) names.add(m[1]!);
  if (/\benv\[\s*[a-z]/.test(text)) {
    for (const m of text.matchAll(/['"]([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)['"]/g)) {
      if (PROJECT_PREFIX.test(m[1]!)) names.add(m[1]!);
    }
  }
  return names;
}

export function envReadsUnder(repoRoot: string, dirs: readonly string[] = ENV_SOURCE_DIRS): Set<string> {
  const names = new Set<string>();
  for (const dir of dirs) {
    for (const file of codeFiles(join(repoRoot, dir))) {
      for (const name of envReadsIn(readFileSync(file, 'utf8'))) names.add(name);
    }
  }
  return names;
}

export function envNamesIn(markdown: string): string[] {
  return [...new Set(markdown.match(ENV_NAME) ?? [])];
}

/** Each `npm run <script>`, `npm start` or `npm test` in the text, with the workspace given by `-w`, if any. */
export function npmScriptsIn(markdown: string): { script: string; workspace?: string }[] {
  const out: { script: string; workspace?: string }[] = [];
  for (const line of markdown.split('\n')) {
    for (const m of line.matchAll(/\bnpm\s+(?:run\s+(?:--\S+\s+)*([a-z][\w:.-]*)|(start|test))\b([^`&|;]*)/g)) {
      const script = m[1] ?? m[2]!;
      const ws = /(?:^|\s)(?:-w|--workspace)[\s=]+(\S+)/.exec(m[3] ?? '');
      out.push(ws ? { script, workspace: ws[1]! } : { script });
    }
  }
  return out;
}

function scriptsOf(repoRoot: string, packageDir: string): Record<string, string> | undefined {
  const file = join(repoRoot, packageDir, 'package.json');
  if (!existsSync(file)) return undefined;
  return (JSON.parse(readFileSync(file, 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {};
}

export function missingScripts(markdown: string, repoRoot: string): string[] {
  return npmScriptsIn(markdown)
    .filter(({ script, workspace }) => {
      const scripts = scriptsOf(repoRoot, workspace ?? '.');
      return scripts === undefined || !Object.hasOwn(scripts, script);
    })
    .map(({ script, workspace }) => (workspace ? `${script} -w ${workspace}` : script));
}

const CHECKED_PATH_PREFIXES = ['src/', 'test/', 'demo/', 'apps/', 'docs/', '.kiro/', 'proto/'];
// Generated or private-by-design locations: a path under them need not exist in a fresh checkout.
const GENERATED_SEGMENTS = new Set(['var', 'dist', 'node_modules']);

/** Repository paths named in inline code, outside fenced blocks: tokens under a tracked top-level folder. */
export function repoPathsIn(markdown: string): string[] {
  const prose = markdown.replace(/^```[\s\S]*?^```/gm, '');
  const paths = new Set<string>();
  for (const m of prose.matchAll(/`([^`\n]+)`/g)) {
    for (const raw of m[1]!.split(/\s+/)) {
      const token = raw.replace(/[),.:;]+$/, '');
      if (!CHECKED_PATH_PREFIXES.some((prefix) => token.startsWith(prefix))) continue;
      if (/[<>*${}]/.test(token)) continue;
      if (token.split('/').some((segment) => GENERATED_SEGMENTS.has(segment))) continue;
      paths.add(token);
    }
  }
  return [...paths];
}

export function missingPaths(markdown: string, repoRoot: string): string[] {
  return repoPathsIn(markdown).filter((path) => !existsSync(join(repoRoot, path)));
}

/** Hunt_API, Site_Views and OTLP paths named anywhere in the text, with placeholders like `<id>` kept. */
export function routesIn(markdown: string): string[] {
  const routes = new Set<string>();
  // "/api/v1" never occurs inside "/site-api/v1", and "/v1" after "api" is part of one of those two prefixes.
  for (const m of markdown.matchAll(/(?:\/site-api\/v1|\/api\/v1|(?<!api)\/v1)(?:\/(?:[\w.-]|<[^>\s]*>)*)*/g)) {
    routes.add(m[0]);
  }
  return [...routes];
}

const SILENT_LOG = { info() {}, warn() {}, error() {} };

const throwingReader = new Proxy(
  {},
  {
    get() {
      return () => {
        throw new Error('docs test: no store');
      };
    },
  },
);

function apiServes(path: string): boolean {
  const deps = {
    reader: throwingReader,
    heldChecks: () => [],
    apiToken: 'docs-test-token',
    cwd: process.cwd(),
    log: SILENT_LOG,
  } as unknown as ApiDeps;
  try {
    const response = handleApiRequest({ method: 'GET', url: path, authorization: 'Bearer docs-test-token' }, deps);
    return !(response.status === 404 && response.body.includes('no such Hunt API route'));
  } catch {
    // Anything that throws got past route matching.
    return true;
  }
}

async function siteServes(path: string): Promise<boolean> {
  if (isFaultsPath(path)) {
    if (path === FAULTS_PATH) return true;
    const name = path.slice(FAULTS_PATH.length + 1);
    return name === '1' || (FAULT_NAMES as readonly string[]).includes(name);
  }
  // Every matched Site_Views route answers 405 to a POST before it reads anything; an unmatched one answers 404.
  const deps = { log: SILENT_LOG } as unknown as SiteViewsDeps;
  const answer = await answerSiteRequest({ method: 'POST', url: path, clientAddress: 'docs-test' }, deps);
  return answer.status === 405;
}

/** The routes in the text that the code does not serve. A bare prefix such as `/api/v1/` is allowed. */
export async function unservedRoutes(markdown: string): Promise<string[]> {
  const out: string[] = [];
  for (const route of routesIn(markdown)) {
    if (route === '/api/v1/' || route === '/site-api/v1/') continue;
    const path = route.replace(/<[^>]*>/g, '1');
    let served: boolean;
    if (path.startsWith('/site-api/v1/')) served = await siteServes(path);
    else if (path.startsWith('/api/v1/')) served = apiServes(path);
    else served = path === '/v1/traces';
    if (!served) out.push(route);
  }
  return out;
}
