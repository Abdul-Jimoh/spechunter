import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FLY_SECRETS, buildHostedChildSpecs, refusal } from '../demo/shop/scripts/hosted.js';
import type { ChildSpec } from '../demo/shop/scripts/demo.js';
import type { HuntReader } from '../src/store/reader.js';
import { createRenderLimiter, handleSiteRequest } from '../src/site/views.js';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const read = (name: string): string => readFileSync(join(repoRoot, name), 'utf8');

const dockerfile = read('Dockerfile');
const entrypoint = read('deploy/entrypoint.sh');
const dockerignore = read('.dockerignore');
const flyToml = read('fly.toml');
const gitignore = read('.gitignore');
const HEALTH_ROUTE = '/site-api/v1/config';

/** Lines with comments and blank lines removed. */
function codeLines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.replace(/\s+#.*$/, '').trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
}

type TomlValue = string | number | boolean;
interface TomlTable {
  name: string;
  array: boolean;
  values: Record<string, TomlValue>;
}

/** Enough TOML for fly.toml: tables, arrays of tables, and string, integer and boolean values. */
function parseToml(text: string): TomlTable[] {
  const tables: TomlTable[] = [{ name: '', array: false, values: {} }];
  for (const line of codeLines(text)) {
    const header = /^(\[\[?)([A-Za-z0-9_.]+)\]\]?$/.exec(line);
    if (header) {
      tables.push({ name: header[2]!, array: header[1] === '[[', values: {} });
      continue;
    }
    const pair = /^([A-Za-z0-9_]+)\s*=\s*(.+)$/.exec(line);
    if (!pair) throw new Error(`fly.toml: cannot read line ${line}`);
    const raw = pair[2]!;
    const value: TomlValue = /^".*"$/.test(raw) ? raw.slice(1, -1) : raw === 'true' ? true : raw === 'false' ? false : Number(raw);
    tables[tables.length - 1]!.values[pair[1]!] = value;
  }
  return tables;
}

const toml = parseToml(flyToml);
const tablesNamed = (name: string): TomlTable[] => toml.filter((t) => t.name === name);
const onlyTable = (name: string): TomlTable => {
  const found = tablesNamed(name);
  expect(found, name).toHaveLength(1);
  return found[0]!;
};

const hostedEnv = {
  SPECHUNTER_INGEST_TOKEN: 'ingest-test-token',
  SHOP_ADMIN_TOKEN: 'admin-test-token',
  SPECHUNTER_API_TOKEN: 'api-test-token',
};
const hosted = buildHostedChildSpecs(hostedEnv, { repoDir: '/app', shopDir: '/app/demo/shop' });
const child = (name: ChildSpec['name']): ChildSpec => hosted.find((s) => s.name === name)!;

/**
 * Whether the build context keeps `path`, under the .dockerignore rules Docker applies: a pattern matches the path or
 * one of its parent folders, `**` spans folders, `*` and `?` stay within one, and the last matching rule wins.
 */
function dockerKeeps(rules: readonly Rule[], path: string): boolean {
  const segments = path.replace(/\/$/, '').split('/');
  const candidates = segments.map((_, i) => segments.slice(0, i + 1).join('/'));
  let kept = true;
  for (const { exception, regex } of rules) {
    if (candidates.some((c) => regex.test(c))) kept = exception;
  }
  return kept;
}

interface Rule {
  exception: boolean;
  regex: RegExp;
}

function patternRegex(pattern: string): RegExp {
  let out = '';
  const p = pattern.replace(/^\/+/, '');
  for (let i = 0; i < p.length; i++) {
    const ch = p[i]!;
    if (p.startsWith('**/', i)) {
      out += '(?:.*/)?';
      i += 2;
    } else if (p.startsWith('/**', i) && i + 3 === p.length) {
      out += '(?:/.*)?';
      i += 2;
    } else if (p.startsWith('**', i)) {
      out += '.*';
      i += 1;
    } else if (ch === '*') out += '[^/]*';
    else if (ch === '?') out += '[^/]';
    else out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
}

const ignoreRules = codeLines(dockerignore);
const compiledRules: Rule[] = ignoreRules.map((rule) => {
  const exception = rule.startsWith('!');
  return { exception, regex: patternRegex(exception ? rule.slice(1) : rule) };
});

function git(args: string[]): string[] | undefined {
  const result = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) return undefined;
  return result.stdout.split('\0').filter((p) => p !== '');
}

describe('Dockerfile (26.1)', () => {
  it('builds every stage on one pinned Node.js 22.13 or later image', () => {
    const images = codeLines(dockerfile)
      .filter((l) => /^FROM\s/i.test(l))
      .map((l) => l.split(/\s+/)[1]!);
    expect(images.length).toBeGreaterThan(0);
    expect(new Set(images).size).toBe(1);
    const version = /^node:(\d+)\.(\d+)\.(\d+)-[a-z-]+$/.exec(images[0]!);
    expect(version, images[0]).not.toBeNull();
    const [major, minor] = [Number(version![1]), Number(version![2])];
    expect(major === 22 ? minor >= 13 : major > 22).toBe(true);
  });

  it('builds the Site_Assets, SpecHunter and the Demo_Shop, then runs the Hosted_Launcher', () => {
    const runs = codeLines(dockerfile).filter((l) => l.startsWith('RUN '));
    expect(runs).toContain('RUN npm ci');
    expect(runs).toContain('RUN npm run build:site');
    expect(runs).toContain('RUN npm run build -w demo/shop');
    expect(codeLines(dockerfile)).toContain('ENTRYPOINT ["/bin/sh", "/app/deploy/entrypoint.sh"]');
    expect(codeLines(entrypoint).at(-1)).toMatch(/^exec .* demo\/shop\/dist\/scripts\/hosted\.js$/);
  });
});

describe('hosted hunt server and shop (26.4, 26.5)', () => {
  const internalPort = onlyTable('http_service').values.internal_port;

  it('starts the hunt server on 0.0.0.0 at fly.toml internal_port with the Site, Public_Demo and proxy trust on', () => {
    expect(child('hunt').env).toMatchObject({
      SPECHUNTER_HOST: '0.0.0.0',
      SPECHUNTER_PORT: String(internalPort),
      SPECHUNTER_SITE: '1',
      SPECHUNTER_PUBLIC_DEMO: '1',
      SPECHUNTER_TRUST_PROXY: '1',
    });
    expect(codeLines(dockerfile)).toContain(`EXPOSE ${internalPort}`);
  });

  it('keeps the shop on loopback and exposes only the hunt server port', () => {
    expect(child('shop').env.SHOP_HOST).toBe('127.0.0.1');
    expect(child('traffic').env.SHOP_URL).toMatch(/^http:\/\/127\.0\.0\.1:/);
    expect(tablesNamed('http_service')).toHaveLength(1);
    expect(toml.filter((t) => t.name === 'services' || t.name.startsWith('services.'))).toEqual([]);
    expect(toml.flatMap((t) => Object.keys(t.values)).filter((k) => /port/i.test(k))).toEqual(['internal_port']);
    expect(codeLines(flyToml).join('\n')).not.toMatch(/\b3000\b/);
    expect(codeLines(dockerfile).filter((l) => l.startsWith('EXPOSE'))).toEqual([`EXPOSE ${internalPort}`]);
  });
});

describe('fly.toml machine and volume (26.9)', () => {
  it('describes one always-on machine', () => {
    expect(onlyTable('http_service').values).toMatchObject({
      auto_stop_machines: 'off',
      auto_start_machines: true,
      min_machines_running: 1,
      force_https: true,
    });
    expect(tablesNamed('vm')).toHaveLength(1);
  });

  it('mounts the 1 GB Data_Volume at /data', () => {
    expect(onlyTable('mounts').values).toEqual({ source: 'spechunter_data', destination: '/data', initial_size: '1gb' });
    for (const spec of ['hunt', 'shop'] as const) {
      const db = child(spec).env[spec === 'hunt' ? 'SPECHUNTER_DB_PATH' : 'SHOP_DB_PATH'];
      expect(db).toMatch(/^\/data\/[a-z]+\.db$/);
    }
  });

  it('stops with SIGTERM and leaves time for the three children', () => {
    expect(toml[0]!.values).toMatchObject({ kill_signal: 'SIGTERM', kill_timeout: 25 });
  });
});

describe('health check (26.10)', () => {
  it('checks the Health_Route on the internal_port', () => {
    expect(onlyTable('http_service.checks').values).toMatchObject({ method: 'GET', path: HEALTH_ROUTE });
  });

  it('is answered 200 by the Site_Views router with no token and without touching the store', () => {
    const untouchable = new Proxy({}, {
      get: () => {
        throw new Error('the health route must not read the store');
      },
    });
    const response = handleSiteRequest(
      { method: 'GET', url: HEALTH_ROUTE },
      {
        reader: untouchable as HuntReader,
        store: untouchable as never,
        heldChecks: () => [],
        load: { compiled: { checks: [], unobservable: [], unbound: [], errors: [] }, counts: { checks: 0, unobservable: 0, unbound: 0, parseErrors: 0, compileErrors: 0 }, files: [] },
        cwd: '/app',
        publicDemo: true,
        settleMs: 0,
        lab: () => {
          throw new Error('the health route must not build the Lab snapshot');
        },
        links: {},
        renderLimiter: createRenderLimiter(),
        log: { info: () => {}, error: () => {} },
      },
    );
    expect(response.status).toBe(200);
  });
});

describe('Fly_Secrets (26.11)', () => {
  const files = { Dockerfile: dockerfile, 'deploy/entrypoint.sh': entrypoint, '.dockerignore': dockerignore, 'fly.toml': flyToml };

  it('no Deploy_Config file assigns a Fly_Secret or declares it as ENV or ARG', () => {
    for (const [file, text] of Object.entries(files)) {
      for (const name of FLY_SECRETS) {
        expect(text, `${file} assigns ${name}`).not.toMatch(new RegExp(`\\b${name}\\s*[=:]`));
        expect(text, `${file} declares ${name}`).not.toMatch(new RegExp(`^\\s*(ENV|ARG)\\b.*\\b${name}\\b`, 'im'));
      }
    }
  });

  it('no Deploy_Config file holds a token-like value', () => {
    for (const [file, text] of Object.entries(files)) {
      expect(text, file).not.toMatch(/[A-Za-z0-9+_-]{32,}/);
    }
  });

  it('the Dockerfile has no ENV or ARG at all, and fly.toml [env] holds only Site links', () => {
    expect(codeLines(dockerfile).filter((l) => /^(ENV|ARG)\s/i.test(l))).toEqual([]);
    for (const key of Object.keys(onlyTable('env').values)) {
      expect(['SPECHUNTER_SITE_GITHUB_URL', 'SPECHUNTER_SITE_VIDEO_URL']).toContain(key);
    }
  });
});

describe('non-root (26.12)', () => {
  it('the entrypoint drops to the node user before starting the launcher', () => {
    const lines = codeLines(entrypoint);
    expect(lines.at(-1)).toMatch(/^exec setpriv --reuid=node --regid=node --init-groups node demo\/shop\/dist\/scripts\/hosted\.js$/);
    // Before the drop the entrypoint only prepares the volume.
    expect(lines.slice(0, -1).filter((l) => /\bnode\b/.test(l) && !/^chown node:node \/data$/.test(l))).toEqual([]);
    expect(codeLines(dockerfile).filter((l) => /^USER\s/i.test(l))).toEqual([]);
  });

  it('the launcher refuses to run as root', () => {
    expect(refusal(hostedEnv, 0)).toMatch(/root/);
    expect(refusal(hostedEnv, 1000)).toBeUndefined();
  });
});

describe('.dockerignore (26.13)', () => {
  // The image has no .git, so the Suspected Area search walks /app rather than asking git; these rules are what keep
  // private files out of that walk.
  const required = ['.git', '**/node_modules', '**/dist', 'var', 'demo/shop/var', '**/*.db', '**/*.db-wal', '**/*.db-shm', '**/.env', '**/.env.*', '.claude', 'CLAUDE.md', 'docs/PROGRESS.md', '**/*.md'];

  it('holds each required pattern', () => {
    for (const pattern of required) expect(ignoreRules, pattern).toContain(pattern);
  });

  it('mirrors each .gitignore exception', () => {
    const exceptions = codeLines(gitignore).filter((l) => l.startsWith('!'));
    expect(exceptions.length).toBeGreaterThan(0);
    for (const exception of exceptions) {
      const pattern = exception.slice(1);
      const mirrored = pattern.includes('/') ? exception : `!**/${pattern}`;
      expect(ignoreRules, exception).toContain(mirrored);
    }
  });

  it('keeps Private_Files, var, node_modules, dist, .git and databases out of the context', () => {
    const outside = [
      'docs/PROGRESS.md',
      'CLAUDE.md',
      '.claude/notes.md',
      '.claude/settings.json',
      '.env',
      '.env.local',
      'demo/shop/.env',
      '.kiro/specs/x/.env.local',
      'notes/plan.md',
      'docs/plan.md',
      'var/hunt.db',
      'var/bugfix-specs/.kiro/specs/x/bugfix.md',
      'demo/shop/var/shop.db',
      'node_modules/vite/README.md',
      'demo/shop/node_modules/x/index.js',
      'dist/hunt-server.js',
      'demo/shop/dist/scripts/hosted.js',
      '.git/HEAD',
      'spechunter.db',
      'spechunter.db-wal',
    ];
    for (const path of outside) expect(dockerKeeps(compiledRules, path), path).toBe(false);
    for (const path of git(['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory']) ?? []) {
      expect(dockerKeeps(compiledRules, path), path).toBe(false);
    }
  });

  it('keeps every tracked file the build reads, such as .kiro, the tests, the guide, proto and the fixtures', () => {
    const tracked = git(['ls-files', '-z', '--cached']);
    const expected = tracked ?? ['.kiro/steering/tech.md', 'docs/guide/manifest.json', 'proto/README.md', 'README.md'];
    expect(expected.length).toBeGreaterThan(0);
    for (const path of expected) expect(dockerKeeps(compiledRules, path), path).toBe(true);
    for (const path of ['.kiro/specs/interface/requirements.md', 'test/fixtures/bugfix-golden/error-rate/bugfix.md', 'docs/guide/index.md', 'demo/shop/README.md']) {
      expect(dockerKeeps(compiledRules, path), path).toBe(true);
    }
  });
});
