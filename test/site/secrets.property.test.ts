import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ErrorRateCheck, LatencyCheck, SequenceCheck } from '../../src/checks/types.js';
import type { TraceSpan } from '../../src/evaluator/types.js';
import { createFaultProxy, FAULT_NAMES, type FaultName } from '../../src/site/faults.js';
import { buildLabSnapshot, type FaultMap, type LabDeps, type SiteLoad } from '../../src/site/lab.js';
import { createRenderLimiter, createSiteViewsListener, type SiteViewsDeps } from '../../src/site/views.js';
import { seedStore, type SeedPlan } from '../api/arbitraries.js';
import { readZip } from './zip-reader.js';

const BASE = 1_700_000_000_000;
const NOW = BASE + 10_000;
const SPEC_FILE = '.kiro/specs/demo-shop/requirements.md';
// Trace ids with no run of one character, so no generated token can be a substring of one.
const T1 = '0123456789abcdef'.repeat(2);
const T2 = 'fedcba9876543210'.repeat(2);
const T3 = '0f1e2d3c4b5a6978'.repeat(2);
const FAULT_MAP: FaultMap = {
  'slow-db': { spec: 'demo-shop', criterion: '6.1', title: 'Product page speed', switchLabel: 'Slow down the database' },
  'payment-failure': { spec: 'demo-shop', criterion: '6.2', title: 'Card payments', switchLabel: 'Make payments fail' },
  'skip-email': { spec: 'demo-shop', criterion: '6.3', title: 'Order confirmation email', switchLabel: 'Stop sending emails' },
};

const meta = (id: string, criterion: string, line: number) => ({
  requirementId: id,
  requirementText: `THE shop SHALL do ${id}`,
  filePath: SPEC_FILE,
  lineNumber: line,
  criterionNumber: criterion,
});
const lat: LatencyCheck = {
  type: 'latency',
  id: 'lat',
  threshold: { value: 2, unit: 'seconds', rawText: '2 seconds' },
  spanBinding: { spanName: 'GET /products/:id' },
  metadata: meta('lat', '6.1', 10),
};
const err: ErrorRateCheck = {
  type: 'error-rate',
  id: 'err',
  thresholdPercentage: 5,
  timeWindow: { value: 30, unit: 'seconds', rawText: '30 seconds' },
  minRequestCount: 10,
  spanBinding: { spanName: 'payment.charge' },
  errorCondition: { attribute: 'payment.outcome', equals: 'declined' },
  metadata: meta('err', '6.2', 20),
};
const seq: SequenceCheck = {
  type: 'sequence',
  id: 'seq',
  triggerEvent: { spanName: 'order.placed', correlationAttribute: 'order.id' },
  responseEvent: { spanName: 'email.sent', correlationAttribute: 'order.id' },
  timeWindow: { value: 30, unit: 'seconds', rawText: '30 seconds' },
  metadata: meta('seq', '6.3', 30),
};

const load: SiteLoad = {
  compiled: { checks: [lat, err, seq], unobservable: [], unbound: [], errors: [] },
  counts: { checks: 3, unobservable: 0, unbound: 0, parseErrors: 0, compileErrors: 0 },
  files: [SPEC_FILE],
};

/**
 * Tokens as RFC 6750 b64token characters, none of which JSON or an Evidence_Literal escapes, so a leaked token
 * shows as a plain substring of the body. Each has an upper-case letter, a lower-case letter and a digit, so it
 * cannot be a substring of a hex id, a number or the fixed English text of the seeded store.
 */
const TOKEN_CHARS = [
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789',
  ...'-._~+/',
];
const tokenArb = fc
  .string({ unit: fc.constantFrom(...TOKEN_CHARS), minLength: 16, maxLength: 48 })
  .filter((t) => /[A-Z]/.test(t) && /[a-z]/.test(t) && /[0-9]/.test(t));

/** Attribute keys outside every check's Allowed_Attributes (`http.route`, status code, `payment.outcome`, `order.id`). */
const HIDDEN_KEYS = ['auth.token', 'http.request.header.authorization', 'db.statement', 'shop.admin_token', 'enduser.id'];

type Placement =
  | { kind: 'value'; span: number; key: string; prefix: string; suffix: string }
  | { kind: 'key'; span: number };

const placementArb: fc.Arbitrary<Placement> = fc.oneof(
  fc.record({
    kind: fc.constant('value' as const),
    span: fc.integer({ min: 0, max: 4 }),
    key: fc.constantFrom(...HIDDEN_KEYS),
    prefix: fc.constantFrom('', 'Bearer ', 'token='),
    suffix: fc.constantFrom('', ';', ' trailing'),
  }),
  fc.record({ kind: fc.constant('key' as const), span: fc.integer({ min: 0, max: 4 }) }),
);

type ShopMode = 'ok' | 'chatty' | 'error';

interface Case {
  apiToken: string;
  shopToken: string;
  placements: { api: Placement[]; shop: Placement[] };
  shopMode: ShopMode;
  fault: FaultName;
  extra: string[];
}

const extraRequestArb = fc.oneof(
  fc.integer({ min: 1, max: 4 }).map((id) => `/site-api/v1/violations/${id}`),
  fc.integer({ min: 0, max: 60 }).map((limit) => `/site-api/v1/violations?limit=${limit}`),
  fc.constantFrom('all', 'open', 'closed', 'gone').map((status) => `/site-api/v1/violations?status=${status}`),
  fc.constantFrom(T1, T2, T3).chain((t) => fc.integer({ min: 1, max: 3 }).map((id) => `/site-api/v1/violations/${id}/traces/${t}`)),
);

const caseArb: fc.Arbitrary<Case> = fc.record({
  apiToken: tokenArb,
  shopToken: tokenArb,
  placements: fc.record({
    api: fc.array(placementArb, { minLength: 1, maxLength: 3 }),
    shop: fc.array(placementArb, { minLength: 1, maxLength: 3 }),
  }),
  shopMode: fc.constantFrom<ShopMode>('ok', 'chatty', 'error'),
  fault: fc.constantFrom(...FAULT_NAMES),
  extra: fc.array(extraRequestArb, { maxLength: 4 }),
});

function span(traceId: string, n: number, spanName: string, start: number, attributes: TraceSpan['attributes']): TraceSpan {
  return { traceId, spanId: n.toString(16).padStart(16, '0'), spanName, startTime: start, endTime: start + 50, attributes, status: 'OK' };
}

function place(spans: TraceSpan[], token: string, placements: Placement[], tag: string): void {
  placements.forEach((p, i) => {
    const target = spans[p.span]!;
    if (p.kind === 'value') target.attributes[`${p.key}`] = `${p.prefix}${token}${p.suffix}`;
    else target.attributes[`${tag}.${i}.${token}`] = 'present';
  });
}

/**
 * The seeded store: Violation 1 (closed, latency, evidence T3) and Violation 2 (open, error rate, evidence two
 * spans of T1). T1 also has a child span that is not evidence, and T2 is nobody's evidence. Every token is put
 * only in attributes outside the Allowed_Attributes, so the views must reduce it away.
 */
function planFor(c: Case): SeedPlan {
  const spans = [
    span(T1, 1, 'payment.charge', BASE + 2900, { 'payment.outcome': 'declined', 'http.route': '/checkout' }),
    { ...span(T1, 2, 'payment.charge', BASE + 2910, { 'payment.outcome': 'declined' }), parentSpanId: '0000000000000001' },
    span(T3, 4, 'GET /products/:id', BASE + 400, { 'http.route': '/products/:id', 'http.response.status_code': 200 }),
    { ...span(T1, 5, 'db.query', BASE + 2920, {}), parentSpanId: '0000000000000001' },
    span(T2, 3, 'GET /products/:id', BASE + 2000, { 'http.route': '/products/:id' }),
  ];
  place(spans, c.apiToken, c.placements.api, 'api');
  place(spans, c.shopToken, c.placements.shop, 'shop');
  return {
    checks: [lat, err, seq],
    heldCheckIds: ['lat', 'err', 'seq'],
    spans,
    missingSpanKeys: [],
    steps: [
      { checkId: 'lat', evaluationTime: BASE + 500, status: 'violation', reason: '1 of 1 "GET /products/:id" spans took longer than 2 s', evidence: [{ traceId: T3, spanId: '0000000000000004' }] },
      { checkId: 'lat', evaluationTime: BASE + 2000, status: 'pass', reason: '', evidence: [] },
      {
        checkId: 'err',
        evaluationTime: BASE + 3000,
        status: 'violation',
        reason: '2 of 2 "payment.charge" spans failed (100%) in a 30 s window covering span ends 1 to 2, above the 5% ceiling',
        evidence: [
          { traceId: T1, spanId: '0000000000000001' },
          { traceId: T1, spanId: '0000000000000002' },
        ],
      },
    ],
  };
}

/** A stand-in for the shop's admin endpoint. `chatty` and `error` put the token in what it sends back. */
class FakeShop {
  mode: ShopMode = 'ok';
  token = '';
  state: Record<FaultName, boolean> = { 'slow-db': false, 'payment-failure': false, 'skip-email': false };
  private server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const path = req.url ?? '';
      if (this.mode === 'error') {
        res.writeHead(500, { 'content-type': 'text/plain', 'x-admin-token': this.token });
        res.end(`internal error, Authorization was ${req.headers.authorization ?? ''}, token ${this.token}\n`);
        return;
      }
      if (req.method === 'PUT') {
        const name = path.slice('/admin/faults/'.length) as FaultName;
        this.state[name] = (JSON.parse(Buffer.concat(chunks).toString('utf8')) as { enabled: boolean }).enabled;
      }
      const extra = this.mode === 'chatty' ? { token: this.token, echo: req.headers.authorization, note: `admin ${this.token}` } : {};
      res.writeHead(200, { 'content-type': 'application/json', 'x-admin-token': this.token });
      res.end(JSON.stringify({ ...extra, faults: { ...this.state }, [`k-${this.token}`]: true }));
    });
  });

  async start(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

/** Timers that never fire: the property is about response bodies, not the Fault_Hold. */
const idleScheduler = { setTimeout: () => 0, clearTimeout: () => undefined };

let shop: FakeShop;
let shopUrl: string;
let site: Server;
let siteUrl: string;
let current: RequestListener = (_req, res) => res.end();

beforeAll(async () => {
  shop = new FakeShop();
  shopUrl = await shop.start();
  site = createServer((req, res) => current(req, res));
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
  siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await shop.stop();
  site.closeAllConnections();
  await new Promise<void>((resolve) => site.close(() => resolve()));
});

type Sent = { label: string; status: number; texts: string[] };

async function send(path: string, init: RequestInit = {}): Promise<Sent> {
  const response = await fetch(`${siteUrl}${path}`, init);
  const bytes = Buffer.from(await response.arrayBuffer());
  const texts = [bytes.toString('latin1'), ...[...response.headers].map(([name, value]) => `${name}: ${value}`)];
  // The Spec_Archive deflates its entries, so they are read back before searching.
  if (response.headers.get('content-type') === 'application/zip') {
    for (const file of readZip(bytes)) texts.push(file.name, file.data.toString('utf8'));
  }
  return { label: `${init.method ?? 'GET'} ${path}`, status: response.status, texts };
}

function siteDeps(c: Case, seeded: ReturnType<typeof seedStore>): SiteViewsDeps {
  const lab: LabDeps = {
    reader: seeded.store.reader,
    store: seeded.store,
    heldChecks: () => seeded.heldChecks,
    load,
    cwd: '/repo',
    publicDemo: true,
    settleMs: 0,
    faultMap: FAULT_MAP,
  };
  const faults = createFaultProxy(
    { shopUrl, shopAdminToken: c.shopToken, faultMap: FAULT_MAP },
    { store: seeded.store, log: { info() {}, error() {} }, scheduler: idleScheduler },
  );
  return {
    ...lab,
    lab: () => buildLabSnapshot(lab, NOW),
    links: { githubUrl: 'https://example.org/repo' },
    renderLimiter: createRenderLimiter(),
    faults,
    log: { info() {}, error() {} },
  };
}

/** Every Site_Views route, with good and bad input, including the Fault_Proxy. */
async function sendAll(c: Case): Promise<Sent[]> {
  const sent: Sent[] = [];
  const get = async (path: string) => {
    const r = await send(path);
    sent.push(r);
    return r;
  };
  for (const path of [
    '/site-api/v1/lab',
    '/site-api/v1/requirements',
    '/site-api/v1/config',
    '/site-api/v1/violations',
    '/site-api/v1/violations?status=open',
    '/site-api/v1/violations?status=closed',
    '/site-api/v1/violations/1',
    '/site-api/v1/violations/2',
    '/site-api/v1/violations/999',
    `/site-api/v1/violations/1/traces/${T3}`,
    `/site-api/v1/violations/2/traces/${T1}`,
    `/site-api/v1/violations/2/traces/${T2}`,
    '/site-api/v1/violations/1/bugfix.md',
    '/site-api/v1/violations/2/bugfix.md',
    '/site-api/v1/violations/2/bugfix.zip',
    '/site-api/v1/violations/abc/bugfix.zip',
    '/site-api/v1/lab?x=1',
    '/site-api/v1/nope',
    '/site-api/v1/faults',
    ...c.extra,
  ]) {
    await get(path);
  }
  const first = JSON.parse((await get(`/site-api/v1/violations/2/traces/${T1}?limit=1`)).texts[0]!) as { nextCursor?: string };
  if (first.nextCursor !== undefined) await get(`/site-api/v1/violations/2/traces/${T1}?limit=1&cursor=${first.nextCursor}`);
  const page = JSON.parse((await get('/site-api/v1/violations?limit=1')).texts[0]!) as { nextCursor?: string };
  if (page.nextCursor !== undefined) await get(`/site-api/v1/violations?limit=1&cursor=${page.nextCursor}`);

  const post = async (name: string, body: string, origin = siteUrl) => {
    sent.push(
      await send(`/site-api/v1/faults/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body }),
    );
  };
  await post(c.fault, '{"enabled": true}');
  await post(c.fault, '{"enabled": false}');
  await post('not-a-fault', '{"enabled": true}');
  await post(c.fault, '{"enabled": "yes"}');
  await post(c.fault, '{"enabled": true}', 'https://evil.example');
  sent.push(await send('/site-api/v1/lab', { method: 'POST' }));
  return sent;
}

describe('Site_Views secrets', () => {
  // Feature: interface, Property 1: No token appears in any Site_Views response
  it('no API or shop admin token appears in any Site_Views response (2.3, 2.6)', async () => {
    // **Validates: Requirements 2.3, 2.6**
    await fc.assert(
      fc.asyncProperty(caseArb, async (c) => {
        shop.mode = c.shopMode;
        shop.token = c.shopToken;
        shop.state = { 'slow-db': false, 'payment-failure': false, 'skip-email': false };
        const seeded = seedStore(planFor(c));
        try {
          current = createSiteViewsListener(siteDeps(c, seeded));
          const sent = await sendAll(c);
          // The run reached the data, so a quiet body is not just an error page.
          expect(sent.find((s) => s.label === 'GET /site-api/v1/violations/2')?.status).toBe(200);
          expect(sent.find((s) => s.label === 'GET /site-api/v1/violations/2/bugfix.zip')?.status).toBe(200);
          // The shop was reached: its answer (with the token in it, unless `ok`) was read, not refused early.
          const toggled = sent.find((s) => s.label === `POST /site-api/v1/faults/${c.fault}`)?.status;
          expect(toggled).toBe(c.shopMode === 'error' ? 502 : 200);
          for (const s of sent) {
            for (const text of s.texts) {
              expect(text.includes(c.apiToken), `${s.label} holds the API token`).toBe(false);
              expect(text.includes(c.shopToken), `${s.label} holds the shop admin token`).toBe(false);
            }
          }
        } finally {
          seeded.store.close();
        }
      }),
      { numRuns: 100 },
    );
  }, 120_000);

  it('would see a token the app itself put in an Allowed_Attribute, which the Site shows by design', async () => {
    const c: Case = {
      apiToken: 'Abc123-token-in-route',
      shopToken: 'Xyz789-unused-shop-token',
      placements: { api: [], shop: [] },
      shopMode: 'ok',
      fault: 'slow-db',
      extra: [],
    };
    const plan = planFor(c);
    plan.spans[0]!.attributes['http.route'] = `/checkout/${c.apiToken}`;
    const seeded = seedStore(plan);
    try {
      current = createSiteViewsListener(siteDeps(c, seeded));
      const r = await send('/site-api/v1/violations/2');
      expect(r.status).toBe(200);
      expect(r.texts[0]).toContain(c.apiToken);
    } finally {
      seeded.store.close();
    }
  });
});
