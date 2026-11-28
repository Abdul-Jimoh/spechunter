import { randomInt } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { Env } from '../config.js';
import { consoleLogger, type Logger } from '../logger.js';
import { DECLINING_TEST_CARDS } from '../payment.js';
import { buyerIntervalMs, createRng, slotStarts, splitBuyerStreams, type Rng } from './schedule.js';
import {
  DEFAULT_TRAFFIC_CONFIG,
  planSession,
  type ProductRef,
  type SessionKind,
  type Step,
  type TrafficConfig,
} from './session.js';

export const REQUEST_TIMEOUT_MS = 10_000;
export const PRODUCT_RETRY_MS = 2_000;
export const STOP_GRACE_MS = 5_000;
// One request per millisecond is far beyond what the demo needs and keeps the slot timers meaningful.
const MAX_PER_MINUTE = 60_000;

function readNumber(env: Env, name: string, fallback: number, valid: (n: number) => boolean, rule: string): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = /^\d+(\.\d+)?$/.test(raw.trim()) ? Number(raw) : NaN;
  if (!valid(value)) throw new Error(`${name} must be ${rule}, got ${JSON.stringify(raw)}`);
  return value;
}

function readShopUrl(env: Env): string {
  const raw = env.SHOP_URL;
  if (raw === undefined || raw === '') return DEFAULT_TRAFFIC_CONFIG.shopUrl;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`SHOP_URL must be an http or https URL, got ${JSON.stringify(raw)}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`SHOP_URL must be an http or https URL, got ${JSON.stringify(raw)}`);
  }
  return raw.replace(/\/+$/, '');
}

/** Reads the Traffic_Generator's settings; an invalid value is an error naming its variable. */
export function readTrafficConfig(env: Env): TrafficConfig {
  const d = DEFAULT_TRAFFIC_CONFIG;
  return {
    ...d,
    shopUrl: readShopUrl(env),
    checkoutsPerMinute: readNumber(
      env, 'TRAFFIC_CHECKOUTS_PER_MINUTE', d.checkoutsPerMinute,
      (n) => n > 0 && n <= MAX_PER_MINUTE, `a number above 0 and at most ${MAX_PER_MINUTE}`,
    ),
    browsersPerMinute: readNumber(
      env, 'TRAFFIC_BROWSERS_PER_MINUTE', d.browsersPerMinute,
      (n) => n >= 0 && n <= MAX_PER_MINUTE, `a number from 0 to ${MAX_PER_MINUTE}`,
    ),
    declineShare: readNumber(
      env, 'TRAFFIC_DECLINE_SHARE', d.declineShare, (n) => n > 0 && n < 1, 'a number between 0 and 1, exclusive',
    ),
    maxInFlight: readNumber(
      env, 'TRAFFIC_MAX_IN_FLIGHT', d.maxInFlight, (n) => Number.isInteger(n) && n >= 1, 'a positive integer',
    ),
  };
}

const HTML_UNESCAPES: Readonly<Record<string, string>> = {
  '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'",
};

function unescapeHtml(value: string): string {
  return value.replace(/&(amp|lt|gt|quot|#39);/g, (entity) => HTML_UNESCAPES[entity] ?? entity);
}

/** The products linked from the shop's home page, as `renderHomePage` writes them. */
export function parseHomePage(html: string): ProductRef[] {
  const products: ProductRef[] = [];
  const seen = new Set<string>();
  for (const m of html.matchAll(/<a href="\/products\/([^"]*)">([^<]*)<\/a>/g)) {
    let id: string;
    try {
      id = decodeURIComponent(unescapeHtml(m[1] as string));
    } catch {
      continue;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    products.push({ id, name: unescapeHtml(m[2] as string) });
  }
  return products;
}

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface TrafficDeps {
  fetch?: typeof fetch;
  logger?: Logger;
  now?: () => number;
  timers?: Timers;
  /** Seeds every random choice, so a run can be replayed; random when omitted. */
  seed?: number;
  requestTimeoutMs?: number;
  productRetryMs?: number;
  stopGraceMs?: number;
}

export interface TrafficHandle {
  /** Resolves once products are read and the slots are scheduled, or once stop() wins the race. */
  readonly started: Promise<void>;
  /** Stops new slots, then waits for running requests to finish, at most the stop grace, then aborts them. */
  stop(): Promise<void>;
}

const realTimers: Timers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

function describeError(err: unknown): string {
  if (err instanceof Error) {
    const cause = err.cause instanceof Error ? `: ${err.cause.message}` : '';
    return `${err.message}${cause}`;
  }
  return String(err);
}

export function startTraffic(config: TrafficConfig, deps: TrafficDeps = {}): TrafficHandle {
  const doFetch = deps.fetch ?? globalThis.fetch;
  const logger = deps.logger ?? consoleLogger;
  const now = deps.now ?? Date.now;
  const timers = deps.timers ?? realTimers;
  const seed = deps.seed ?? randomInt(0, 2 ** 32);
  const requestTimeoutMs = deps.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  const productRetryMs = deps.productRetryMs ?? PRODUCT_RETRY_MS;
  const stopGraceMs = deps.stopGraceMs ?? STOP_GRACE_MS;

  let stopping = false;
  const slotTimers = new Set<unknown>();
  const wakers = new Set<() => void>();
  const requests = new Set<AbortController>();
  const sessions = new Set<Promise<void>>();

  /** Waits ms, or less when stop() is called; resolves to false when woken by stop. */
  const pause = (ms: number): Promise<boolean> =>
    new Promise((resolve) => {
      if (stopping) return resolve(false);
      const wake = () => {
        timers.clearTimeout(handle);
        wakers.delete(wake);
        resolve(false);
      };
      const handle = timers.setTimeout(() => {
        wakers.delete(wake);
        resolve(true);
      }, ms);
      wakers.add(wake);
    });

  /** One request with the timeout; the body is read in full, which also releases the connection for reuse. */
  async function send(method: 'GET' | 'POST', path: string, init: RequestInit = {}): Promise<{ status: number; text: string }> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = timers.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, requestTimeoutMs);
    requests.add(controller);
    try {
      const res = await doFetch(`${config.shopUrl}${path}`, { ...init, method, signal: controller.signal });
      return { status: res.status, text: await res.text() };
    } catch (err) {
      if (timedOut) throw new Error(`timed out after ${requestTimeoutMs} ms`);
      throw err;
    } finally {
      timers.clearTimeout(timer);
      requests.delete(controller);
    }
  }

  async function runStep(step: Step, declined: boolean): Promise<void> {
    const { request } = step;
    const label = `${request.method} ${request.path}`;
    try {
      let res: { status: number };
      if (request.kind === 'checkout') {
        const cardNumber = declined ? DECLINING_TEST_CARDS[0] : request.cardNumber;
        res = await send(request.method, request.path, {
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ productId: request.productId, cardNumber }).toString(),
        });
        if (declined && res.status === 402) return;
      } else {
        res = await send(request.method, request.path);
      }
      if (res.status >= 400) logger.error(`request failed: ${label}: status ${res.status}`);
    } catch (err) {
      logger.error(`request failed: ${label}: ${describeError(err)}`);
    }
  }

  async function runSession(steps: readonly Step[], declined: boolean): Promise<void> {
    for (const step of steps) {
      if (step.pauseMs > 0 && !(await pause(step.pauseMs))) return;
      if (stopping) return;
      await runStep(step, declined);
    }
  }

  function launch(kind: SessionKind, slot: number, steps: readonly Step[], declined: boolean): void {
    if (sessions.size >= config.maxInFlight) {
      logger.info(`${kind} slot ${slot} skipped: ${sessions.size} sessions in flight (TRAFFIC_MAX_IN_FLIGHT)`);
      return;
    }
    const session: Promise<void> = runSession(steps, declined).finally(() => sessions.delete(session));
    sessions.add(session);
  }

  /** Slot k fires at start + k × interval + its jitter; each fire schedules the next, so slots never queue up. */
  function cadence(intervalMs: number, jitter: Rng, startMs: number, onSlot: (slot: number) => void): void {
    let k = 0;
    const scheduleNext = () => {
      if (stopping) return;
      // A one-slot range centred on k × interval, so float rounding cannot move slot k out of it.
      const [offset] = slotStarts(jitter, intervalMs, (k - 0.5) * intervalMs, (k + 0.5) * intervalMs);
      const slot = k++;
      const handle = timers.setTimeout(() => {
        slotTimers.delete(handle);
        if (stopping) return;
        onSlot(slot);
        scheduleNext();
      }, Math.max(0, startMs + (offset as number) - now()));
      slotTimers.add(handle);
    };
    scheduleNext();
  }

  async function loadProducts(): Promise<ProductRef[] | undefined> {
    while (!stopping) {
      try {
        const res = await send('GET', '/');
        if (res.status === 200) {
          const products = parseHomePage(res.text);
          if (products.length > 0) return products;
          logger.error(`no products on ${config.shopUrl}/ yet, retrying in ${productRetryMs} ms`);
        } else {
          logger.error(`shop answered GET / with status ${res.status}, retrying in ${productRetryMs} ms`);
        }
      } catch (err) {
        logger.error(`shop not reachable at ${config.shopUrl}: ${describeError(err)}, retrying in ${productRetryMs} ms`);
      }
      await pause(productRetryMs);
    }
    return undefined;
  }

  const started = (async () => {
    const products = await loadProducts();
    if (products === undefined || stopping) return;
    const startMs = now();
    // The buyer streams come first from the seed, exactly as chargeTimes splits them, so its planned charge times
    // describe this run. Plans are drawn for skipped and declined slots too, so later plans stay aligned.
    const root = createRng(seed);
    const buyers = splitBuyerStreams(root, config.declineShare);
    const browserJitter = createRng(root.int(0, 0xffffffff));
    const browserPlans = createRng(root.int(0, 0xffffffff));
    logger.info(
      `traffic generator: ${products.length} products at ${config.shopUrl}, ${config.checkoutsPerMinute} buyers ` +
        `and ${config.browsersPerMinute} browsers per minute, seed ${seed}`,
    );
    cadence(buyerIntervalMs(config), buyers.jitter, startMs, (slot) => {
      const steps = planSession(buyers.plans, 'buyer', products, config);
      launch('buyer', slot, steps, buyers.isDeclined(slot));
    });
    if (config.browsersPerMinute > 0) {
      cadence(60_000 / config.browsersPerMinute, browserJitter, startMs, (slot) => {
        launch('browser', slot, planSession(browserPlans, 'browser', products, config), false);
      });
    }
  })();

  let stopped: Promise<void> | undefined;
  return {
    started,
    stop() {
      stopped ??= (async () => {
        stopping = true;
        for (const handle of slotTimers) timers.clearTimeout(handle);
        slotTimers.clear();
        for (const wake of [...wakers]) wake();
        let graceTimer: unknown;
        const grace = new Promise<void>((resolve) => {
          graceTimer = timers.setTimeout(resolve, stopGraceMs);
        });
        await Promise.race([Promise.allSettled([...sessions, started]), grace]);
        timers.clearTimeout(graceTimer);
        for (const controller of requests) controller.abort();
        await Promise.allSettled([...sessions, started]);
      })();
      return stopped;
    },
  };
}

function main(): void {
  let config: TrafficConfig;
  try {
    config = readTrafficConfig(process.env);
  } catch (err) {
    consoleLogger.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
    return;
  }
  const traffic = startTraffic(config);
  const onSignal = (signal: NodeJS.Signals) => {
    consoleLogger.info(`${signal} received, stopping traffic`);
    traffic.stop().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.once('SIGTERM', onSignal);
  process.once('SIGINT', onSignal);
}

function isEntryPoint(): boolean {
  const script = process.argv[1];
  if (script === undefined) return false;
  try {
    return pathToFileURL(realpathSync(script)).href === import.meta.url;
  } catch {
    return false;
  }
}

if (isEntryPoint()) main();
