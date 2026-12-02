import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';

export type Env = Readonly<Record<string, string | undefined>>;
export type ChildName = 'hunt' | 'shop' | 'traffic';

export interface ChildSpec {
  name: ChildName;
  /** Script run with the current Node.js binary. */
  script: string;
  env: Record<string, string>;
}

export interface DemoPaths {
  repoDir: string;
  shopDir: string;
}

export const HUNT_PORT = 4318;
export const SHOP_PORT = 3000;
export const HOST = '127.0.0.1';
/** Longer than the shop's own 5-second span-flush bound, so a clean stop is never cut short. */
const STOP_GRACE_MS = 6000;
/** Traffic first so no new spans start, then the shop so its last spans reach a hunt server still listening. */
const STOP_ORDER: readonly ChildName[] = ['traffic', 'shop', 'hunt'];

/**
 * Parent variables every child gets, so Node.js and the OS behave normally. Everything else, SHOP_ADMIN_TOKEN and
 * SPECHUNTER_API_TOKEN in particular, is left out unless a child is given it explicitly.
 */
export const PASSED_THROUGH = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'TMP',
  'TEMP',
  'LANG',
  'LC_ALL',
  'TZ',
  'SystemRoot',
  'ComSpec',
] as const;

function baseEnv(parent: Env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of PASSED_THROUGH) {
    const value = parent[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

/** The admin token as the shop reads it: unset and empty both mean "no token". */
function adminToken(parent: Env): string | undefined {
  const token = parent.SHOP_ADMIN_TOKEN;
  return token === undefined || token === '' ? undefined : token;
}

/** The Hunt_API token as the hunt server reads it: unset and empty both mean "no token". */
function apiToken(parent: Env): string | undefined {
  const token = parent.SPECHUNTER_API_TOKEN;
  return token === undefined || token === '' ? undefined : token;
}

/** Public_Demo is the launcher's own `SPECHUNTER_PUBLIC_DEMO` set to exactly `1`. */
export function publicDemoOn(parent: Env): boolean {
  return parent.SPECHUNTER_PUBLIC_DEMO === '1';
}

/**
 * The three children with the Demo_Hunt_Config. Absolute paths, so nothing depends on the working directory. The
 * hunt server serves the Site; only under Public_Demo does it get the shop's admin token, for the Fault_Proxy.
 */
export function buildChildSpecs(parent: Env, paths: DemoPaths): ChildSpec[] {
  const base = baseEnv(parent);
  const token = adminToken(parent);
  const huntToken = apiToken(parent);
  const shopUrl = `http://${HOST}:${SHOP_PORT}`;
  const publicDemo: Record<string, string> = publicDemoOn(parent)
    ? {
        SPECHUNTER_PUBLIC_DEMO: '1',
        SPECHUNTER_SHOP_URL: shopUrl,
        ...(token === undefined ? {} : { SPECHUNTER_SHOP_ADMIN_TOKEN: token }),
      }
    : {};
  return [
    {
      name: 'hunt',
      script: join(paths.repoDir, 'dist', 'hunt-server.js'),
      env: {
        ...base,
        SPECHUNTER_SPECS_DIR: join(paths.repoDir, '.kiro', 'specs', 'demo-shop'),
        SPECHUNTER_BINDINGS_FILE: join(paths.shopDir, 'bindings.json'),
        SPECHUNTER_SETTLE_MS: '10000',
        SPECHUNTER_LOOKBACK_MS: '10000',
        SPECHUNTER_DB_PATH: join(paths.shopDir, 'var', 'hunt.db'),
        SPECHUNTER_HOST: HOST,
        SPECHUNTER_PORT: String(HUNT_PORT),
        SPECHUNTER_SITE: '1',
        // Searched for a bugfix spec's Suspected Area, so it can point into demo/shop/src.
        SPECHUNTER_REPO_DIR: paths.repoDir,
        ...(huntToken === undefined ? {} : { SPECHUNTER_API_TOKEN: huntToken }),
        ...publicDemo,
      },
    },
    {
      name: 'shop',
      script: join(paths.shopDir, 'dist', 'src', 'main.js'),
      env: {
        ...base,
        OTEL_EXPORTER_OTLP_ENDPOINT: `http://${HOST}:${HUNT_PORT}`,
        SHOP_HOST: HOST,
        SHOP_PORT: String(SHOP_PORT),
        ...(token === undefined ? {} : { SHOP_ADMIN_TOKEN: token }),
      },
    },
    {
      name: 'traffic',
      script: join(paths.shopDir, 'dist', 'src', 'traffic', 'main.js'),
      env: { ...base, SHOP_URL: shopUrl },
    },
  ];
}

/** What the launcher says before starting the children. Names the tokens, never their values. */
export function startupMessages(parent: Env): string[] {
  const lines = [
    `hunt server: http://${HOST}:${HUNT_PORT} (specs .kiro/specs/demo-shop, database demo/shop/var/hunt.db)`,
    `site: http://${HOST}:${HUNT_PORT}/`,
    `shop: http://${HOST}:${SHOP_PORT}`,
    'traffic generator: sending shopper sessions to the shop',
  ];
  if (!publicDemoOn(parent)) {
    lines.push('Public demo is off: the Site has no fault switches. Start with SPECHUNTER_PUBLIC_DEMO=1 to add them.');
  } else if (adminToken(parent) === undefined) {
    lines.push(
      'Public demo is on, but SHOP_ADMIN_TOKEN is not set, so the hunt server will refuse to start.',
      'Start the demo with SPECHUNTER_PUBLIC_DEMO=1 SHOP_ADMIN_TOKEN=<your secret> npm run demo',
    );
  } else {
    lines.push('Public demo is on: the Site serves the fault switches, which turn themselves off after 2 minutes.');
  }
  if (adminToken(parent) === undefined) {
    lines.push(
      'SHOP_ADMIN_TOKEN is not set, so the fault switches are disabled.',
      'To enable them, choose a secret and start the demo with SHOP_ADMIN_TOKEN=<your secret> npm run demo',
    );
  } else {
    lines.push(`SHOP_ADMIN_TOKEN is set; the fault switches are at http://${HOST}:${SHOP_PORT}/admin/faults`);
  }
  if (apiToken(parent) === undefined) {
    lines.push(
      'SPECHUNTER_API_TOKEN is not set, so the Hunt API is disabled and the MCP server and bugfix CLI cannot read it.',
      'To enable it, choose a secret and start the demo with SPECHUNTER_API_TOKEN=<your secret> npm run demo',
    );
  } else {
    lines.push(`SPECHUNTER_API_TOKEN is set; the Hunt API is enabled at http://${HOST}:${HUNT_PORT}/api/v1/`);
  }
  lines.push('Press Ctrl-C to stop all three.');
  return lines;
}

const PREFIX_WIDTH = Math.max(...(['hunt', 'shop', 'traffic'] as const).map((n) => n.length));

export function prefixLine(name: string, line: string): string {
  return `[${name.padEnd(PREFIX_WIDTH)}] ${line}`;
}

/** Walks up from `from` to the directory whose package.json has the given name. */
export function findPackageDirByName(name: string, from: string): string {
  let dir = from;
  for (;;) {
    const manifest = join(dir, 'package.json');
    if (existsSync(manifest)) {
      const parsed = JSON.parse(readFileSync(manifest, 'utf8')) as { name?: unknown };
      if (parsed.name === name) return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) throw new Error(`cannot find the ${name} package directory above ${from}`);
    dir = parent;
  }
}

function pipePrefixed(name: string, input: Readable | null, output: Writable): void {
  if (input === null) return;
  createInterface({ input, crlfDelay: Infinity }).on('line', (line) => output.write(`${prefixLine(name, line)}\n`));
}

function say(line: string): void {
  process.stdout.write(`${prefixLine('demo', line)}\n`);
}

/** The demo's and the hosted launcher's own paths, found from the directory of the running script. */
export function findDemoPaths(scriptUrl: string): DemoPaths {
  const shopDir = findPackageDirByName('spechunter-demo-shop', dirname(fileURLToPath(scriptUrl)));
  const repoDir = findPackageDirByName('spechunter', dirname(shopDir));
  return { repoDir, shopDir };
}

/** The first child script that is not built, if any. */
export function firstMissingScript(specs: readonly ChildSpec[]): string | undefined {
  return specs.find((spec) => !existsSync(spec.script))?.script;
}

function main(): void {
  const { repoDir, shopDir } = findDemoPaths(import.meta.url);
  const specs = buildChildSpecs(process.env, { repoDir, shopDir });

  const missing = firstMissingScript(specs);
  if (missing !== undefined) {
    say(`${missing} is missing; run npm run demo from the repository root so everything is built first`);
    process.exitCode = 1;
    return;
  }
  mkdirSync(join(shopDir, 'var'), { recursive: true });
  for (const line of startupMessages(process.env)) say(line);
  superviseChildren(specs, { repoDir, say });
}

export interface SuperviseOptions {
  /** Working directory of every child. */
  repoDir: string;
  /** Writes one line of the launcher's own output. */
  say: (line: string) => void;
}

/**
 * Starts the children with prefixed output and stops them in STOP_ORDER when one exits or the launcher gets SIGINT
 * or SIGTERM. Sets process.exitCode to 1 when a child stopped on its own.
 */
export function superviseChildren(specs: readonly ChildSpec[], { repoDir, say }: SuperviseOptions): void {
  const running = new Map<ChildName, ChildProcess>();
  const exited = new Map<ChildName, Promise<void>>();
  let stopping = false;
  let exitCode = 0;

  const stopChild = async (name: ChildName): Promise<void> => {
    const child = running.get(name);
    if (child === undefined) return;
    child.kill('SIGTERM');
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), STOP_GRACE_MS);
    });
    const gone = exited.get(name)!.then(() => false);
    if (await Promise.race([gone, timedOut])) {
      say(`${name} did not stop within ${STOP_GRACE_MS / 1000} s; killing it`);
      child.kill('SIGKILL');
      await gone;
    }
    clearTimeout(timer);
  };

  const stopAll = (reason: string): void => {
    if (stopping) return;
    stopping = true;
    say(`${reason}; stopping all processes`);
    void (async () => {
      for (const name of STOP_ORDER) await stopChild(name);
      process.exitCode = exitCode;
    })();
  };

  for (const spec of specs) {
    // Each child gets its own process group, so a terminal Ctrl-C reaches only the launcher, which then sends
    // exactly one SIGTERM to each child. The hunt server treats a second signal as "exit now".
    const child = spawn(process.execPath, [spec.script], {
      cwd: repoDir,
      env: spec.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    running.set(spec.name, child);
    exited.set(
      spec.name,
      new Promise<void>((resolve) => {
        child.once('exit', () => resolve());
        child.once('error', () => resolve());
      }),
    );
    pipePrefixed(spec.name, child.stdout, process.stdout);
    pipePrefixed(spec.name, child.stderr, process.stderr);
    child.on('error', (err) => {
      if (child.pid !== undefined) return;
      running.delete(spec.name);
      exitCode = 1;
      say(`${spec.name} failed to start: ${err.message}`);
      stopAll(`${spec.name} stopped`);
    });
    child.on('exit', (code, signal) => {
      running.delete(spec.name);
      const how = signal === null ? `code ${code}` : `signal ${signal}`;
      if (!stopping) {
        exitCode = 1;
        say(`${spec.name} exited unexpectedly with ${how}`);
        stopAll(`${spec.name} stopped`);
      } else {
        say(`${spec.name} stopped (${how})`);
      }
    });
  }

  const onSignal = (signal: NodeJS.Signals): void => stopAll(`${signal} received`);
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  process.on('exit', () => {
    for (const child of running.values()) child.kill('SIGKILL');
  });
}

/** Whether the module at `moduleUrl` is the script Node.js was started with. */
export function isEntryPoint(moduleUrl: string): boolean {
  const script = process.argv[1];
  if (script === undefined) return false;
  try {
    return pathToFileURL(realpathSync(script)).href === moduleUrl;
  } catch {
    return false;
  }
}

if (isEntryPoint(import.meta.url)) main();
