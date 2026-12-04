import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ApiDeps } from './api/handler.js';
import { createApiListener, createHuntListener } from './api/http.js';
import { viewReportSource } from './api/report-source.js';
import { heldIndex } from './api/views.js';
import { generateBugfixSpec, type ReportSource } from './bugfix/generate.js';
import { DEFAULT_BUGFIX_DIR, findSpechunterRoot } from './bugfix/write-files.js';
import { loadBindings } from './checks/bindings.js';
import { compileRequirements } from './checks/compiler.js';
import type { BindingError, CompileResult, CompiledCheck } from './checks/types.js';
import { parseRequirements } from './ears/parser.js';
import type { Requirement } from './ears/types.js';
import {
  createRunner,
  DEFAULT_LOOKBACK_MS,
  DEFAULT_PRUNE_INTERVAL_MS,
  DEFAULT_RETENTION_MS,
  DEFAULT_SETTLE_MS,
  type HuntRunner,
} from './evaluator/runner.js';
import type { Logger } from './logger.js';
import { createReceiver } from './otlp/receiver.js';
import { readSiteConfig, siteConfigLine, type SiteConfig } from './site/config.js';
import { createFaultProxy, FAULT_MAP_FILE, loadFaultMap, type FaultProxy } from './site/faults.js';
import { cachedLabSnapshot, type FaultMap } from './site/lab.js';
import { createSiteListener } from './site/listener.js';
import { defaultAssetsDir } from './site/static.js';
import { createRenderLimiter, createSiteViewsListener, type SiteViewsDeps } from './site/views.js';
import { specNameOf } from './spec-name.js';
import { defaultDbPath, openHuntStore, type HuntStore } from './store/store.js';

export interface HuntServerConfig {
  specsDir: string;
  bindingsFile?: string;
  port: number;
  host: string;
  dbPath: string;
  ingestToken?: string;
  /** Unset when `SPECHUNTER_API_TOKEN` is unset or empty. */
  apiToken?: string;
  lookbackMs: number;
  settleMs: number;
  /** Retention_Period, from `SPECHUNTER_RETENTION_MS`; unset means the runner's default. */
  retentionMs?: number;
  /** Prune_Interval, from `SPECHUNTER_PRUNE_INTERVAL_MS`; unset means the runner's default. */
  pruneIntervalMs?: number;
  /** True only when `SPECHUNTER_BUGFIX_ON_OPEN` is exactly `1`. */
  bugfixOnOpen: boolean;
  bugfixDir: string;
  /** Unset when `SPECHUNTER_REPO_DIR` is unset or empty. */
  repoDir?: string;
  /** From `readSiteConfig`; unset means the Site and Public_Demo are both off. */
  site?: SiteConfig;
}

export interface ConfigError {
  type: 'config';
  message: string;
}

export const DEFAULT_SPECS_DIR = '.kiro/specs';
export const DEFAULT_PORT = 4318;
export const DEFAULT_HOST = '127.0.0.1';
// Defined beside the writer so the Bugfix_CLI and the MCP_Server can use it without loading the store.
export { DEFAULT_BUGFIX_DIR };

const DIGITS = /^\d+$/;
// setInterval treats a longer delay as 1 ms.
const MAX_TIMER_MS = 2_147_483_647;

function configError(message: string): ConfigError {
  return { type: 'config', message };
}

export function readConfig(env: NodeJS.ProcessEnv): HuntServerConfig | ConfigError {
  const bindingsFile = env.SPECHUNTER_BINDINGS_FILE;
  if (bindingsFile === undefined || bindingsFile === '') {
    return configError('binding file not set: SPECHUNTER_BINDINGS_FILE');
  }

  let port = DEFAULT_PORT;
  if (env.SPECHUNTER_PORT !== undefined) {
    const raw = env.SPECHUNTER_PORT;
    if (!DIGITS.test(raw) || Number(raw) > 65535) {
      return configError(`SPECHUNTER_PORT must be a port number from 0 to 65535, got "${raw}"`);
    }
    port = Number(raw);
  }

  let lookbackMs = DEFAULT_LOOKBACK_MS;
  if (env.SPECHUNTER_LOOKBACK_MS !== undefined) {
    const raw = env.SPECHUNTER_LOOKBACK_MS;
    if (!DIGITS.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) <= 0) {
      return configError(`SPECHUNTER_LOOKBACK_MS must be a positive integer of milliseconds, got "${raw}"`);
    }
    lookbackMs = Number(raw);
  }

  let settleMs = DEFAULT_SETTLE_MS;
  if (env.SPECHUNTER_SETTLE_MS !== undefined) {
    const raw = env.SPECHUNTER_SETTLE_MS;
    if (!DIGITS.test(raw) || !Number.isSafeInteger(Number(raw))) {
      return configError(`SPECHUNTER_SETTLE_MS must be a non-negative integer of milliseconds, got "${raw}"`);
    }
    settleMs = Number(raw);
  }

  let retentionMs = DEFAULT_RETENTION_MS;
  if (env.SPECHUNTER_RETENTION_MS !== undefined) {
    const raw = env.SPECHUNTER_RETENTION_MS;
    if (!DIGITS.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) <= 0) {
      return configError(`SPECHUNTER_RETENTION_MS must be a positive integer of milliseconds, got "${raw}"`);
    }
    retentionMs = Number(raw);
  }

  let pruneIntervalMs = DEFAULT_PRUNE_INTERVAL_MS;
  if (env.SPECHUNTER_PRUNE_INTERVAL_MS !== undefined) {
    const raw = env.SPECHUNTER_PRUNE_INTERVAL_MS;
    if (!DIGITS.test(raw) || Number(raw) <= 0 || Number(raw) > MAX_TIMER_MS) {
      return configError(
        `SPECHUNTER_PRUNE_INTERVAL_MS must be an integer of milliseconds from 1 to ${MAX_TIMER_MS}, got "${raw}"`,
      );
    }
    pruneIntervalMs = Number(raw);
  }

  const config: HuntServerConfig = {
    specsDir: env.SPECHUNTER_SPECS_DIR || DEFAULT_SPECS_DIR,
    bindingsFile,
    port,
    host: env.SPECHUNTER_HOST || DEFAULT_HOST,
    dbPath: defaultDbPath(env),
    lookbackMs,
    settleMs,
    retentionMs,
    pruneIntervalMs,
    bugfixOnOpen: env.SPECHUNTER_BUGFIX_ON_OPEN === '1',
    bugfixDir: env.SPECHUNTER_BUGFIX_DIR || DEFAULT_BUGFIX_DIR,
  };
  // An empty token would make "Bearer " the password, so treat it as unset.
  if (env.SPECHUNTER_INGEST_TOKEN) config.ingestToken = env.SPECHUNTER_INGEST_TOKEN;
  if (env.SPECHUNTER_API_TOKEN) config.apiToken = env.SPECHUNTER_API_TOKEN;
  if (env.SPECHUNTER_REPO_DIR) config.repoDir = env.SPECHUNTER_REPO_DIR;
  return config;
}

export { viewReportSource };

export interface AutoBugfixOptions {
  source: ReportSource;
  bugfixDir: string;
  repoDir?: string;
  log: Logger;
  /** Starts the next job; default `setImmediate`. */
  schedule?: (fn: () => void) => void;
  /** Default: SpecHunter's own root, found from this module. */
  spechunterRoot?: () => string;
}

export interface AutoBugfix {
  violationOpened(violationId: number): void;
  /** Resolves once every queued job has finished. */
  idle(): Promise<void>;
}

/** Writes the Bugfix_Spec of each opened Violation, one job at a time, logging every outcome and failure. */
export function createAutoBugfix(options: AutoBugfixOptions): AutoBugfix {
  const schedule = options.schedule ?? ((fn: () => void) => void setImmediate(fn));
  const rootOf = options.spechunterRoot ?? (() => findSpechunterRoot());
  const { log } = options;
  const queue: number[] = [];
  let running = false;
  let waiters: (() => void)[] = [];

  async function runJob(id: number): Promise<void> {
    const prefix = `auto bugfix for violation ${id}`;
    try {
      const generateOptions: Parameters<typeof generateBugfixSpec>[2] = {
        bugfixDir: options.bugfixDir,
        overwrite: false,
        spechunterRoot: rootOf(),
      };
      if (options.repoDir !== undefined) generateOptions.repoDir = options.repoDir;
      const outcome = await generateBugfixSpec(id, options.source, generateOptions);
      switch (outcome.status) {
        case 'refused':
          log.error(`${prefix}: ${outcome.message}`);
          break;
        case 'exists':
          log.info(`${prefix}: ${outcome.folderPath} already exists, left unchanged`);
          break;
        default:
          log.info(`${prefix}: wrote ${outcome.paths.join(', ')}`);
      }
    } catch (error) {
      log.error(`${prefix}: ${messageOf(error)}`);
    }
  }

  // Jobs run one after another so a burst of openings never starts parallel repository walks.
  function next(): void {
    const id = queue.shift();
    if (id === undefined) {
      running = false;
      const done = waiters;
      waiters = [];
      for (const resolve of done) resolve();
      return;
    }
    void runJob(id).then(() => schedule(next));
  }

  return {
    violationOpened(violationId) {
      queue.push(violationId);
      if (running) return;
      running = true;
      schedule(next);
    },
    idle() {
      if (!running) return Promise.resolve();
      return new Promise((resolve) => waiters.push(resolve));
    },
  };
}

export interface LoadCounts {
  checks: number;
  unobservable: number;
  unbound: number;
  parseErrors: number;
  compileErrors: number;
}

export interface LoadSummary {
  checks: CompiledCheck[];
  compiled: CompileResult;
  files: string[];
  counts: LoadCounts;
  /** `compiled N checks; U unobservable, B unbound, P parse errors, C compile errors` */
  summary: string;
  /** One line per parse or compile error, naming the file and line. */
  errorLines: string[];
}

const REQUIREMENTS_FILE = /(^|[\\/])requirements\.md$/;

/** Pure given `readFile` and `listFiles`; `listFiles` returns paths relative to `dir`. */
export function loadChecks(
  specsDir: string,
  bindingsJson: string,
  readFile: (path: string) => string,
  listFiles: (dir: string) => string[],
): LoadSummary | BindingError {
  const bindings = loadBindings(bindingsJson);
  if ('type' in bindings) return bindings;

  const files = listFiles(specsDir)
    .filter((rel) => REQUIREMENTS_FILE.test(rel))
    .map((rel) => join(specsDir, rel))
    .sort();

  const requirements: Requirement[] = [];
  const errorLines: string[] = [];
  let parseErrors = 0;
  for (const file of files) {
    const parsed = parseRequirements({ markdown: readFile(file), filePath: file });
    requirements.push(...parsed.requirements);
    for (const error of parsed.errors) {
      parseErrors += 1;
      errorLines.push(`parse error in ${file}:${error.lineNumber ?? '?'}: ${error.message}`);
    }
  }

  const compiled = compileRequirements({ requirements, bindings });
  for (const error of compiled.errors) {
    // Requirement ids are line-based and repeat across files, so match the text as well.
    const req =
      requirements.find((r) => r.id === error.requirementId && r.metadata.sourceText === error.requirementText) ??
      requirements.find((r) => r.id === error.requirementId);
    const where = req ? `${req.metadata.filePath ?? '?'}:${req.metadata.lineNumber}` : error.requirementId;
    errorLines.push(`compile error in ${where}: ${error.message}`);
  }

  const counts: LoadCounts = {
    checks: compiled.checks.length,
    unobservable: compiled.unobservable.length,
    unbound: compiled.unbound.length,
    parseErrors,
    compileErrors: compiled.errors.length,
  };
  const summary =
    `compiled ${counts.checks} checks; ${counts.unobservable} unobservable, ${counts.unbound} unbound, ` +
    `${counts.parseErrors} parse errors, ${counts.compileErrors} compile errors`;
  return { checks: compiled.checks, compiled, files, counts, summary, errorLines };
}

export interface StartOptions {
  /** Clock for the runner, the Site_Events and the Site; tests fix it. */
  now?: () => number;
  /** Default `dist/site-assets/`. */
  assetsDir?: string;
  /** Default `demo/shop/fault-map.json` under SpecHunter's root. */
  faultMapFile?: string;
}

export interface RunningHunt {
  server: Server;
  runner: HuntRunner;
  store: HuntStore;
  /** The bound port, useful when the config asked for port 0. */
  port: number;
  checks: CompiledCheck[];
  /** Resolves once queued Auto_Bugfix jobs have finished; at once when Auto_Bugfix is off. */
  bugfixIdle(): Promise<void>;
  /** Stops listening, stops the runner and closes the store. */
  close(): Promise<void>;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function listRecursive(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' });
}

function huntedSpecNames(files: readonly string[]): string[] {
  return [...new Set(files.map(specNameOf).filter((n): n is string => n !== undefined))].sort();
}

/** The Fault_Map is required under Public_Demo; otherwise a missing one only leaves out the Time_To_Open figures. */
function readFaultMap(file: string, required: boolean, log: Logger): FaultMap | undefined {
  try {
    return loadFaultMap(file);
  } catch (error) {
    if (required) throw new Error(`cannot load fault map ${file}: ${messageOf(error)}`);
    log.error(`cannot load fault map ${file}: ${messageOf(error)}; the Lab shows no time-to-open figures`);
    return undefined;
  }
}

/** Rejects with a readable message on start-up errors; never exits the process. */
export async function startHuntServer(
  config: HuntServerConfig,
  log: Logger = console,
  options: StartOptions = {},
): Promise<RunningHunt> {
  log.info(
    `hunt config: specs ${config.specsDir}, bindings ${config.bindingsFile ?? '(not set)'}, db ${config.dbPath}, ` +
      `listen ${config.host}:${config.port}, lookback ${config.lookbackMs} ms, settle ${config.settleMs} ms, ` +
      `retention ${config.retentionMs ?? DEFAULT_RETENTION_MS} ms, ` +
      `prune every ${config.pruneIntervalMs ?? DEFAULT_PRUNE_INTERVAL_MS} ms, ` +
      `ingest token: ${config.ingestToken === undefined ? 'not set' : 'set'}, ` +
      `api token: ${config.apiToken === undefined ? 'not set' : 'set'}, ` +
      `bugfix on open: ${config.bugfixOnOpen ? `on, dir ${config.bugfixDir}, repo ${config.repoDir ?? '(not set)'}` : 'off'}`,
  );

  const bindingsFile = config.bindingsFile;
  if (bindingsFile === undefined) throw new Error('binding file not set: SPECHUNTER_BINDINGS_FILE');
  let bindingsJson: string;
  try {
    bindingsJson = readFileSync(bindingsFile, 'utf8');
  } catch (error) {
    throw new Error(`cannot load binding file ${bindingsFile}: ${messageOf(error)}`);
  }

  let loaded: LoadSummary | BindingError;
  try {
    loaded = loadChecks(config.specsDir, bindingsJson, (path) => readFileSync(path, 'utf8'), listRecursive);
  } catch (error) {
    throw new Error(`cannot read specs directory ${config.specsDir}: ${messageOf(error)}`);
  }
  if ('type' in loaded) throw new Error(`cannot load binding file ${bindingsFile}: ${loaded.message}`);

  log.info(loaded.summary);
  for (const line of loaded.errorLines) log.error(line);

  const site = config.site;
  if (site !== undefined) log.info(siteConfigLine(site));
  const siteOn = site?.site === true;
  const publicDemo = site?.publicDemo === true;
  if (publicDemo && site?.shopAdminToken === undefined) {
    throw new Error('SPECHUNTER_PUBLIC_DEMO is 1 but SPECHUNTER_SHOP_ADMIN_TOKEN is not set');
  }
  const faultMap =
    siteOn || publicDemo
      ? readFaultMap(options.faultMapFile ?? join(findSpechunterRoot(), FAULT_MAP_FILE), publicDemo, log)
      : undefined;

  const now = options.now ?? Date.now;
  const huntStartMs = now();
  const store = openHuntStore(config.dbPath);
  try {
    store.recordSiteEvent('hunt-started', huntStartMs, {
      checkCount: loaded.checks.length,
      specNames: huntedSpecNames(loaded.files),
    });
  } catch (error) {
    store.close();
    throw new Error(`cannot record the hunt-started event in ${config.dbPath}: ${messageOf(error)}`);
  }
  const runnerOptions: Parameters<typeof createRunner>[0] = {
    store,
    settleMs: config.settleMs,
    lookbackMs: config.lookbackMs,
    ...(config.retentionMs !== undefined && { retentionMs: config.retentionMs }),
    ...(config.pruneIntervalMs !== undefined && { pruneIntervalMs: config.pruneIntervalMs }),
    log,
    huntStartMs,
  };
  if (options.now !== undefined) runnerOptions.now = options.now;
  let closing = false;
  // The Hunt_API, the Site_Views and Auto_Bugfix all read through these.
  const shared = { reader: store.reader, heldChecks: () => loaded.checks, cwd: process.cwd() };
  let autoBugfix: AutoBugfix | undefined;
  if (config.bugfixOnOpen) {
    const autoOptions: AutoBugfixOptions = {
      source: viewReportSource(() => ({
        reader: shared.reader,
        held: heldIndex(shared.heldChecks()),
        cwd: shared.cwd,
        checks: shared.heldChecks(),
      })),
      bugfixDir: config.bugfixDir,
      log,
    };
    if (config.repoDir !== undefined) autoOptions.repoDir = config.repoDir;
    const auto = createAutoBugfix(autoOptions);
    autoBugfix = auto;
    runnerOptions.onViolationOpened = (id) => {
      if (!closing) auto.violationOpened(id);
    };
  }
  const runner = createRunner(runnerOptions);
  // The Span_Indicator's memo: when the receiver last stored a span (interface 4.9).
  let lastStoredAt: number | undefined;
  const receiverOptions: Parameters<typeof createReceiver>[0] = {
    store,
    // A request finishing during shutdown must not queue work against a closed store.
    onStored: (names) => {
      lastStoredAt = now();
      if (!closing) runner.spansStored(names);
    },
    log,
  };
  if (config.ingestToken !== undefined) receiverOptions.ingestToken = config.ingestToken;
  const apiDeps: ApiDeps = { ...shared, log };
  if (config.apiToken !== undefined) apiDeps.apiToken = config.apiToken;

  let faultProxy: FaultProxy | undefined;
  if (publicDemo && site?.shopAdminToken !== undefined && faultMap !== undefined) {
    faultProxy = createFaultProxy(
      { shopUrl: site.shopUrl, shopAdminToken: site.shopAdminToken, faultMap },
      { store, log, now },
    );
  }

  let siteListener: ReturnType<typeof createSiteListener> | undefined;
  if (site !== undefined && siteOn) {
    const labDeps = {
      ...shared,
      store,
      load: loaded,
      publicDemo,
      lastSpanTime: () => lastStoredAt,
      huntStartMs,
      settleMs: config.settleMs,
      ...(faultMap !== undefined && { faultMap }),
    };
    const viewsDeps: SiteViewsDeps = {
      ...labDeps,
      lab: cachedLabSnapshot(labDeps, now),
      links: {
        ...(site.githubUrl !== undefined && { githubUrl: site.githubUrl }),
        ...(site.videoUrl !== undefined && { videoUrl: site.videoUrl }),
      },
      renderLimiter: createRenderLimiter(now),
      trustProxy: site.trustProxy,
      log,
      ...(config.repoDir !== undefined && { repoDir: config.repoDir }),
      ...(faultProxy !== undefined && { faults: faultProxy }),
    };
    siteListener = createSiteListener({
      assetsDir: options.assetsDir ?? defaultAssetsDir(),
      log,
      views: createSiteViewsListener(viewsDeps),
    });
  }

  const server = createServer(
    createHuntListener({
      receiver: createReceiver(receiverOptions),
      api: createApiListener(apiDeps),
      ...(siteListener !== undefined && { site: siteListener }),
    }),
  );

  try {
    runner.setChecks(loaded.checks);
    runner.start();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(config.port, config.host, () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (error) {
    runner.stop();
    store.close();
    throw new Error(`cannot listen on ${config.host}:${config.port}: ${messageOf(error)}`);
  }

  const port = (server.address() as AddressInfo).port;
  log.info(`hunt listening on ${config.host}:${port}`);
  if (siteOn) log.info(`site at http://${config.host}:${port}/`);

  // A fault left on by a stopped process must not stay on (interface 12.4). The shop may start after the hunt
  // server, so this retries in the background until the shop answers or the server closes; start-up does not wait.
  if (faultProxy !== undefined) void faultProxy.resetAll();

  let closed: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closed ??= new Promise<void>((resolve) => {
      closing = true;
      // Turns off what the proxy turned on (interface 12.6) while the server drains.
      const faultsOff = faultProxy?.shutdown() ?? Promise.resolve();
      // Waiting for in-flight requests keeps insertSpans from hitting a closed store.
      server.close(() => {
        runner.stop();
        // Queued jobs read the store, so it stays open until they finish.
        void Promise.all([autoBugfix?.idle(), faultsOff]).then(() => {
          store.close();
          resolve();
        });
      });
      server.closeIdleConnections();
    });
    return closed;
  };

  const bugfixIdle = (): Promise<void> => autoBugfix?.idle() ?? Promise.resolve();
  return { server, runner, store, port, checks: loaded.checks, bugfixIdle, close };
}

async function main(): Promise<void> {
  const config = readConfig(process.env);
  if ('type' in config) {
    console.error(config.message);
    process.exit(1);
  }
  const site = readSiteConfig(process.env);
  if ('type' in site) {
    console.error(site.message);
    process.exit(1);
  }

  let hunt: RunningHunt;
  try {
    hunt = await startHuntServer({ ...config, site });
  } catch (error) {
    console.error(messageOf(error));
    process.exit(1);
  }

  let signals = 0;
  const onSignal = (signal: NodeJS.Signals): void => {
    signals += 1;
    if (signals > 1) process.exit(1);
    console.info(`${signal} received, shutting down`);
    hunt.close().then(
      () => process.exit(0),
      (error: unknown) => {
        console.error(messageOf(error));
        process.exit(1);
      },
    );
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (isEntryPoint()) void main();
