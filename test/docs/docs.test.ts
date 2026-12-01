import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  envNamesIn,
  envReadsIn,
  envReadsUnder,
  missingPaths,
  missingScripts,
  OTEL_SDK_VARIABLES,
  routesIn,
  unservedRoutes,
  type ManifestPage,
} from './checks.js';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const guideDir = join(repoRoot, 'docs', 'guide');
const manifest = JSON.parse(readFileSync(join(guideDir, 'manifest.json'), 'utf8')) as { pages: ManifestPage[] };
const pages = manifest.pages.map((page) => ({ ...page, text: readFileSync(join(guideDir, page.file), 'utf8') }));
const envPage = pages.find((page) => page.slug === 'environment-variables')!;
const huntApiPage = pages.find((page) => page.slug === 'hunt-api')!;
const securityPage = pages.find((page) => page.slug === 'security-model')!;

// **Validates: Requirements 18.1**
describe('Docs_Manifest', () => {
  it('lists the ten Docs_Pages in sidebar order and groups', () => {
    expect(manifest.pages.map((page) => [page.group, page.title])).toEqual([
      ['Start', 'Quickstart'],
      ['Start', 'How checks are made'],
      ['Start', 'Writing watchable requirements'],
      ['Connect', 'Send traces (OTLP)'],
      ['Connect', 'Bindings file'],
      ['Connect', 'MCP server for Kiro'],
      ['Reference', 'Hunt API'],
      ['Reference', 'Bugfix spec format'],
      ['Reference', 'Environment variables'],
      ['Reference', 'Security model'],
    ]);
  });

  it('keeps the slugs the Site pages already link to', () => {
    const slugs = manifest.pages.map((page) => page.slug);
    for (const slug of ['writing-watchable-requirements', 'send-traces', 'mcp-server']) expect(slugs).toContain(slug);
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  it('names every markdown file of the Docs_Folder once, and each page starts with its title', () => {
    const files = readdirSync(guideDir).filter((name) => name.endsWith('.md')).sort();
    expect(manifest.pages.map((page) => page.file).sort()).toEqual(files);
    for (const page of pages) expect(page.text.split('\n', 1)[0], page.file).toBe(`# ${page.title}`);
  });
});

// **Validates: Requirements 18.6**
describe('Docs_Pages match the code', () => {
  const read = envReadsUnder(repoRoot);

  it('name only npm scripts that a package.json defines', () => {
    for (const page of pages) expect(missingScripts(page.text, repoRoot), page.file).toEqual([]);
  });

  it('name only environment variables that a source file reads', () => {
    for (const page of pages) {
      const unknown = envNamesIn(page.text).filter((name) => !read.has(name) && !OTEL_SDK_VARIABLES.includes(name));
      expect(unknown, page.file).toEqual([]);
    }
  });

  it('name only repository paths that exist', () => {
    for (const page of pages) expect(missingPaths(page.text, repoRoot), page.file).toEqual([]);
  });

  it('name only routes the code serves', async () => {
    for (const page of pages) expect(await unservedRoutes(page.text), page.file).toEqual([]);
  });
});

// **Validates: Requirements 18.2, 18.3, 18.4, 18.7**
describe('Reference pages cover the code', () => {
  it('the Environment variables page lists every variable the sources read', () => {
    const read = [...envReadsUnder(repoRoot)].sort();
    expect(read.length).toBeGreaterThanOrEqual(30);
    const listed = new Set(envNamesIn(envPage.text));
    expect(read.filter((name) => !listed.has(name))).toEqual([]);
    for (const name of OTEL_SDK_VARIABLES) expect(listed).toContain(name);
  });

  it('the Hunt API page lists every Hunt_API and Site_Views route', () => {
    const routes = routesIn(huntApiPage.text);
    for (const route of [
      '/api/v1/checks',
      '/api/v1/violations',
      '/api/v1/violations/<id>',
      '/api/v1/traces/<traceId>',
      '/site-api/v1/lab',
      '/site-api/v1/requirements',
      '/site-api/v1/violations',
      '/site-api/v1/violations/<id>',
      '/site-api/v1/violations/<id>/traces/<traceId>',
      '/site-api/v1/violations/<id>/bugfix.md',
      '/site-api/v1/violations/<id>/bugfix.zip',
      '/site-api/v1/config',
      '/site-api/v1/faults',
      '/site-api/v1/faults/<name>',
    ]) {
      expect(routes, route).toContain(route);
    }
    for (const parameter of ['spec', 'criterion', 'status', 'since', 'limit', 'cursor']) {
      expect(huntApiPage.text).toContain(`\`${parameter}\``);
    }
  });

  it('the Security model page covers the tokens, the guard, the Site_Views and the fault limits', () => {
    for (const phrase of [
      'SPECHUNTER_API_TOKEN',
      'SPECHUNTER_INGEST_TOKEN',
      '## Evidence guard',
      '## Site views',
      '6 in any 60 s',
      '60 in any 60 s',
      '20 per client address',
      '## Fault hold',
      '120 s',
    ]) {
      expect(securityPage.text, phrase).toContain(phrase);
    }
  });
});

describe('the docs checks catch a wrong page', () => {
  const wrong = [
    'Run `npm run no-such-script` or `npm run start -w demo/shop`, then `npm run build:catalog -w demo/shop`.',
    'Set `SPECHUNTER_NO_SUCH_VAR` and read `src/no-such-file.ts`.',
    'Call `GET /api/v1/no-such-route` or `GET /site-api/v1/violations/<id>/nothing` or `POST /site-api/v1/faults/fire`.',
  ].join('\n');

  it('reports a missing script, unknown variable, missing path and unserved routes', async () => {
    expect(missingScripts(wrong, repoRoot)).toEqual(['no-such-script']);
    expect(envNamesIn(wrong).filter((name) => !envReadsUnder(repoRoot).has(name))).toEqual(['SPECHUNTER_NO_SUCH_VAR']);
    expect(missingPaths(wrong, repoRoot)).toEqual(['src/no-such-file.ts']);
    expect(await unservedRoutes(wrong)).toEqual([
      '/api/v1/no-such-route',
      '/site-api/v1/violations/<id>/nothing',
      '/site-api/v1/faults/fire',
    ]);
  });

  it('reports a variable read by a source but missing from a page', () => {
    const reads = envReadsIn("const a = env.SPECHUNTER_A; const b = env['SHOP_B']; const c = env[name]; read(env, 'TRAFFIC_C')");
    expect([...reads].sort()).toEqual(['SHOP_B', 'SPECHUNTER_A', 'TRAFFIC_C']);
    const listed = new Set(envNamesIn('| `SPECHUNTER_A` | a |'));
    expect([...reads].filter((name) => !listed.has(name)).sort()).toEqual(['SHOP_B', 'TRAFFIC_C']);
  });
});
