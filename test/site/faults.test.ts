import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AUTO_OFF_RETRY_MS,
  createFaultProxy,
  createToggleLimiter,
  FAULT_HOLD_MS,
  FAULT_LABEL_MAX_LENGTH,
  FAULT_NAMES,
  FAULT_STATE_CACHE_MS,
  GLOBAL_TOGGLE_LIMIT,
  parseFaultMap,
  SHOP_TIMEOUT_MS,
  TOGGLE_LIMIT,
  type FaultName,
  type FaultProxy,
  type FaultProxyConfig,
  type FaultRequest,
  type FaultResponse,
  type Scheduler,
} from '../../src/site/faults.js';
import type { FaultMap, SiteLoad } from '../../src/site/lab.js';
import { createRenderLimiter, createSiteViewsListener, type SiteViewsDeps } from '../../src/site/views.js';
import { openHuntStore, type HuntStore } from '../../src/store/store.js';

const TOKEN = 'shop-admin-token-7f3a9c';
const FAULT_MAP: FaultMap = {
  'slow-db': { spec: 'demo-shop', criterion: '6.1', title: 'Product page speed', switchLabel: 'Slow down the database' },
  'payment-failure': { spec: 'demo-shop', criterion: '6.2', title: 'Card payments', switchLabel: 'Make payments fail' },
  'skip-email': { spec: 'demo-shop', criterion: '6.3', title: 'Order confirmation email', switchLabel: 'Stop sending emails' },
};
const HOST = 'demo.example:4318';
const T0 = 1_700_000_000_000;

type ShopMode = 'ok' | 'error' | 'hang' | 'down';
type ShopCall = { method: string; path: string; authorization?: string; body: string };

/** A stand-in for the shop's admin endpoint that records every request it gets. */
class FakeShop {
  mode: ShopMode = 'ok';
  calls: ShopCall[] = [];
  state: Record<FaultName, boolean> = { 'slow-db': false, 'payment-failure': false, 'skip-email': false };
  private server: Server;
  private hung: Array<() => void> = [];

  constructor() {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        const path = req.url ?? '';
        this.calls.push({ method: req.method ?? '', path, body, ...(req.headers.authorization !== undefined && { authorization: req.headers.authorization }) });
        if (this.mode === 'down') {
          // As a shop that is not up yet: the connection ends with no answer, so fetch fails.
          req.socket.destroy();
          return;
        }
        if (this.mode === 'hang') {
          this.hung.push(() => res.destroy());
          return;
        }
        if (this.mode === 'error') {
          res.writeHead(500, { 'content-type': 'text/plain' });
          res.end(`internal error, token was ${TOKEN}\n`);
          return;
        }
        if (req.method === 'PUT') {
          const name = path.slice('/admin/faults/'.length) as FaultName;
          this.state[name] = (JSON.parse(body) as { enabled: boolean }).enabled;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ faults: this.state }));
      });
    });
  }

  async start(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    for (const release of this.hung) release();
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  puts(): ShopCall[] {
    return this.calls.filter((c) => c.method === 'PUT');
  }
}

/** A fake clock and timer queue: timers fire only when `advance` passes their time. */
class FakeClock implements Scheduler {
  t = T0;
  private timers: Array<{ at: number; fn: () => void; id: number }> = [];
  private nextId = 1;
  now = (): number => this.t;
  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.nextId++;
    this.timers.push({ at: this.t + ms, fn, id });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.timers = this.timers.filter((timer) => timer.id !== handle);
  }
  advance(ms: number): void {
    const until = this.t + ms;
    for (;;) {
      const due = this.timers.filter((timer) => timer.at <= until).sort((a, b) => a.at - b.at)[0];
      if (due === undefined) break;
      this.timers = this.timers.filter((timer) => timer !== due);
      this.t = due.at;
      due.fn();
    }
    this.t = until;
  }
  pending(): number {
    return this.timers.length;
  }
}

async function waitFor(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

let shop: FakeShop;
let shopUrl: string;
let clock: FakeClock;
let store: HuntStore;
let logs: string[];
let proxies: FaultProxy[];

beforeEach(async () => {
  shop = new FakeShop();
  shopUrl = await shop.start();
  clock = new FakeClock();
  store = openHuntStore(':memory:');
  logs = [];
  proxies = [];
});

afterEach(async () => {
  await shop.stop();
  store.close();
});

function proxy(over: Partial<FaultProxyConfig> = {}): FaultProxy {
  const created = createFaultProxy(
    { shopUrl, shopAdminToken: TOKEN, faultMap: FAULT_MAP, ...over },
    {
      store,
      log: { info: (m) => logs.push(m), error: (m) => logs.push(m) },
      now: clock.now,
      scheduler: clock,
      limiter: createToggleLimiter(clock.now),
    },
  );
  proxies.push(created);
  return created;
}

function post(name: string, body: string, over: Partial<FaultRequest> = {}): FaultRequest {
  return {
    method: 'POST',
    url: `/site-api/v1/faults/${name}`,
    clientAddress: '203.0.113.1',
    host: HOST,
    origin: `https://${HOST}`,
    contentType: 'application/json',
    readBody: async (max) =>
      Buffer.byteLength(body) > max ? { ok: false, reason: 'too-large' } : { ok: true, text: body },
    ...over,
  };
}

const ON = '{"enabled": true}';
const OFF = '{"enabled": false}';
const getFaults: FaultRequest = {
  method: 'GET',
  url: '/site-api/v1/faults',
  clientAddress: '203.0.113.1',
  readBody: async () => ({ ok: true, text: '' }),
};
const json = (r: FaultResponse): any => JSON.parse(r.body);
const events = () => store.reader.recentSiteEvents(50).map((e) => [e.kind, 'faultName' in e.data ? e.data.faultName : '']).reverse();

describe('Fault_Proxy constants', () => {
  it('uses the Fault_Hold, retry, timeout and limits of the requirements', () => {
    expect(FAULT_HOLD_MS).toBe(120_000);
    expect(AUTO_OFF_RETRY_MS).toBe(10_000);
    expect(SHOP_TIMEOUT_MS).toBe(5_000);
    expect(TOGGLE_LIMIT).toBe(6);
    expect(GLOBAL_TOGGLE_LIMIT).toBe(60);
  });
});

describe('parseFaultMap', () => {
  const text = (over: Record<string, unknown> = {}): string =>
    JSON.stringify({ ...FAULT_MAP, 'slow-db': { ...FAULT_MAP['slow-db'], ...over } });

  it('reads each entry with its spec, criterion, title and switch label', () => {
    expect(parseFaultMap(JSON.stringify(FAULT_MAP))).toEqual(FAULT_MAP);
  });

  it('refuses a missing, empty, blank or over-long title or switch label', () => {
    const tooLong = 'x'.repeat(FAULT_LABEL_MAX_LENGTH + 1);
    for (const bad of [undefined, '', '   ', 7, tooLong]) {
      expect(() => parseFaultMap(text({ title: bad }))).toThrow(/slow-db needs a title and a switchLabel/);
      expect(() => parseFaultMap(text({ switchLabel: bad }))).toThrow(/slow-db needs a title and a switchLabel/);
    }
    expect(parseFaultMap(text({ title: 'x'.repeat(FAULT_LABEL_MAX_LENGTH) }))['slow-db']!.title).toHaveLength(
      FAULT_LABEL_MAX_LENGTH,
    );
  });

  it('refuses a missing spec or criterion and a set of names other than the Fault_Names', () => {
    expect(() => parseFaultMap(text({ spec: '' }))).toThrow(/needs a spec and a criterion/);
    const { 'skip-email': _, ...two } = FAULT_MAP;
    expect(() => parseFaultMap(JSON.stringify(two))).toThrow(/must name exactly/);
  });
});

describe('GET and POST /site-api/v1/faults', () => {
  it('turns a fault on through PUT /admin/faults/<name> with the token and reports the new state', async () => {
    const p = proxy();
    const r = await p.answer(post('payment-failure', ON));
    expect(r.status).toBe(200);
    expect(r.headers['Cache-Control']).toBe('no-store');
    expect(shop.calls).toEqual([
      { method: 'PUT', path: '/admin/faults/payment-failure', authorization: `Bearer ${TOKEN}`, body: '{"enabled":true}' },
    ]);
    const pf = json(r).faults.find((f: any) => f.name === 'payment-failure');
    expect(pf).toEqual({ name: 'payment-failure', enabled: true, autoOffInMs: FAULT_HOLD_MS, onForMs: 0, spec: 'demo-shop', criterion: '6.2' });
    expect(r.body).not.toContain(TOKEN);
    expect(events()).toEqual([['fault-on', 'payment-failure']]);
  });

  it('lists each fault with its state, time left and Fault_Map entry from GET /admin/faults', async () => {
    const p = proxy();
    await p.answer(post('slow-db', ON));
    clock.advance(30_000);
    const r = await p.answer(getFaults);
    expect(r.status).toBe(200);
    expect(shop.calls.at(-1)).toMatchObject({ method: 'GET', path: '/admin/faults', authorization: `Bearer ${TOKEN}` });
    expect(json(r).faults).toEqual([
      { name: 'slow-db', enabled: true, autoOffInMs: 90_000, onForMs: 30_000, spec: 'demo-shop', criterion: '6.1' },
      { name: 'payment-failure', enabled: false, spec: 'demo-shop', criterion: '6.2' },
      { name: 'skip-email', enabled: false, spec: 'demo-shop', criterion: '6.3' },
    ]);
  });

  it('turning a fault off cancels its pending turn-off and records fault-off', async () => {
    const p = proxy();
    await p.answer(post('skip-email', ON));
    const r = await p.answer(post('skip-email', OFF));
    expect(r.status).toBe(200);
    expect(clock.pending()).toBe(0);
    clock.advance(FAULT_HOLD_MS * 2);
    expect(shop.puts()).toHaveLength(2);
    expect(events()).toEqual([
      ['fault-on', 'skip-email'],
      ['fault-off', 'skip-email'],
    ]);
  });
});

describe('Fault state cache', () => {
  const shopReads = (): number => shop.calls.filter((c) => c.method === 'GET').length;

  it('reads the shop at most once per FAULT_STATE_CACHE_MS for every client, concurrent ones included', async () => {
    expect(FAULT_STATE_CACHE_MS).toBe(1_000);
    const p = proxy();
    const first = await Promise.all([
      p.answer(getFaults),
      p.answer({ ...getFaults, clientAddress: '198.51.100.7' }),
      p.answer({ ...getFaults, clientAddress: '198.51.100.8' }),
    ]);
    expect(first.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(shopReads()).toBe(1);
    clock.advance(FAULT_STATE_CACHE_MS - 1);
    expect((await p.answer({ ...getFaults, clientAddress: '198.51.100.9' })).status).toBe(200);
    expect(shopReads()).toBe(1);
    clock.advance(1);
    shop.state['skip-email'] = true;
    const fresh = await p.answer(getFaults);
    expect(shopReads()).toBe(2);
    expect(json(fresh).faults.find((f: any) => f.name === 'skip-email').enabled).toBe(true);
  });

  it('does not cache a failed read', async () => {
    const p = proxy();
    shop.mode = 'error';
    expect((await p.answer(getFaults)).status).toBe(502);
    shop.mode = 'ok';
    expect((await p.answer(getFaults)).status).toBe(200);
    expect(shopReads()).toBe(2);
  });

  it('reads the shop again on the GET after a toggle, and keeps the time left counting down from the cache', async () => {
    const p = proxy();
    await p.answer(getFaults);
    expect((await p.answer(post('payment-failure', ON))).status).toBe(200);
    const after = await p.answer(getFaults);
    expect(shopReads()).toBe(2);
    expect(json(after).faults.find((f: any) => f.name === 'payment-failure')).toMatchObject({ enabled: true, autoOffInMs: FAULT_HOLD_MS });
    clock.advance(500);
    const cachedAnswer = await p.answer(getFaults);
    expect(shopReads()).toBe(2);
    expect(json(cachedAnswer).faults.find((f: any) => f.name === 'payment-failure').autoOffInMs).toBe(FAULT_HOLD_MS - 500);
  });
});

describe('Rejected requests send nothing to the shop', () => {
  it('answers 404 for a name that is not a Fault_Name', async () => {
    const p = proxy();
    for (const name of ['nope', 'slow-db%2F..', '..', 'SLOW-DB', '']) {
      expect((await p.answer(post(name, ON, { clientAddress: `198.51.100.${name.length}` }))).status).toBe(404);
    }
    expect((await p.answer({ ...getFaults, url: '/site-api/v1/faults/slow-db/x' })).status).toBe(404);
    expect(shop.calls).toEqual([]);
  });

  it('answers 403 for an Origin other than the Site own origin, and accepts a missing Origin', async () => {
    const p = proxy();
    for (const origin of ['https://evil.example', 'null', 'not a url', `https://${HOST}.evil.example`]) {
      const r = await p.answer(post('slow-db', ON, { origin, clientAddress: origin }));
      expect(r.status).toBe(403);
    }
    expect((await p.answer(post('slow-db', ON, { host: undefined, clientAddress: 'nohost' }))).status).toBe(403);
    expect(shop.calls).toEqual([]);
    const noOrigin = post('slow-db', ON, { clientAddress: 'plain' });
    delete noOrigin.origin;
    expect((await p.answer(noOrigin)).status).toBe(200);
  });

  it('answers 400 or 413 for any body other than exactly {"enabled": true|false} as application/json', async () => {
    const p = proxy();
    const cases: Array<[string, Partial<FaultRequest>, number]> = [
      [ON, { contentType: 'text/plain' }, 400],
      [ON, { contentType: undefined }, 400],
      ['{"enabled": "true"}', {}, 400],
      ['{"enabled": true, "x": 1}', {}, 400],
      ['[true]', {}, 400],
      ['{"enabled": tru', {}, 400],
      ['', {}, 400],
      [`{"enabled": true${' '.repeat(1100)}}`, {}, 413],
    ];
    for (const [i, [body, over, status]] of cases.entries()) {
      const r = await p.answer(post('slow-db', body, { clientAddress: `10.0.0.${i}`, ...over }));
      expect(r.status, body.slice(0, 30)).toBe(status);
    }
    const bad = await p.answer(post('slow-db', ON, { clientAddress: '10.0.1.1', readBody: async () => ({ ok: false, reason: 'not-utf8' }) }));
    expect(bad.status).toBe(400);
    expect(shop.calls).toEqual([]);
  });

  it('answers 405 for other methods', async () => {
    const p = proxy();
    expect((await p.answer({ ...getFaults, method: 'POST' })).status).toBe(405);
    expect((await p.answer(post('slow-db', ON, { method: 'PUT' }))).status).toBe(405);
    expect(shop.calls).toEqual([]);
  });
});

describe('Toggle limits', () => {
  it('gives 429 with Retry-After past the Toggle_Limit, counting malformed requests first', async () => {
    const p = proxy();
    for (let i = 0; i < TOGGLE_LIMIT; i++) {
      expect((await p.answer(post('slow-db', 'garbage'))).status).toBe(400);
    }
    const r = await p.answer(post('slow-db', ON));
    expect(r.status).toBe(429);
    expect(Number(r.headers['Retry-After'])).toBeGreaterThanOrEqual(1);
    expect(shop.calls).toEqual([]);
    clock.advance(60_000);
    expect((await p.answer(post('slow-db', ON))).status).toBe(200);
  });

  it('gives 429 with Retry-After past the Global_Toggle_Limit across addresses', async () => {
    const p = proxy();
    for (let i = 0; i < GLOBAL_TOGGLE_LIMIT; i++) {
      expect((await p.answer(post('not-a-fault', ON, { clientAddress: `192.0.2.${i}` }))).status).toBe(404);
    }
    const r = await p.answer(post('slow-db', ON, { clientAddress: '192.0.2.250' }));
    expect(r.status).toBe(429);
    expect(r.headers['Retry-After']).toBe('60');
    expect(shop.calls).toEqual([]);
  });
});

describe('Automatic turn-off', () => {
  it('turns the fault off after the Fault_Hold and records fault-auto-off', async () => {
    const p = proxy();
    await p.answer(post('payment-failure', ON));
    clock.advance(FAULT_HOLD_MS - 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(shop.puts()).toHaveLength(1);
    clock.advance(1);
    await waitFor(() => events().length === 2, 'fault-auto-off');
    expect(shop.puts().at(-1)).toMatchObject({ path: '/admin/faults/payment-failure', body: '{"enabled":false}' });
    expect(shop.state['payment-failure']).toBe(false);
    expect(events()).toEqual([
      ['fault-on', 'payment-failure'],
      ['fault-auto-off', 'payment-failure'],
    ]);
    expect(clock.pending()).toBe(0);
  });

  it('logs a failed turn-off with the Fault_Name and retries every 10000 ms until the shop reports it off', async () => {
    const p = proxy();
    await p.answer(post('slow-db', ON));
    shop.mode = 'error';
    clock.advance(FAULT_HOLD_MS);
    await waitFor(() => clock.pending() === 1 && shop.puts().length === 2, 'first failed turn-off');
    expect(logs.some((l) => l.includes('automatic turn-off of slow-db failed'))).toBe(true);
    clock.advance(AUTO_OFF_RETRY_MS);
    await waitFor(() => clock.pending() === 1 && shop.puts().length === 3, 'second failed turn-off');
    shop.mode = 'ok';
    clock.advance(AUTO_OFF_RETRY_MS - 1);
    expect(shop.puts()).toHaveLength(3);
    clock.advance(1);
    await waitFor(() => events().length === 2, 'fault-auto-off after retry');
    expect(shop.state['slow-db']).toBe(false);
    expect(events().at(-1)).toEqual(['fault-auto-off', 'slow-db']);
    expect(clock.pending()).toBe(0);
  });

  it('keeps the existing turn-off time when a fault that is on is turned on again', async () => {
    const p = proxy();
    await p.answer(post('skip-email', ON));
    clock.advance(60_000);
    const again = await p.answer(post('skip-email', ON));
    expect(json(again).faults.find((f: any) => f.name === 'skip-email')).toMatchObject({ autoOffInMs: 60_000, onForMs: 60_000 });
    clock.advance(60_000);
    await waitFor(() => events().length === 2, 'fault-auto-off');
    expect(events()).toEqual([
      ['fault-on', 'skip-email'],
      ['fault-auto-off', 'skip-email'],
    ]);
  });
});

describe('Start-up and shutdown', () => {
  it('resetAll turns every Fault_Name off on the shop', async () => {
    shop.state = { 'slow-db': true, 'payment-failure': true, 'skip-email': false };
    const result = await proxy().resetAll();
    expect(result).toEqual({ failed: [] });
    expect(shop.puts().map((c) => [c.path, c.body]).sort()).toEqual(
      FAULT_NAMES.map((n) => [`/admin/faults/${n}`, '{"enabled":false}']).sort(),
    );
    expect(Object.values(shop.state)).toEqual([false, false, false]);
    expect(events().map(([kind, name]) => `${kind} ${name}`).sort()).toEqual(FAULT_NAMES.map((n) => `fault-off ${n}`).sort());
  });

  it('resetAll retries while the shop is down, one log line per round with backoff, until the shop answers', async () => {
    shop.mode = 'down';
    shop.state = { 'slow-db': true, 'payment-failure': false, 'skip-email': true };
    const reset = proxy().resetAll();
    const retries = (): string[] => logs.filter((l) => l.includes('shop not reachable yet'));
    for (const [round, delay] of [2, 4, 8, 10, 10].entries()) {
      await waitFor(() => retries().length === round + 1, `retry log ${round + 1}`);
      expect(retries()[round]).toMatch(new RegExp(`retrying turn-off of 3 faults in ${delay} s$`));
      expect(shop.puts()).toHaveLength(3 * (round + 1));
      if (round < 4) clock.advance(delay * 1000);
    }
    expect(events()).toEqual([]);

    shop.mode = 'ok';
    clock.advance(10_000);
    expect(await reset).toEqual({ failed: [] });
    expect(retries()).toHaveLength(5);
    expect(logs.filter((l) => l.includes('start-up turn-off done'))).toEqual(['fault proxy: start-up turn-off done, 3 faults off']);
    expect(Object.values(shop.state)).toEqual([false, false, false]);
    expect(events().map(([kind, name]) => `${kind} ${name}`).sort()).toEqual(FAULT_NAMES.map((n) => `fault-off ${n}`).sort());
    expect(clock.pending()).toBe(0);
  });

  it('resetAll stops retrying at shutdown and leaves a fault switched from the Site alone', async () => {
    shop.mode = 'down';
    const p = proxy();
    const reset = p.resetAll();
    await waitFor(() => logs.some((l) => l.includes('shop not reachable yet')), 'first retry log');
    shop.mode = 'ok';
    expect((await p.answer(post('slow-db', ON))).status).toBe(200);
    clock.advance(2_000);
    await waitFor(() => logs.some((l) => l.includes('start-up turn-off done')), 'turn-off done');
    expect(shop.state['slow-db']).toBe(true);
    expect(await reset).toEqual({ failed: [] });

    shop.mode = 'down';
    const second = proxy();
    const stopped = second.resetAll();
    await waitFor(() => logs.filter((l) => l.includes('shop not reachable yet')).length === 2, 'second proxy retry log');
    await second.shutdown();
    expect((await stopped).failed.sort()).toEqual([...FAULT_NAMES].sort());
  });

  it('shutdown turns off once each fault it turned on that is still on, and cancels the timers', async () => {
    const p = proxy();
    await p.answer(post('slow-db', ON));
    await p.answer(post('payment-failure', ON));
    await p.answer(post('payment-failure', OFF));
    shop.state['skip-email'] = true;
    const before = shop.puts().length;
    await p.shutdown();
    expect(shop.puts().slice(before).map((c) => [c.path, c.body])).toEqual([['/admin/faults/slow-db', '{"enabled":false}']]);
    expect(clock.pending()).toBe(0);
    expect(events()).toEqual([
      ['fault-on', 'slow-db'],
      ['fault-on', 'payment-failure'],
      ['fault-off', 'payment-failure'],
      ['fault-off', 'slow-db'],
    ]);
  });
  it('shutdown records no fault-off for a fault the shop did not turn off', async () => {
    const p = proxy();
    await p.answer(post('slow-db', ON));
    shop.mode = 'error';
    await p.shutdown();
    expect(events()).toEqual([['fault-on', 'slow-db']]);
    expect(logs.some((l) => l.includes('shutdown turn-off of slow-db failed'))).toBe(true);
  });
});

describe('Shop failures', () => {
  it('answers 502 without the token when the shop does not answer within the timeout', async () => {
    shop.mode = 'hang';
    const p = proxy({ shopTimeoutMs: 100 });
    const r = await p.answer(post('slow-db', ON));
    expect(r.status).toBe(502);
    expect(json(r)).toEqual({ error: { message: 'the shop could not be reached' } });
    expect(r.body).not.toContain(TOKEN);
    expect((await p.answer(getFaults)).status).toBe(502);
    expect(events()).toEqual([]);
  });

  it('answers 502 when the shop answers with an error status', async () => {
    shop.mode = 'error';
    const r = await proxy().answer(post('slow-db', ON));
    expect(r.status).toBe(502);
    expect(r.body).not.toContain(TOKEN);
  });

  it('never writes the token or an Authorization header to the log', async () => {
    const p = proxy({ shopTimeoutMs: 100 });
    await p.answer(post('slow-db', ON));
    shop.mode = 'error';
    await p.answer(post('payment-failure', ON));
    await p.answer(getFaults);
    clock.advance(FAULT_HOLD_MS);
    await waitFor(() => logs.some((l) => l.includes('automatic turn-off')), 'failed auto-off log');
    shop.mode = 'hang';
    await p.answer(post('skip-email', ON));
    const reset = p.resetAll();
    await waitFor(() => logs.some((l) => l.includes('shop not reachable yet')), 'start-up retry log');
    await p.shutdown();
    await reset;
    expect(logs.length).toBeGreaterThan(3);
    for (const line of logs) {
      expect(line).not.toContain(TOKEN);
      expect(line.toLowerCase()).not.toContain('bearer');
      expect(line.toLowerCase()).not.toContain('authorization');
    }
  });
});

describe('Mounting in the Site_Views', () => {
  const load: SiteLoad = {
    compiled: { checks: [], unobservable: [], unbound: [], errors: [] },
    counts: { checks: 0, unobservable: 0, unbound: 0, parseErrors: 0, compileErrors: 0 },
    files: [],
  };
  let server: Server | undefined;

  afterEach(async () => {
    if (server !== undefined) await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
  });

  async function listen(publicDemo: boolean): Promise<number> {
    const deps: SiteViewsDeps = {
      reader: store.reader,
      store,
      heldChecks: () => [],
      load,
      cwd: '/repo',
      publicDemo,
      settleMs: 0,
      lab: () => {
        throw new Error('not used');
      },
      links: {},
      renderLimiter: createRenderLimiter(),
      faults: proxy(),
      log: { info: (m) => logs.push(m), error: (m) => logs.push(m) },
    };
    server = createServer(createSiteViewsListener(deps));
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    return (server.address() as AddressInfo).port;
  }

  function send(port: number, method: string, path: string, body?: string, headers: Record<string, string> = {}) {
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port, method, path, headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('error', reject);
      req.end(body);
    });
  }

  it('answers 404 on the fault paths when Public_Demo is off, sending nothing to the shop', async () => {
    const port = await listen(false);
    expect((await send(port, 'GET', '/site-api/v1/faults')).status).toBe(404);
    const r = await send(port, 'POST', '/site-api/v1/faults/slow-db', ON, { 'content-type': 'application/json' });
    expect(r.status).toBe(404);
    expect(shop.calls).toEqual([]);
  });

  it('serves the proxy over HTTP when Public_Demo is on, checking the Origin against the Host', async () => {
    const port = await listen(true);
    expect((await send(port, 'GET', '/site-api/v1/faults')).status).toBe(200);
    const foreign = await send(port, 'POST', '/site-api/v1/faults/slow-db', ON, {
      'content-type': 'application/json',
      origin: 'https://evil.example',
    });
    expect(foreign.status).toBe(403);
    const same = await send(port, 'POST', '/site-api/v1/faults/slow-db', ON, {
      'content-type': 'application/json',
      origin: `http://127.0.0.1:${port}`,
    });
    expect(same.status).toBe(200);
    const big = await send(port, 'POST', '/site-api/v1/faults/slow-db', 'x'.repeat(2000), { 'content-type': 'application/json' });
    expect(big.status).toBe(413);
    expect(shop.puts()).toHaveLength(1);
    for (const p of proxies) await p.shutdown();
  });
});
