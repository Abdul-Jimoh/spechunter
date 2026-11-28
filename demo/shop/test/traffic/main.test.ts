import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { CatalogProduct } from '../../src/catalog-build.js';
import type { Logger } from '../../src/logger.js';
import { renderHomePage } from '../../src/pages.js';
import {
  parseHomePage,
  readTrafficConfig,
  startTraffic,
  type TrafficHandle,
} from '../../src/traffic/main.js';
import { DEFAULT_TRAFFIC_CONFIG, type TrafficConfig } from '../../src/traffic/session.js';

const product = (id: string, name: string): CatalogProduct => ({
  id, name, priceCents: 199, currency: 'EUR', unit: 'kg', recordCount: 40, firstDate: '2024-01-01', lastDate: '2026-11-22',
});
const PRODUCTS = [product('bananas', 'Bananas'), product('yellow-onions', 'Yellow onions'), product('a&b <c>', 'A & "B"')];

interface Seen {
  method: string;
  url: string;
  body: string;
}

type Handler = (req: IncomingMessage, res: ServerResponse, seen: Seen) => void;

const okHandler: Handler = (req, res) => {
  if (req.url === '/') {
    res.writeHead(200, { 'content-type': 'text/html' }).end(renderHomePage(PRODUCTS));
  } else {
    res.writeHead(200).end('ok');
  }
};

interface Stub {
  url: string;
  seen: Seen[];
  open: () => number;
  maxOpen: () => number;
}

const servers: Server[] = [];
const handles: TrafficHandle[] = [];

afterEach(async () => {
  await Promise.all(handles.splice(0).map((h) => h.stop()));
  await Promise.all(
    servers.splice(0).map(
      (s) =>
        new Promise<void>((resolve) => {
          s.closeAllConnections();
          s.close(() => resolve());
        }),
    ),
  );
});

async function stub(handler: Handler): Promise<Stub> {
  const seen: Seen[] = [];
  let open = 0;
  let maxOpen = 0;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const entry = { method: req.method ?? '', url: req.url ?? '', body: Buffer.concat(chunks).toString() };
      seen.push(entry);
      if (req.url !== '/') {
        open++;
        maxOpen = Math.max(maxOpen, open);
        res.once('close', () => open--);
      }
      handler(req, res, entry);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, seen, open: () => open, maxOpen: () => maxOpen };
}

function capture(): Logger & { infos: string[]; errors: string[] } {
  const infos: string[] = [];
  const errors: string[] = [];
  return { infos, errors, info: (m) => infos.push(m), error: (m) => errors.push(m) };
}

// 100 ms between buyers and short pauses keep each test well under a second.
function fastConfig(shopUrl: string, overrides: Partial<TrafficConfig> = {}): TrafficConfig {
  return {
    ...DEFAULT_TRAFFIC_CONFIG,
    shopUrl,
    checkoutsPerMinute: 600,
    browsersPerMinute: 0,
    pauseMinMs: 5,
    pauseMaxMs: 20,
    ...overrides,
  };
}

function run(config: TrafficConfig, logger: Logger, extra: Parameters<typeof startTraffic>[1] = {}): TrafficHandle {
  const handle = startTraffic(config, { logger, seed: 7, productRetryMs: 30, stopGraceMs: 200, ...extra });
  handles.push(handle);
  return handle;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await sleep(10);
  }
}

describe('parseHomePage', () => {
  it('reads every product id and name from the rendered home page, unescaped', () => {
    expect(parseHomePage(renderHomePage(PRODUCTS))).toEqual(PRODUCTS.map((p) => ({ id: p.id, name: p.name })));
  });
});

describe('startTraffic', () => {
  it('starts sessions on their slots without waiting, so slow responses overlap, and stops new slots on stop', async () => {
    const shop = await stub((req, res) => {
      if (req.url === '/') return okHandler(req, res, {} as Seen);
      setTimeout(() => res.writeHead(200).end('ok'), 300);
    });
    const logger = capture();
    const traffic = run(fastConfig(shop.url), logger);
    await traffic.started;
    // One session sends one request at a time, so two open at once means two sessions overlap.
    await waitFor(() => shop.maxOpen() >= 2);

    await traffic.stop();
    const count = shop.seen.length;
    await sleep(250);
    expect(shop.seen.length).toBe(count);
  });

  it('retries the home page until the shop answers', async () => {
    let calls = 0;
    const shop = await stub((req, res) => {
      if (req.url === '/' && ++calls < 3) return void res.writeHead(503).end();
      okHandler(req, res, {} as Seen);
    });
    const logger = capture();
    await run(fastConfig(shop.url), logger).started;
    expect(calls).toBe(3);
    expect(logger.errors.filter((m) => m.includes('status 503'))).toHaveLength(2);
  });

  it('skips and logs a slot when the in-flight cap is reached', async () => {
    const shop = await stub((req, res) => {
      if (req.url === '/') return okHandler(req, res, {} as Seen);
      setTimeout(() => res.writeHead(200).end('ok'), 400);
    });
    const logger = capture();
    await run(fastConfig(shop.url, { maxInFlight: 1 }), logger).started;
    await waitFor(() => logger.infos.some((m) => m.includes('skipped')));
    expect(shop.maxOpen()).toBe(1);
  });

  it('logs a failing and a timed-out request and keeps running sessions', async () => {
    let productRequests = 0;
    const shop = await stub((req, res) => {
      if (req.url === '/') return okHandler(req, res, {} as Seen);
      productRequests++;
      if (productRequests === 1) return void req.socket.destroy();
      if (productRequests === 2) return; // never answers
      res.writeHead(200).end('ok');
    });
    const logger = capture();
    await run(fastConfig(shop.url), logger, { requestTimeoutMs: 100 }).started;
    await waitFor(() => logger.errors.some((m) => m.includes('timed out after 100 ms')));
    expect(logger.errors.filter((m) => m.startsWith('request failed: ')).length).toBeGreaterThanOrEqual(2);
    const later = productRequests;
    await waitFor(() => shop.seen.filter((s) => s.method === 'POST').length >= 3 && productRequests > later + 2);
  });

  it('only visits the public shop routes, never /admin, and uses the declining card on declined slots', async () => {
    const shop = await stub((req, res) => {
      if (req.method === 'POST' && req.url === '/checkout') {
        return void res.writeHead(303, { location: '/orders/abc' }).end();
      }
      okHandler(req, res, {} as Seen);
    });
    const logger = capture();
    await run(fastConfig(shop.url, { browsersPerMinute: 600, declineShare: 0.5 }), logger).started;
    await waitFor(() => shop.seen.filter((s) => s.method === 'POST').length >= 6);

    expect(shop.seen.length).toBeGreaterThan(0);
    for (const { method, url } of shop.seen) {
      expect(url.startsWith('/admin')).toBe(false);
      expect(
        (method === 'GET' && /^\/(products\/[^/]+|search\?q=.*|orders\/[^/]+)?$/.test(url)) ||
          (method === 'POST' && url === '/checkout'),
      ).toBe(true);
    }
    const cards = shop.seen.filter((s) => s.method === 'POST').map((s) => new URLSearchParams(s.body).get('cardNumber'));
    expect(cards).toContain('4000000000000002');
    expect(cards.some((c) => c !== '4000000000000002')).toBe(true);
  });
});

describe('readTrafficConfig', () => {
  it('uses the defaults when nothing is set', () => {
    expect(readTrafficConfig({})).toEqual(DEFAULT_TRAFFIC_CONFIG);
  });

  it('reads every variable', () => {
    expect(
      readTrafficConfig({
        SHOP_URL: 'http://shop.test:8080/',
        TRAFFIC_CHECKOUTS_PER_MINUTE: '120',
        TRAFFIC_BROWSERS_PER_MINUTE: '0',
        TRAFFIC_DECLINE_SHARE: '0.1',
        TRAFFIC_MAX_IN_FLIGHT: '5',
      }),
    ).toMatchObject({
      shopUrl: 'http://shop.test:8080',
      checkoutsPerMinute: 120,
      browsersPerMinute: 0,
      declineShare: 0.1,
      maxInFlight: 5,
    });
  });

  it.each([
    ['SHOP_URL', 'ftp://shop'],
    ['SHOP_URL', 'not a url'],
    ['TRAFFIC_CHECKOUTS_PER_MINUTE', '0'],
    ['TRAFFIC_CHECKOUTS_PER_MINUTE', 'fast'],
    ['TRAFFIC_BROWSERS_PER_MINUTE', '-1'],
    ['TRAFFIC_DECLINE_SHARE', '1'],
    ['TRAFFIC_MAX_IN_FLIGHT', '2.5'],
  ])('rejects %s=%s by name', (name, value) => {
    expect(() => readTrafficConfig({ [name]: value })).toThrow(name);
  });
});
