import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, type ReadableSpan } from '@opentelemetry/sdk-trace';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createAdminHandler } from '../src/admin.js';
import { createCatalog } from '../src/catalog.js';
import { openShopDatabase, type ShopDatabase } from '../src/db.js';
import { createEmailSimulator } from '../src/email.js';
import { openFaultStore, type FaultStore } from '../src/faults.js';
import type { Logger } from '../src/logger.js';
import { createPaymentSimulator, DECLINING_TEST_CARDS } from '../src/payment.js';
import { createShopServer } from '../src/server.js';
import { startTelemetry, type Telemetry } from '../src/telemetry.js';

const SEED = fileURLToPath(new URL('../data/catalog.json', import.meta.url));
const TOKEN = 'test-admin-token';
const CARD = '4111 1111 1111 1111';
const CARD_DIGITS = '4111111111111111';

const exporter = new InMemorySpanExporter();
let telemetry: Telemetry;

// One provider per file: the catalog's module-level tracer binds to the first provider it sees.
beforeAll(() => {
  telemetry = startTelemetry({ spanProcessor: new SimpleSpanProcessor({ exporter }) });
});
afterAll(() => telemetry.shutdown());

interface Harness {
  base: string;
  db: ShopDatabase;
  faults: FaultStore;
  catalogSleeps: number[];
  paymentSleeps: number[];
  logs: string[];
  /** Ordered log of checkout response `finish`, email delay start and email delivery. */
  events: string[];
  /** Resolves the pending email delay; emails wait until released. */
  releaseEmail(): void;
}

let server: Server | undefined;
let db: ShopDatabase | undefined;

async function startShop(options: { holdEmail?: boolean } = {}): Promise<Harness> {
  db = openShopDatabase(':memory:', SEED);
  const faults = openFaultStore(db);
  const catalogSleeps: number[] = [];
  const paymentSleeps: number[] = [];
  const logs: string[] = [];
  const logger: Logger = { info: (m) => logs.push(m), error: (m) => logs.push(m) };
  const events: string[] = [];
  const pending: (() => void)[] = [];
  let released = !options.holdEmail;

  const shopDb = db;
  server = createShopServer({
    db: shopDb,
    catalog: createCatalog(shopDb, faults, async (ms) => void catalogSleeps.push(ms)),
    payment: createPaymentSimulator({ faults, sleep: async (ms) => void paymentSleeps.push(ms) }),
    email: createEmailSimulator({
      faults,
      logger,
      sleep: () => {
        events.push('email delay started');
        return released ? Promise.resolve() : new Promise<void>((resolve) => pending.push(resolve));
      },
      deliver: () => void events.push('email delivered'),
    }),
    admin: createAdminHandler({ faults, token: TOKEN, logger }),
    logger,
  });
  // Runs right after the shop's request handler, so this `finish` listener is in place before the checkout
  // handler, which first reads the body, could schedule the email.
  server.on('request', (req, res) => {
    if (req.url === '/checkout') res.once('finish', () => events.push('checkout response sent'));
  });
  const listening = server;
  await new Promise<void>((resolve) => listening.listen(0, '127.0.0.1', resolve));
  const { port } = listening.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    db: shopDb,
    faults,
    catalogSleeps,
    paymentSleeps,
    logs,
    events,
    releaseEmail() {
      released = true;
      for (const resolve of pending.splice(0)) resolve();
    },
  };
}

beforeEach(() => exporter.reset());
afterEach(async () => {
  const s = server;
  server = undefined;
  if (s !== undefined) await new Promise<void>((resolve) => s.close(() => resolve()));
  db?.close();
  db = undefined;
});

const spans = (name?: string): ReadableSpan[] =>
  exporter.getFinishedSpans().filter((s) => name === undefined || s.name === name);

async function waitFor<T>(probe: () => T | undefined, timeoutMs = 2000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Waits until the server span for the request has ended, so attributes and children are recorded. */
const serverSpan = (name: string) =>
  waitFor(() => spans(name).find((s) => s.kind === SpanKind.SERVER));

function checkout(base: string, fields: Record<string, string>): Promise<Response> {
  return fetch(`${base}/checkout`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
    redirect: 'manual',
  });
}

const orderCount = (h: Harness) => (h.db.prepare('SELECT COUNT(*) AS n FROM orders').get() as { n: number }).n;

function setFault(h: Harness, name: string, enabled: boolean): Promise<Response> {
  return fetch(`${h.base}/admin/faults/${name}`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ enabled }),
  });
}

describe('shop routes', () => {
  it('serves the home page linking to every product', async () => {
    const h = await startShop();
    const res = await fetch(`${h.base}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^text\/html/);
    const html = await res.text();
    const ids = (h.db.prepare('SELECT id FROM products').all() as { id: string }[]).map((r) => r.id);
    for (const id of ids) expect(html).toContain(`href="/products/${encodeURIComponent(id)}"`);
    expect(html).toContain('Open Database License');
  });

  it('serves a product page with price, unit, record range and a checkout form', async () => {
    const h = await startShop();
    const bananas = h.db.prepare('SELECT * FROM products WHERE id = ?').get('bananas') as {
      name: string;
      price_cents: number;
      unit: string;
      record_count: number;
      first_date: string;
      last_date: string;
    };
    const res = await fetch(`${h.base}/products/bananas`);
    expect(res.status).toBe(200);
    const html = await res.text();
    const price = `${Math.floor(bananas.price_cents / 100)}.${String(bananas.price_cents % 100).padStart(2, '0')}`;
    expect(html).toContain(bananas.name);
    expect(html).toContain(`${price} EUR for 1 kg`);
    expect(html).toContain(
      `median of ${bananas.record_count} Open Prices records, ${bananas.first_date} to ${bananas.last_date}`,
    );
    expect(html).toContain('action="/checkout"');
    const span = await serverSpan('GET /products/:id');
    expect(span.attributes).toMatchObject({
      'http.request.method': 'GET',
      'http.route': '/products/:id',
      'http.response.status_code': 200,
    });
    // The catalog query runs inside the request span.
    const query = spans('catalog.query')[0];
    expect(query?.parentSpanContext?.spanId).toBe(span.spanContext().spanId);
  });

  it('answers 404 for an unknown product', async () => {
    const h = await startShop();
    const res = await fetch(`${h.base}/products/no-such-product`);
    expect(res.status).toBe(404);
    expect((await serverSpan('GET /products/:id')).attributes['http.response.status_code']).toBe(404);
  });

  it('searches product names ignoring case and records a GET /search span', async () => {
    const h = await startShop();
    const res = await fetch(`${h.base}/search?q=BANAN`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('href="/products/bananas"');
    expect(html).not.toContain('href="/products/yellow-onions"');
    expect((await serverSpan('GET /search')).attributes['http.route']).toBe('/search');
  });

  it('answers 404 for unknown paths and 405 for a wrong method', async () => {
    const h = await startShop();
    expect((await fetch(`${h.base}/nowhere`)).status).toBe(404);
    expect((await fetch(`${h.base}/products/a/b`)).status).toBe(404);
    expect((await fetch(`${h.base}/orders/%E0%A4%A`)).status).toBe(404);
    const wrong = await fetch(`${h.base}/checkout`);
    expect(wrong.status).toBe(405);
    expect(wrong.headers.get('allow')).toBe('POST');
    expect((await fetch(`${h.base}/products/bananas`, { method: 'POST' })).status).toBe(405);
    const unmatched = await serverSpan('GET');
    expect(unmatched.attributes['http.route']).toBeUndefined();
    expect(unmatched.attributes['http.response.status_code']).toBe(404);
  });

  it('answers 404 for an unknown order', async () => {
    const h = await startShop();
    expect((await fetch(`${h.base}/orders/no-such-order`)).status).toBe(404);
  });
});

describe('checkout', () => {
  it('authorizes, charges, places the order and redirects to its confirmation page', async () => {
    const h = await startShop();
    const product = h.db.prepare('SELECT id, name, price_cents FROM products WHERE id = ?').get('bananas') as {
      id: string;
      name: string;
      price_cents: number;
    };
    const res = await checkout(h.base, { productId: 'bananas', cardNumber: CARD });
    expect(res.status).toBe(303);
    const location = res.headers.get('location') ?? '';
    const match = /^\/orders\/([0-9a-f-]{36})$/.exec(location);
    expect(match).not.toBeNull();
    const orderId = match?.[1] as string;

    const row = h.db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as Record<string, unknown>;
    expect(row).toMatchObject({ product_id: 'bananas', quantity_label: '1 kg', amount_cents: product.price_cents });

    const checkoutSpan = await serverSpan('POST /checkout');
    expect(checkoutSpan.attributes['http.response.status_code']).toBe(303);
    const [authorize] = spans('payment.authorize');
    const [charge] = spans('payment.charge');
    const [place] = spans('order.place');
    expect(authorize?.attributes['payment.amount_cents']).toBe(product.price_cents);
    expect(charge?.attributes['payment.amount_cents']).toBe(product.price_cents);
    expect(charge?.status.code).not.toBe(SpanStatusCode.ERROR);
    expect(place?.attributes['order.id']).toBe(orderId);
    for (const child of [authorize, charge, place]) {
      expect(child?.parentSpanContext?.spanId).toBe(checkoutSpan.spanContext().spanId);
    }

    const page = await fetch(`${h.base}${location}`);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain(orderId);
    expect(html).toContain(product.name);
    expect(html).toContain('1 kg');
    expect(html).toContain(`${Math.floor(product.price_cents / 100)}.${String(product.price_cents % 100).padStart(2, '0')} EUR`);
  });

  it('declines a declining test card with 402, no charge span and no order', async () => {
    const h = await startShop();
    const res = await checkout(h.base, { productId: 'bananas', cardNumber: DECLINING_TEST_CARDS[0] });
    expect(res.status).toBe(402);
    expect(await res.text()).toContain('declined');
    await serverSpan('POST /checkout');
    expect(spans('payment.authorize')[0]?.attributes['payment.result']).toBe('declined');
    expect(spans('payment.charge')).toHaveLength(0);
    expect(spans('order.place')).toHaveLength(0);
    expect(orderCount(h)).toBe(0);
  });

  it('answers 502 and places no order when the charge fails', async () => {
    const h = await startShop();
    h.faults.set('payment-failure', true);
    const res = await checkout(h.base, { productId: 'bananas', cardNumber: CARD });
    expect(res.status).toBe(502);
    expect(await res.text()).toContain('payment failed');
    const span = await serverSpan('POST /checkout');
    expect(span.status.code).toBe(SpanStatusCode.ERROR);
    expect(spans('payment.charge')[0]?.status.code).toBe(SpanStatusCode.ERROR);
    expect(spans('order.place')).toHaveLength(0);
    expect(orderCount(h)).toBe(0);
  });

  it.each([
    ['no product', { cardNumber: CARD }],
    ['an unknown product', { productId: 'no-such-product', cardNumber: CARD }],
    ['no card number', { productId: 'bananas' }],
    ['a short card number', { productId: 'bananas', cardNumber: '12345678901' }],
    ['a card number with letters', { productId: 'bananas', cardNumber: '4111 1111 1111 111x' }],
    ['a 20-digit card number', { productId: 'bananas', cardNumber: '41111111111111111111' }],
  ])('answers 400 and places no order for %s', async (_label, fields) => {
    const h = await startShop();
    const res = await checkout(h.base, fields);
    expect(res.status).toBe(400);
    expect(spans('payment.authorize')).toHaveLength(0);
    expect(orderCount(h)).toBe(0);
  });

  it('answers 413 for a body over 4 KiB', async () => {
    const h = await startShop();
    const res = await checkout(h.base, { productId: 'bananas', cardNumber: CARD, pad: 'x'.repeat(5000) });
    expect(res.status).toBe(413);
    expect(orderCount(h)).toBe(0);
  });

  it('keeps the card number out of spans, logs and the database', async () => {
    const h = await startShop();
    expect((await checkout(h.base, { productId: 'bananas', cardNumber: CARD })).status).toBe(303);
    expect((await checkout(h.base, { productId: 'bananas', cardNumber: CARD_DIGITS })).status).toBe(303);
    await waitFor(() => (spans('email.send').length === 2 ? true : undefined));
    const recorded = JSON.stringify(
      exporter.getFinishedSpans().map((s) => ({ name: s.name, attributes: s.attributes, events: s.events })),
    );
    const stored = JSON.stringify(h.db.prepare('SELECT * FROM orders').all());
    for (const text of [recorded, stored, h.logs.join('\n')]) {
      expect(text).not.toContain(CARD_DIGITS);
      expect(text).not.toContain(CARD);
    }
  });

  it('starts the confirmation email only after the checkout response is sent', async () => {
    const h = await startShop({ holdEmail: true });
    const res = await checkout(h.base, { productId: 'bananas', cardNumber: CARD });
    expect(res.status).toBe(303);
    h.events.push('client has 303');
    const checkoutSpan = await serverSpan('POST /checkout');
    expect(spans('email.send')).toHaveLength(0);

    h.releaseEmail();
    const email = await waitFor(() => spans('email.send')[0]);
    const orderId = (res.headers.get('location') ?? '').split('/').pop();
    expect(email.attributes).toMatchObject({ 'order.id': orderId, 'email.template': 'order-confirmation' });
    expect(email.parentSpanContext?.spanId).toBe(checkoutSpan.spanContext().spanId);
    // Compared by event order: span timestamps are anchored to Date.now() per span and can disagree by ~1 ms.
    const at = (event: string) => {
      const index = h.events.indexOf(event);
      expect(index, event).toBeGreaterThanOrEqual(0);
      return index;
    };
    expect(at('checkout response sent')).toBeLessThan(at('email delay started'));
    expect(at('client has 303')).toBeLessThan(at('email delivered'));
  });
});

describe('fault switches', () => {
  it('adds no delay or failure while every switch is off', async () => {
    const h = await startShop();
    expect((await fetch(`${h.base}/products/bananas`)).status).toBe(200);
    expect((await checkout(h.base, { productId: 'bananas', cardNumber: CARD })).status).toBe(303);
    await waitFor(() => spans('email.send')[0]);
    expect(h.catalogSleeps).toEqual([]);
    expect(spans('payment.charge')[0]?.status.code).not.toBe(SpanStatusCode.ERROR);
  });

  it('slow-db delays catalog reads by 2500 ms and leaves payment and email untouched', async () => {
    const h = await startShop();
    h.faults.set('slow-db', true);
    expect((await fetch(`${h.base}/products/bananas`)).status).toBe(200);
    expect(h.catalogSleeps).toEqual([2500]);
    const res = await checkout(h.base, { productId: 'bananas', cardNumber: CARD });
    expect(res.status).toBe(303);
    expect(h.catalogSleeps).toEqual([2500, 2500]);
    for (const ms of h.paymentSleeps) expect(ms).toBeLessThanOrEqual(60);
    expect(spans('payment.charge')[0]?.status.code).not.toBe(SpanStatusCode.ERROR);
    await waitFor(() => spans('email.send')[0]);
  });

  it('payment-failure fails the charge and leaves product pages and email scheduling untouched', async () => {
    const h = await startShop();
    h.faults.set('payment-failure', true);
    expect((await fetch(`${h.base}/products/bananas`)).status).toBe(200);
    expect(h.catalogSleeps).toEqual([]);
    expect((await checkout(h.base, { productId: 'bananas', cardNumber: CARD })).status).toBe(502);
    expect(spans('email.send')).toHaveLength(0);
    expect(h.logs.some((l) => l.includes('skipped'))).toBe(false);
  });

  it('skip-email records no email span and leaves catalog and payment untouched', async () => {
    const h = await startShop();
    h.faults.set('skip-email', true);
    expect((await fetch(`${h.base}/products/bananas`)).status).toBe(200);
    const res = await checkout(h.base, { productId: 'bananas', cardNumber: CARD });
    expect(res.status).toBe(303);
    const orderId = (res.headers.get('location') ?? '').split('/').pop();
    await waitFor(() => (h.logs.includes(`confirmation email skipped for order ${orderId}`) ? true : undefined));
    expect(spans('email.send')).toHaveLength(0);
    expect(h.catalogSleeps).toEqual([]);
    expect(spans('payment.charge')[0]?.status.code).not.toBe(SpanStatusCode.ERROR);
    expect(orderCount(h)).toBe(1);
  });

  it('applies a fault change made through the admin endpoint to the next request', async () => {
    const h = await startShop();
    expect((await checkout(h.base, { productId: 'bananas', cardNumber: CARD })).status).toBe(303);
    const on = await setFault(h, 'payment-failure', true);
    expect(on.status).toBe(200);
    expect((await on.json()) as unknown).toEqual({
      faults: { 'slow-db': false, 'payment-failure': true, 'skip-email': false },
    });
    expect((await checkout(h.base, { productId: 'bananas', cardNumber: CARD })).status).toBe(502);
    expect((await setFault(h, 'payment-failure', false)).status).toBe(200);
    expect((await checkout(h.base, { productId: 'bananas', cardNumber: CARD })).status).toBe(303);
    expect(await serverSpan('PUT /admin/faults/:name')).toBeDefined();
  });

  it('routes admin requests to the admin handler', async () => {
    const h = await startShop();
    expect((await fetch(`${h.base}/admin/faults`)).status).toBe(401);
    const ok = await fetch(`${h.base}/admin/faults`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(ok.status).toBe(200);
  });
});
