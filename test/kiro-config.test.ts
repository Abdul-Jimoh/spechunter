import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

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
