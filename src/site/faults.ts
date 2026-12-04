import { readFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { splitUrl } from '../api/handler.js';
import { ParamError, parseQuery } from '../api/query.js';
import { evidenceJson, type EvidenceValue } from '../evidence/literal.js';
import type { Logger } from '../logger.js';
import type { FaultEventKind } from '../store/reader.js';
import type { HuntStore } from '../store/store.js';
import type { FaultMap, FaultMapEntry } from './lab.js';
import { SITE_API_PREFIX } from './listener.js';
import { clientAddress, createRateLimiter, type RateLimiter } from './ratelimit.js';

// The shop's FAULT_NAMES (demo/shop/src/faults.ts); src/ cannot import the shop, and a test keeps the two equal.
export const FAULT_NAMES = ['slow-db', 'payment-failure', 'skip-email'] as const;
export type FaultName = (typeof FAULT_NAMES)[number];
export type FaultState = Readonly<Record<FaultName, boolean>>;

export const FAULTS_PATH = `${SITE_API_PREFIX}/faults`;
/** The shop's admin paths; the proxy reaches no other (interface 11.10). */
export const SHOP_FAULTS_PATH = '/admin/faults';
/** The Fault_Map, relative to the repository root. */
export const FAULT_MAP_FILE = 'demo/shop/fault-map.json';
export const FAULT_HOLD_MS = 120_000;
export const AUTO_OFF_RETRY_MS = 10_000;
/** The start-up turn-off retries after this delay, doubling up to RESET_RETRY_MAX_MS. */
export const RESET_RETRY_FIRST_MS = 2_000;
export const RESET_RETRY_MAX_MS = 10_000;
export const SHOP_TIMEOUT_MS = 5_000;
/** How long one shop read of the fault state answers `GET /site-api/v1/faults` for every client. */
export const FAULT_STATE_CACHE_MS = 1_000;
export const TOGGLE_LIMIT = 6;
export const GLOBAL_TOGGLE_LIMIT = 60;
export const MAX_FAULT_BODY_BYTES = 1024;
export const SHOP_UNREACHABLE_MESSAGE = 'the shop could not be reached';
const LOGGED_PATH_LIMIT = 200;

export function isFaultName(value: unknown): value is FaultName {
  return typeof value === 'string' && (FAULT_NAMES as readonly string[]).includes(value);
}

export function isFaultsPath(path: string): boolean {
  return path === FAULTS_PATH || path.startsWith(`${FAULTS_PATH}/`);
}

/** Longest `title` or `switchLabel` a Fault_Map entry may hold. */
export const FAULT_LABEL_MAX_LENGTH = 60;

function isLabel(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && value.length <= FAULT_LABEL_MAX_LENGTH;
}

/**
 * Reads and checks the Fault_Map: exactly the Fault_Names, each with a Spec_Name, a Criterion_Number, a `title`
 * and a `switchLabel` (non-empty, at most FAULT_LABEL_MAX_LENGTH characters).
 */
export function parseFaultMap(text: string): FaultMap {
  const value: unknown = JSON.parse(text);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('fault map must be an object');
  const entries = Object.entries(value);
  const names = entries.map(([name]) => name).sort();
  if (names.join(',') !== [...FAULT_NAMES].sort().join(',')) {
    throw new Error(`fault map must name exactly ${FAULT_NAMES.join(', ')}`);
  }
  const map: Record<string, FaultMapEntry> = {};
  for (const [name, entry] of entries) {
    const { spec, criterion, title, switchLabel } = (entry ?? {}) as Record<string, unknown>;
    if (typeof spec !== 'string' || spec === '' || typeof criterion !== 'string' || criterion === '') {
      throw new Error(`fault map entry ${name} needs a spec and a criterion`);
    }
    if (!isLabel(title) || !isLabel(switchLabel)) {
      throw new Error(
        `fault map entry ${name} needs a title and a switchLabel of 1 to ${FAULT_LABEL_MAX_LENGTH} characters`,
      );
    }
    map[name] = { spec, criterion, title, switchLabel };
  }
  return map;
}

export function loadFaultMap(file: string): FaultMap {
  return parseFaultMap(readFileSync(file, 'utf8'));
}

/** The Toggle_Limit and Global_Toggle_Limit over any 60000 ms (interface 13.1, 13.2). */
export function createToggleLimiter(now?: () => number): RateLimiter {
  return createRateLimiter({
    perAddress: TOGGLE_LIMIT,
    global: GLOBAL_TOGGLE_LIMIT,
    ...(now !== undefined && { now }),
  });
}

export interface Scheduler {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const realScheduler: Scheduler = {
  setTimeout: (fn, ms) => {
    const handle = setTimeout(fn, ms);
    // A pending turn-off must not keep the process alive on its own; shutdown() turns the fault off instead.
    handle.unref();
    return handle;
  },
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface FaultProxyConfig {
  shopUrl: string;
  shopAdminToken: string;
  faultMap: FaultMap;
  /** Default FAULT_HOLD_MS. */
  holdMs?: number;
  /** Default AUTO_OFF_RETRY_MS. */
  retryMs?: number;
  /** Default SHOP_TIMEOUT_MS. */
  shopTimeoutMs?: number;
}

export interface FaultProxyDeps {
  store: Pick<HuntStore, 'recordSiteEvent'>;
  log: Logger;
  /** Default `createToggleLimiter(now)`. */
  limiter?: RateLimiter;
  /** Default `Date.now`. */
  now?: () => number;
  /** Default the global timers. */
  scheduler?: Scheduler;
  /** Default the global `fetch`. */
  fetch?: typeof fetch;
}

export type BodyResult = { ok: true; text: string } | { ok: false; reason: 'too-large' | 'not-utf8' };

/** The parts of a Fault_Proxy request it reads, so tests can drive it without a socket. */
export interface FaultRequest {
  method: string;
  url: string;
  clientAddress: string;
  host?: string;
  origin?: string;
  contentType?: string;
  /** Called only after the limits, the name and the origin pass. */
  readBody(maxBytes: number): Promise<BodyResult>;
}

export interface FaultResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface FaultProxy {
  answer(req: FaultRequest): Promise<FaultResponse>;
  /**
   * Turns every Fault_Name off on the shop, for start-up (interface 12.4), recording `fault-off` for each one the
   * shop reports off, so a `fault-on` left by a stopped run pairs with no later Violation (interface 6.3). The shop
   * may not be up yet, so it retries the faults not yet off in rounds, RESET_RETRY_FIRST_MS apart and doubling up
   * to RESET_RETRY_MAX_MS, with one log line per failed round. A fault switched from the Site meanwhile is left
   * alone. Resolves when every fault is off, or at `shutdown()` with the ones that were not.
   */
  resetAll(): Promise<{ failed: FaultName[] }>;
  /**
   * Cancels every pending turn-off and tries once to turn off each fault this proxy turned on (interface 12.6),
   * recording `fault-off` for each one the shop reports off (interface 6.3).
   */
  shutdown(): Promise<void>;
}

type Hold = { deadline: number; handle: unknown };

const JSON_HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } as const;

function json(status: number, value: EvidenceValue, extra: Record<string, string> = {}): FaultResponse {
  return { status, headers: { ...JSON_HEADERS, ...extra }, body: evidenceJson(value) };
}

const errorJson = (status: number, message: string, extra?: Record<string, string>): FaultResponse =>
  json(status, { error: { message } }, extra);

/** Accepts exactly `{"enabled": <boolean>}`, as the shop's admin endpoint does. */
function parseEnabled(body: string): boolean | undefined {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const keys = Object.keys(value);
  if (keys.length !== 1 || keys[0] !== 'enabled') return undefined;
  const enabled = (value as { enabled: unknown }).enabled;
  return typeof enabled === 'boolean' ? enabled : undefined;
}

function parseShopState(text: string): FaultState {
  const value = JSON.parse(text) as { faults?: Record<string, unknown> } | null;
  const faults = value?.faults;
  if (typeof faults !== 'object' || faults === null) throw new Error('shop answer has no faults object');
  const state = {} as Record<FaultName, boolean>;
  for (const name of FAULT_NAMES) {
    const enabled = faults[name];
    if (typeof enabled !== 'boolean') throw new Error(`shop answer has no state for ${name}`);
    state[name] = enabled;
  }
  return state;
}

function isJsonContentType(contentType: string | undefined): boolean {
  return contentType?.split(';', 1)[0]!.trim().toLowerCase() === 'application/json';
}

/** An absent Origin passes; a present one must have the request's own host (interface 11.8). */
function sameOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (origin === undefined) return true;
  if (host === undefined) return false;
  try {
    return new URL(origin).host === host.toLowerCase();
  } catch {
    return false;
  }
}

/**
 * The Fault_Proxy: reads and sets the shop's fault switches with the Shop_Admin_Token, which never leaves this
 * module except in the `Authorization` header of the shop request. Changes to one fault run one at a time, so the
 * turn-off timers follow the order the shop applied them in.
 */
export function createFaultProxy(config: FaultProxyConfig, deps: FaultProxyDeps): FaultProxy {
  const now = deps.now ?? Date.now;
  const scheduler = deps.scheduler ?? realScheduler;
  const fetchFn = deps.fetch ?? fetch;
  const limiter = deps.limiter ?? createToggleLimiter(now);
  const holdMs = config.holdMs ?? FAULT_HOLD_MS;
  const retryMs = config.retryMs ?? AUTO_OFF_RETRY_MS;
  const timeoutMs = config.shopTimeoutMs ?? SHOP_TIMEOUT_MS;
  const shopOrigin = new URL(config.shopUrl).origin;
  const token = config.shopAdminToken;
  const holds = new Map<FaultName, Hold>();
  const queues = new Map<FaultName, Promise<unknown>>();
  let closed = false;
  // One shop read serves every GET within FAULT_STATE_CACHE_MS, so polling clients cannot multiply shop traffic.
  // `generation` goes up on every PUT, so a read that started before a change is not kept after it.
  let cached: { state: FaultState; at: number } | undefined;
  let inFlight: { read: Promise<FaultState>; generation: number } | undefined;
  let generation = 0;
  // The start-up turn-off: faults still to turn off, its pending retry and the round in flight.
  let resetPending: Set<FaultName> | undefined;
  let resetWait: { handle: unknown; wake: () => void } | undefined;
  let resetRound: Promise<unknown> | undefined;

  // Defence in depth: no shop error text reaches a log line with the token in it (interface 2.5).
  const redact = (message: string): string => (token === '' ? message : message.split(token).join('[redacted]'));
  const errorText = (error: unknown): string => redact(error instanceof Error ? error.message : String(error));

  function serial<T>(name: FaultName, task: () => Promise<T>): Promise<T> {
    const next = (queues.get(name) ?? Promise.resolve()).then(task, task);
    queues.set(name, next.catch(() => undefined));
    return next;
  }

  async function shopRequest(path: string, body?: string): Promise<FaultState> {
    const response = await fetchFn(new URL(path, shopOrigin), {
      method: body === undefined ? 'GET' : 'PUT',
      headers: {
        authorization: `Bearer ${token}`,
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      ...(body !== undefined && { body }),
      // A redirect could lead off the Shop_URL (interface 11.10).
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`shop answered ${response.status}`);
    return parseShopState(text);
  }

  function readShop(): Promise<FaultState> {
    if (cached !== undefined && now() - cached.at < FAULT_STATE_CACHE_MS) return Promise.resolve(cached.state);
    if (inFlight !== undefined && inFlight.generation === generation) return inFlight.read;
    const started = generation;
    const read = shopRequest(SHOP_FAULTS_PATH);
    const entry = { read, generation: started };
    inFlight = entry;
    // A failed read is not cached; the next GET asks the shop again.
    read.then(
      (state) => {
        if (generation === started) cached = { state, at: now() };
      },
      () => undefined,
    ).finally(() => {
      if (inFlight === entry) inFlight = undefined;
    });
    return read;
  }
  async function putShop(name: FaultName, enabled: boolean): Promise<FaultState> {
    generation++;
    cached = undefined;
    try {
      return await shopRequest(`${SHOP_FAULTS_PATH}/${name}`, JSON.stringify({ enabled }));
    } finally {
      // The shop may have applied the change even when the answer was lost, so the cache stays empty after it too.
      generation++;
      cached = undefined;
    }
  }

  function record(kind: FaultEventKind, name: FaultName): void {
    try {
      deps.store.recordSiteEvent(kind, now(), { faultName: name });
    } catch (error) {
      deps.log.error(`fault proxy: ${kind} event for ${name} could not be recorded: ${errorText(error)}`);
    }
  }

  function schedule(name: FaultName, ms: number, deadline: number): void {
    const handle = scheduler.setTimeout(() => void autoOff(name), ms);
    holds.set(name, { deadline, handle });
  }

  function autoOff(name: FaultName): Promise<void> {
    return serial(name, async () => {
      const hold = holds.get(name);
      if (hold === undefined || closed) return;
      try {
        const state = await putShop(name, false);
        if (state[name]) throw new Error('shop still reports the fault on');
        holds.delete(name);
        record('fault-auto-off', name);
        deps.log.info(`fault proxy: ${name} turned off after the hold`);
      } catch (error) {
        deps.log.error(
          `fault proxy: automatic turn-off of ${name} failed: ${errorText(error)}; retrying in ${retryMs} ms`,
        );
        if (!closed && holds.get(name) === hold) schedule(name, retryMs, hold.deadline);
      }
    });
  }

  function setFault(name: FaultName, enabled: boolean): Promise<FaultState> {
    return serial(name, async () => {
      // A switch from the Site wins over a start-up turn-off still waiting to retry.
      resetPending?.delete(name);
      const state = await putShop(name, enabled);
      const hold = holds.get(name);
      if (enabled) {
        // Re-enabling keeps the existing turn-off time (interface 12.2).
        if (hold === undefined && state[name] && !closed) {
          schedule(name, holdMs, now() + holdMs);
          record('fault-on', name);
        }
      } else if (hold !== undefined) {
        scheduler.clearTimeout(hold.handle);
        holds.delete(name);
        record('fault-off', name);
      }
      return state;
    });
  }

  function faultsBody(state: FaultState): EvidenceValue {
    const at = now();
    return {
      faults: FAULT_NAMES.map((name) => {
        const hold = holds.get(name);
        const entry = config.faultMap[name];
        return {
          name,
          enabled: state[name],
          // Every hold's deadline is its fault-on time plus the Fault_Hold, and re-enabling keeps it, so the time
          // since the switch went on is read from the deadline; a turn-off still retrying past it keeps counting.
          ...(state[name] &&
            hold !== undefined && { autoOffInMs: Math.max(0, hold.deadline - at), onForMs: Math.max(0, at - (hold.deadline - holdMs)) }),
          ...(entry !== undefined && { spec: entry.spec, criterion: entry.criterion }),
        };
      }),
    };
  }

  function logAnswer(req: FaultRequest, path: string, response: FaultResponse, detail?: string): FaultResponse {
    if (response.status < 400) return response;
    const shown = path.length > LOGGED_PATH_LIMIT ? `${path.slice(0, LOGGED_PATH_LIMIT)}...` : path;
    const line = `fault proxy ${response.status} ${req.method.slice(0, 10)} ${shown}${detail === undefined ? '' : `: ${detail}`}`;
    if (response.status >= 500) deps.log.error(line);
    else deps.log.info(line);
    return response;
  }

  async function answer(req: FaultRequest): Promise<FaultResponse> {
    const { path, search } = splitUrl(req.url);
    const done = (response: FaultResponse, detail?: string): FaultResponse => logAnswer(req, path, response, detail);

    if (path === FAULTS_PATH) {
      if (req.method !== 'GET') return done(errorJson(405, 'only GET is allowed', { Allow: 'GET' }));
      const q = parseQuery(search, [] as const);
      if (q instanceof ParamError) return done(json(400, { error: { parameter: q.parameter, message: q.message } }));
      try {
        return json(200, faultsBody(await readShop()));
      } catch (error) {
        return done(errorJson(502, SHOP_UNREACHABLE_MESSAGE), errorText(error));
      }
    }

    const match = /^\/site-api\/v1\/faults\/([^/]*)$/.exec(path);
    if (match === null) return done(errorJson(404, 'no such Site view'));
    if (req.method !== 'POST') return done(errorJson(405, 'only POST is allowed', { Allow: 'POST' }));

    // Counted before anything else is checked, so malformed requests use up the limit too (interface 13.3).
    const decision = limiter.take(req.clientAddress);
    if (!decision.allowed) {
      return done(
        errorJson(429, 'too many fault switch requests; try again later', {
          'Retry-After': String(decision.retryAfterSeconds),
        }),
      );
    }
    const name = match[1]!;
    if (!isFaultName(name)) return done(errorJson(404, 'no such fault switch'));
    if (!sameOrigin(req.origin, req.host)) return done(errorJson(403, 'cross-origin request refused'));
    const q = parseQuery(search, [] as const);
    if (q instanceof ParamError) return done(json(400, { error: { parameter: q.parameter, message: q.message } }));
    if (!isJsonContentType(req.contentType)) return done(errorJson(400, 'content type must be application/json'));
    const body = await req.readBody(MAX_FAULT_BODY_BYTES);
    if (!body.ok) {
      return done(body.reason === 'too-large' ? errorJson(413, 'body too large') : errorJson(400, 'malformed body'));
    }
    const enabled = parseEnabled(body.text);
    if (enabled === undefined) return done(errorJson(400, 'body must be {"enabled": true} or {"enabled": false}'));

    try {
      return json(200, faultsBody(await setFault(name, enabled)));
    } catch (error) {
      return done(errorJson(502, SHOP_UNREACHABLE_MESSAGE), errorText(error));
    }
  }

  /** One attempt per pending fault; the faults the shop reports off leave `pending`. Returns the first failure. */
  async function resetOnce(pending: Set<FaultName>): Promise<{ turnedOff: number; why?: string }> {
    const names = [...pending];
    const results = await Promise.allSettled(
      names.map((name) => serial(name, async () => (pending.has(name) ? putShop(name, false) : undefined))),
    );
    let turnedOff = 0;
    let why: string | undefined;
    results.forEach((result, i) => {
      const name = names[i]!;
      if (!pending.has(name)) return;
      if (result.status === 'fulfilled' && result.value !== undefined && !result.value[name]) {
        pending.delete(name);
        record('fault-off', name);
        turnedOff++;
        return;
      }
      why ??= result.status === 'rejected' ? errorText(result.reason) : `the shop still reports ${name} on`;
    });
    return { turnedOff, ...(why !== undefined && { why }) };
  }

  async function resetAll(): Promise<{ failed: FaultName[] }> {
    const pending = new Set<FaultName>(FAULT_NAMES);
    resetPending = pending;
    let turnedOff = 0;
    let delay = RESET_RETRY_FIRST_MS;
    while (!closed) {
      const round = resetOnce(pending);
      resetRound = round;
      const outcome = await round;
      resetRound = undefined;
      turnedOff += outcome.turnedOff;
      if (pending.size === 0) {
        deps.log.info(`fault proxy: start-up turn-off done, ${turnedOff} ${turnedOff === 1 ? 'fault' : 'faults'} off`);
        break;
      }
      if (closed) break;
      const n = pending.size;
      deps.log.info(
        `fault proxy: shop not reachable yet (${outcome.why ?? 'no answer'}), retrying turn-off of ${n} ` +
          `${n === 1 ? 'fault' : 'faults'} in ${delay / 1000} s`,
      );
      await new Promise<void>((wake) => {
        resetWait = { handle: scheduler.setTimeout(wake, delay), wake };
      });
      resetWait = undefined;
      delay = Math.min(delay * 2, RESET_RETRY_MAX_MS);
    }
    resetPending = undefined;
    return { failed: [...pending] };
  }

  async function shutdown(): Promise<void> {
    closed = true;
    if (resetWait !== undefined) {
      scheduler.clearTimeout(resetWait.handle);
      resetWait.wake();
    }
    // A start-up round still in flight records its events before the store closes.
    await resetRound?.catch(() => undefined);
    const held = [...holds.entries()];
    for (const [, hold] of held) scheduler.clearTimeout(hold.handle);
    holds.clear();
    await Promise.allSettled(
      held.map(async ([name]) => {
        try {
          const state = await putShop(name, false);
          if (state[name]) throw new Error('shop still reports the fault on');
          record('fault-off', name);
        } catch (error) {
          deps.log.error(`fault proxy: shutdown turn-off of ${name} failed: ${errorText(error)}`);
        }
      }),
    );
  }

  return { answer, resetAll, shutdown };
}

/** Reads at most `maxBytes` of the body; past the limit it stops keeping chunks and reports `too-large`. */
export function readLimitedBody(req: IncomingMessage, maxBytes: number): Promise<BodyResult> {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) {
    req.resume();
    return Promise.resolve({ ok: false, reason: 'too-large' });
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk: Buffer) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return resolve({ ok: false, reason: 'too-large' });
      try {
        resolve({ ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)) });
      } catch {
        resolve({ ok: false, reason: 'not-utf8' });
      }
    });
    req.on('error', reject);
  });
}

const header = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value);

export function faultRequestFromHttp(req: IncomingMessage, trustProxy: boolean): FaultRequest {
  const host = header(req.headers.host);
  const origin = header(req.headers.origin);
  const contentType = header(req.headers['content-type']);
  return {
    method: req.method ?? '',
    url: req.url ?? '',
    clientAddress: clientAddress(req, trustProxy),
    ...(host !== undefined && { host }),
    ...(origin !== undefined && { origin }),
    ...(contentType !== undefined && { contentType }),
    readBody: (maxBytes) => readLimitedBody(req, maxBytes),
  };
}
