import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOL_SCHEMAS } from '../src/mcp/tools.js';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const hooksDir = join(repoRoot, '.kiro', 'hooks');
const hookFile = join(hooksDir, 'recompile-on-save.json');

interface HookFile {
  version: string;
  hooks: Array<{
    name: string;
    trigger: string;
    matcher?: string;
    action: { type: string; command?: string; prompt?: string };
    timeout?: number;
  }>;
}

function readHookFile(path: string): HookFile {
  return JSON.parse(readFileSync(path, 'utf8')) as HookFile;
}

const hook = readHookFile(hookFile);

// The fake npm writes each argument on its own line, then a separator, so the test can count arguments.
const FAKE_NPM = `#!/bin/sh
for arg in "$@"; do printf '%s\\n' "$arg" >> "$FAKE_NPM_LOG"; done
printf -- '---\\n' >> "$FAKE_NPM_LOG"
case "$*" in
  *" checks "*) exit "\${FAKE_CHECKS_EXIT:-0}" ;;
  *" test:spec"*) exit "\${FAKE_SPEC_EXIT:-0}" ;;
esac
exit 0
`;

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function runHook(filePath: string, exits: { checks?: number; spec?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'spechunter-hook-'));
  tempDirs.push(dir);
  const npm = join(dir, 'npm');
  writeFileSync(npm, FAKE_NPM);
  chmodSync(npm, 0o755);
  const log = join(dir, 'npm.log');
  const command = hook.hooks[0]!.action.command!.replaceAll('{{filePath}}', filePath);
  const result = spawnSync('sh', ['-c', command], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${dir}:${process.env['PATH'] ?? ''}`,
      FAKE_NPM_LOG: log,
      FAKE_CHECKS_EXIT: String(exits.checks ?? 0),
      FAKE_SPEC_EXIT: String(exits.spec ?? 0),
    },
  });
  const calls = existsSync(log)
    ? readFileSync(log, 'utf8')
        .split('---\n')
        .filter((call) => call.length > 0)
        .map((call) => call.replace(/\n$/, '').split('\n'))
    : [];
  return { status: result.status, calls, dir };
}

// **Validates: Requirements 2.1, 2.5, 2.6, 2.7**
describe('Recompile_Hook file', () => {
  it('is v1 JSON with one PostFileSave command hook, a timeout and no agent action', () => {
    expect(hook.version).toBe('v1');
    expect(hook.hooks).toHaveLength(1);
    const [only] = hook.hooks;
    expect(only!.trigger).toBe('PostFileSave');
    expect(only!.action.type).toBe('command');
    expect(only!.action.prompt).toBeUndefined();
    expect(only!.action.command).toBe(
      "npm run --silent checks -- '{{filePath}}' && npm run --silent test:spec",
    );
    expect(only!.timeout).toBe(120);
    expect(only!.matcher).toBe("^[^']*\\.kiro/specs/[^'/]+(/[^'/]+)*/requirements\\.md$");
  });
});

// **Validates: Requirements 2.2, 2.3, 2.4**
describe('Recompile_Hook command', () => {
  const awkwardPath = '/tmp/my repo $HOME $(touch pwned)/.kiro/specs/demo shop/requirements.md';

  it('passes a path with spaces and $ as one argument, then runs the spec tests', () => {
    expect(new RegExp(hook.hooks[0]!.matcher!).test(awkwardPath)).toBe(true);
    const { status, calls, dir } = runHook(awkwardPath);
    expect(status).toBe(0);
    expect(calls).toEqual([
      ['run', '--silent', 'checks', '--', awkwardPath],
      ['run', '--silent', 'test:spec'],
    ]);
    expect(existsSync(join(dir, 'pwned'))).toBe(false);
  });

  it('stops before the spec tests when the Checks_CLI fails', () => {
    const { status, calls } = runHook(awkwardPath, { checks: 1 });
    expect(status).toBe(1);
    expect(calls).toEqual([['run', '--silent', 'checks', '--', awkwardPath]]);
  });

  it('exits non-zero when the spec tests fail', () => {
    const { status, calls } = runHook(awkwardPath, { spec: 3 });
    expect(status).toBe(3);
    expect(calls).toHaveLength(2);
  });
});

const docsRefreshFile = join(repoRoot, '.kiro', 'steering', 'docs-refresh.md');
const docsRefresh = readFileSync(docsRefreshFile, 'utf8');

// Every token that reads as a path: it holds a slash or ends in a file extension.
function pathTokens(text: string): string[] {
  const tokens = text
    .split(/[\s`]+/)
    .map((token) => token.replace(/^['"(]+|['"),.:;]+$/g, ''))
    .filter((token) => token.includes('/') || /\.[a-z]+$/.test(token));
  return [...new Set(tokens)];
}

// **Validates: Requirements 3.1, 3.2, 3.3, 3.4**
describe('Docs_Refresh_Command', () => {
  it('has manual inclusion front matter', () => {
    expect(docsRefresh.startsWith('---\ninclusion: manual\n---\n')).toBe(true);
  });

  it('names the Public_Docs and the comparison topics', () => {
    for (const name of [
      '.kiro/steering/product.md',
      '.kiro/steering/tech.md',
      '.kiro/steering/structure.md',
      'README.md',
      'package.json',
      'process.env.X',
      'src/',
      'demo/shop/src/',
      'Status',
      'Commands',
      'Environment variable tables',
      'Layout',
      'Change only the files listed at the top',
      'list of each change made',
      'docs/guide/',
      'docs/guide/manifest.json',
    ]) {
      expect(docsRefresh, name).toContain(name);
    }
  });

  it('names no git-ignored path and no private file', () => {
    for (const name of ['CLAUDE.md', '.claude', 'docs/progress']) {
      expect(docsRefresh.toLowerCase()).not.toContain(name.toLowerCase());
    }
    // The Docs_Folder is the only docs/ path it may name (interface 18.8).
    const docsPaths = [...docsRefresh.matchAll(/docs\/[^\s`'"),]*/g)].map((match) => match[0]);
    for (const path of docsPaths) expect(path, path).toMatch(/^docs\/guide(\/|\/manifest\.json)?$/);
    const tokens = pathTokens(docsRefresh);
    expect(tokens).toContain('.kiro/steering/tech.md');
    const result = spawnSync('git', ['check-ignore', '--no-index', '--stdin'], {
      cwd: repoRoot,
      encoding: 'utf8',
      input: tokens.join('\n') + '\n',
    });
    // git check-ignore exits 1 when no path is ignored.
    expect(result.stdout).toBe('');
    expect(result.status).toBe(1);
  });

  it('catches an ignored path when one is named', () => {
    const result = spawnSync('git', ['check-ignore', '--no-index', '--stdin'], {
      cwd: repoRoot,
      encoding: 'utf8',
      input: pathTokens('see `notes.md` and demo/shop/var/hunt.db').join('\n') + '\n',
    });
    expect(result.stdout.trim().split('\n')).toEqual(['notes.md', 'demo/shop/var/hunt.db']);
  });
});

// **Validates: Requirements 3.5**
describe('Kiro hooks directory', () => {
  it('holds no hook with an agent action', () => {
    const files = readdirSync(hooksDir).filter((name) => name.endsWith('.json'));
    expect(files.length).toBeGreaterThan(0);
    for (const name of files) {
      for (const entry of readHookFile(join(hooksDir, name)).hooks) {
        expect(entry.action.type, `${name}: ${entry.name}`).not.toBe('agent');
      }
    }
  });
});

const mcpConfigText = readFileSync(join(repoRoot, '.kiro', 'settings', 'mcp.json'), 'utf8');

interface McpConfig {
  mcpServers: Record<
    string,
    { command: string; args: string[]; env: Record<string, string>; autoApprove: string[]; disabledTools?: string[] }
  >;
}

const mcpConfig = JSON.parse(mcpConfigText) as McpConfig;
const READ_TOOLS = ['list_checks', 'list_violations', 'get_violation', 'get_trace'];

// **Validates: Requirements 16.1, 16.2, 16.3**
describe('MCP_Config', () => {
  it('defines one spechunter server started with node on the built MCP_Server', () => {
    expect(Object.keys(mcpConfig.mcpServers)).toEqual(['spechunter']);
    const server = mcpConfig.mcpServers['spechunter']!;
    expect(server.command).toBe('node');
    expect(server.args).toEqual(['dist/mcp/main.js']);
  });

  it('passes the two secrets as ${...} references, the repo dir as ".", and holds no token value', () => {
    expect(mcpConfig.mcpServers['spechunter']!.env).toEqual({
      SPECHUNTER_URL: '${SPECHUNTER_URL}',
      SPECHUNTER_API_TOKEN: '${SPECHUNTER_API_TOKEN}',
      SPECHUNTER_REPO_DIR: '.',
    });
    // Every string in the file is a key, a fixed value or a ${...} reference; nothing else could be a secret.
    const strings = [...mcpConfigText.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((match) => match[1]);
    const allowed = new Set([
      'mcpServers',
      'spechunter',
      'command',
      'node',
      'args',
      'dist/mcp/main.js',
      'env',
      'SPECHUNTER_URL',
      'SPECHUNTER_API_TOKEN',
      '${SPECHUNTER_URL}',
      '${SPECHUNTER_API_TOKEN}',
      'SPECHUNTER_REPO_DIR',
      '.',
      'autoApprove',
      ...READ_TOOLS,
    ]);
    for (const value of strings) expect(allowed, value).toContain(value);
  });

  it('auto-approves only the read tools, leaving write_bugfix_spec to ask', () => {
    const { autoApprove } = mcpConfig.mcpServers['spechunter']!;
    expect(autoApprove).toEqual(READ_TOOLS);
    expect(autoApprove).not.toContain('write_bugfix_spec');
    expect(autoApprove).not.toContain('*');
  });

  it('names only tools the MCP_Server registers, and every registered tool but the writer', () => {
    const registered = Object.keys(TOOL_SCHEMAS);
    expect(registered.filter((name) => name !== 'write_bugfix_spec').sort()).toEqual([...READ_TOOLS].sort());
    expect(registered).toContain('write_bugfix_spec');
  });

  it('is not git-ignored', () => {
    const result = spawnSync('git', ['check-ignore', '--no-index', '-q', '.kiro/settings/mcp.json'], {
      cwd: repoRoot,
    });
    expect(result.status).toBe(1);
  });
});

// **Validates: Requirements 1.10**
describe('Bindings_Map', () => {
  it('maps demo-shop to demo/shop/bindings.json', () => {
    const map = JSON.parse(readFileSync(join(repoRoot, 'spec-bindings.json'), 'utf8')) as Record<string, string>;
    expect(map['demo-shop']).toBe('demo/shop/bindings.json');
  });
});

// **Validates: Requirements 13.10**
describe('.gitignore', () => {
  const lines = readFileSync(join(repoRoot, '.gitignore'), 'utf8').split('\n');

  it('ignores var/ and keeps the Kiro_Bugfix_Sample markdown', () => {
    expect(lines).toContain('var/');
    expect(lines).toContain('!test/fixtures/kiro-bugfix-sample/*.md');
  });

  it('ignores the default Bugfix_Dir and not the sample', () => {
    const result = spawnSync('git', ['check-ignore', '--no-index', '--stdin'], {
      cwd: repoRoot,
      encoding: 'utf8',
      input: 'var/bugfix-specs/x/bugfix.md\ntest/fixtures/kiro-bugfix-sample/bugfix.md\n',
    });
    expect(result.stdout).toBe('var/bugfix-specs/x/bugfix.md\n');
  });
});
