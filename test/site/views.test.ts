import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handleApiRequest } from '../../src/api/handler.js';
import type { ErrorRateCheck, LatencyCheck, SequenceCheck } from '../../src/checks/types.js';
import type { Requirement } from '../../src/ears/types.js';
import type { TraceSpan } from '../../src/evaluator/types.js';
import { VALUE_CAP } from '../../src/evidence/guard.js';
import { buildLabSnapshot, cachedLabSnapshot, type LabDeps, type SiteLoad } from '../../src/site/lab.js';
import { createSiteListener } from '../../src/site/listener.js';
import { createSiteViewsListener, handleSiteRequest, type SiteResponse, type SiteViewsDeps } from '../../src/site/views.js';
import type { HuntReader } from '../../src/store/reader.js';
import { seedStore, type SeedPlan, type SeededStore } from '../api/arbitraries.js';

const BASE = 1_700_000_000_000;
const NOW = BASE + 10_000;
const SPEC_FILE = '.kiro/specs/demo-shop/requirements.md';
const T1 = '1'.repeat(32);
const T2 = '2'.repeat(32);
const T3 = '3'.repeat(32);
const LONG_ROUTE = '/r/' + 'x'.repeat(400);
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

function span(traceId: string, n: number, spanName: string, start: number, attributes: TraceSpan['attributes'] = {}): TraceSpan {
  return {
    traceId,
    spanId: n.toString(16).padStart(16, '0'),
    spanName,
    startTime: start,
    endTime: start + 50,
    attributes,
    status: 'OK',
  };
}

const spans: TraceSpan[] = [
  span(T1, 1, 'payment.charge', BASE + 2900, {
    'payment.outcome': 'declined',
    'card.number': '4111111111111111',
    'http.route': LONG_ROUTE,
  }),
  { ...span(T1, 2, '<script>alert(1)</script>', BASE + 2910, { 'db.statement': 'SELECT secret' }), parentSpanId: '0000000000000001' },
  span(T2, 3, 'GET /products/:id', BASE + 2000),
  span(T3, 4, 'GET /products/:id', BASE + 400, { 'http.route': '/products/:id' }),
];

const ERR_REASON =
  '4 of 5 "payment.charge" spans failed (80%) in a 30 s window covering span ends 1 to 2, above the 5% ceiling';

const plan: SeedPlan = {
  checks: [lat, err, seq],
  heldCheckIds: ['lat', 'err', 'seq'],
  spans,
  missingSpanKeys: [],
  steps: [
    { checkId: 'lat', evaluationTime: BASE + 500, status: 'violation', reason: 'not the evaluator format', evidence: [{ traceId: T3, spanId: '0000000000000004' }] },
    { checkId: 'lat', evaluationTime: BASE + 2000, status: 'pass', reason: '', evidence: [] },
    {
      checkId: 'err',
      evaluationTime: BASE + 3000,
      status: 'violation',
      reason: ERR_REASON,
      evidence: [
        { traceId: T1, spanId: '0000000000000001' },
        { traceId: T1, spanId: '0000000000000002' },
      ],
    },
  ],
};

function requirement(id: string, number: string, text: string): Requirement {
  return {
    id,
    metadata: { filePath: SPEC_FILE, lineNumber: 40, sourceText: text, requirementNumber: number },
  } as Requirement;
}

const load: SiteLoad = {
  compiled: {
    checks: [lat, err, seq],
    unobservable: [{ requirement: requirement('u', '7.1', 'THE shop SHALL feel pleasant'), reason: 'no observable response' }],
    unbound: [{ requirement: requirement('b', '7.2', 'WHEN a refund is issued THE shop SHALL log it'), missingBindings: ['refund'] }],
    errors: [],
  },
  counts: { checks: 3, unobservable: 1, unbound: 1, parseErrors: 2, compileErrors: 0 },
  files: [SPEC_FILE],
};

let dir: string;
let dbPath: string;
let seeded: SeededStore;
let logs: string[];

function labDeps(over: Partial<LabDeps> = {}): LabDeps {
  return {
    reader: seeded.store.reader,
    store: seeded.store,
    heldChecks: () => seeded.heldChecks,
    load,
    cwd: '/repo',
    publicDemo: false,
    faultMap: { 'payment-failure': { spec: 'demo-shop', criterion: '6.2' } },
    ...over,
  };
}

function deps(over: Partial<SiteViewsDeps> = {}): SiteViewsDeps {
  const base = labDeps(over);
  return {
    ...base,
    lab: () => buildLabSnapshot(base, NOW),
    links: {},
    log: { info: (m) => logs.push(m), error: (m) => logs.push(m) },
    ...over,
  };
}

function get(url: string, over: Partial<SiteViewsDeps> = {}): SiteResponse {
  return handleSiteRequest({ method: 'GET', url }, deps(over));
}

const body = (r: SiteResponse): any => JSON.parse(r.body);

/** A reader whose every call throws, as a failing store would. */
const throwingReader = new Proxy({} as HuntReader, {
  get: () => () => {
    throw new Error('disk I/O error');
  },
});

function rowCounts(): Record<string, number> {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map((t) => t.name);
    return Object.fromEntries(tables.map((t) => [t, Number((db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get() as { n: number }).n)]));
  } finally {
    db.close();
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'site-views-'));
  dbPath = join(dir, 'hunt.db');
  seeded = seedStore(plan, dbPath);
  seeded.store.recordSiteEvent('fault-on', BASE + 2500, { faultName: 'payment-failure' });
  logs = [];
});

afterEach(() => {
  seeded.store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('every endpoint', () => {
  const urls = [
    '/site-api/v1/lab',
    '/site-api/v1/requirements',
    '/site-api/v1/violations',
    '/site-api/v1/violations/2',
    `/site-api/v1/violations/2/traces/${T1}`,
    '/site-api/v1/config',
  ];

  it('answers Site_JSON with no-store and changes no row of the store (3.1, 3.3)', () => {
    const before = rowCounts();
    for (const url of urls) {
      const r = get(url);
      expect(r.status, url).toBe(200);
      expect(r.headers).toMatchObject({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      // Every string is an Evidence_Literal: printable ASCII with no < > & or backtick.
      expect(r.body, url).toMatch(/^[\x20-\x7e]*$/);
      expect(r.body, url).not.toMatch(/[<>&`]/);
    }
    for (const url of ['/site-api/v1/nope', '/site-api/v1/violations/abc', '/site-api/v1/violations/999']) get(url);
    expect(rowCounts()).toEqual(before);
  });

  it('answers 404 for unknown paths and 405 for other methods (3.6)', () => {
    for (const url of [
      '/site-api/v1/lab/x',
      '/site-api/v1/requirements/1',
      '/site-api/v1/config/',
      '/site-api/v1/violations/2/traces',
      `/site-api/v1/violations/2/traces/${T1}/x`,
      '/site-api/v1/checks',
      '/site-api/v2/lab',
    ]) {
      expect(get(url).status, url).toBe(404);
    }
    for (const url of urls) {
      const r = handleSiteRequest({ method: 'POST', url }, deps());
      expect(r.status).toBe(405);
      expect(r.headers.Allow).toBe('GET');
    }
  });

  it('answers 400 naming the parameter (3.6)', () => {
    const cases: [string, string][] = [
      ['/site-api/v1/lab?x=1', 'x'],
      ['/site-api/v1/requirements?spec=a', 'spec'],
      ['/site-api/v1/config?a=b', 'a'],
      ['/site-api/v1/violations?status=gone', 'status'],
      ['/site-api/v1/violations?limit=0', 'limit'],
      ['/site-api/v1/violations?limit=51', 'limit'],
      ['/site-api/v1/violations?since=1', 'since'],
      ['/site-api/v1/violations?cursor=%%%', 'cursor'],
      ['/site-api/v1/violations/abc', 'id'],
      ['/site-api/v1/violations/0', 'id'],
      ['/site-api/v1/violations/2?x=1', 'x'],
      ['/site-api/v1/violations/2/traces/XYZ', 'traceId'],
      [`/site-api/v1/violations/2/traces/${T1}?limit=501`, 'limit'],
    ];
    for (const [url, parameter] of cases) {
      const r = get(url);
      expect(r.status, url).toBe(400);
      expect(body(r).error.parameter, url).toBe(parameter);
    }
  });

  it('answers 503 "data unavailable" when the store fails, and logs the cause (3.9)', () => {
    const failing = { reader: throwingReader, store: { spansByEndTime: () => { throw new Error('disk I/O error'); } } };
    const failingLab = cachedLabSnapshot(labDeps(failing), () => NOW);
    for (const url of ['/site-api/v1/lab', '/site-api/v1/violations', '/site-api/v1/violations/2', `/site-api/v1/violations/2/traces/${T1}`]) {
      const r = get(url, { ...failing, lab: failingLab });
      expect(r.status, url).toBe(503);
      expect(body(r)).toEqual({ error: { message: 'data unavailable' } });
    }
    expect(logs.some((l) => l.includes('disk I/O error'))).toBe(true);
    // These two read only the Load_Summary and the config, so a failing store does not stop them.
    expect(get('/site-api/v1/requirements', failing).status).toBe(200);
    expect(get('/site-api/v1/config', failing).status).toBe(200);
  });

  it('caps every body at the response cap (3.12)', () => {
    expect(get('/site-api/v1/lab', { responseCap: 100 }).status).toBe(503);
    const cap = Buffer.byteLength(get('/site-api/v1/violations').body) - 1;
    const page = get('/site-api/v1/violations', { responseCap: cap });
    expect(page.status).toBe(200);
    expect(Buffer.byteLength(page.body)).toBeLessThanOrEqual(cap);
    expect(body(page).items).toHaveLength(1);
    expect(body(page).nextCursor).toBeTypeOf('string');
  });
});

describe('GET /site-api/v1/lab', () => {
  it('holds the specs, Lab_Counts, checks, events, Span_Indicator and Public_Demo flag (4.14)', () => {
    const lab = body(get('/site-api/v1/lab'));
    expect(lab.takenAt).toBe(NOW);
    expect(lab.specs).toEqual(['demo-shop']);
    expect(lab.counts).toEqual({
      requirements: 7,
      checks: 3,
      alive: 1,
      violated: 1,
      waiting: 1,
      unobservable: 1,
      unbound: 1,
      parseErrors: 2,
      compileErrors: 0,
    });
    expect(lab.checks.map((c: any) => [c.checkId, c.criterion, c.status])).toEqual([
      ['lat', '6.1', 'alive'],
      ['err', '6.2', 'violated'],
      ['seq', '6.3', 'waiting'],
    ]);
    const [latCard, errCard, seqCard] = lab.checks;
    expect(latCard.title).toBe('GET /products/:id within 2 seconds');
    expect(latCard.openViolationId).toBeUndefined();
    expect(errCard).toMatchObject({
      title: 'payment.charge failures below 5% over 30 seconds',
      spanName: 'payment.charge',
      specPath: SPEC_FILE,
      requirementText: 'THE shop SHALL do err',
      openViolationId: 2,
      openedAt: BASE + 3000,
      headline: '4 of 5 payment.charge calls failed in 30 s',
      threshold: { shape: 'error-rate', ceilingPercent: 5 },
    });
    expect(errCard.series).toHaveLength(60);
    expect(seqCard).toMatchObject({ title: 'order.placed then email.sent within 30 seconds', responseSpanName: 'email.sent' });
    expect(lab.events.map((e: any) => [e.kind, e.at])).toEqual([
      ['violation-opened', BASE + 3000],
      ['fault-on', BASE + 2500],
      ['violation-closed', BASE + 2000],
      ['violation-opened', BASE + 500],
    ]);
    expect(lab.events[0]).toMatchObject({ violationId: 2, specName: 'demo-shop', criterion: '6.2' });
    expect(lab.events[1]).toMatchObject({ faultName: 'payment-failure' });
    expect(lab.spanIndicator).toEqual({ receiving: true, lastSpanAt: BASE + 2960 });
    expect(lab.timeToOpen).toEqual([
      { faultName: 'payment-failure', spec: 'demo-shop', criterion: '6.2', sampleCount: 1, medianMs: 500, newestSampleCount: 1, newestMedianMs: 500 },
    ]);
    expect(lab.publicDemo).toBe(false);
  });

  it('says spans are not arriving when the last one is older than 30 s', () => {
    const lab = buildLabSnapshot(labDeps({ lastSpanTime: () => NOW - 30_001 }), NOW);
    expect(lab.spanIndicator).toEqual({ receiving: false, lastSpanAt: NOW - 30_001 });
  });

  it('serves one snapshot to two clients within the Snapshot_TTL and a new one after it (3.10)', () => {
    let clock = NOW;
    let builds = 0;
    const counting = new Proxy(seeded.store.reader, {
      get(target, name, receiver) {
        if (name === 'recentEvents') builds += 1;
        return Reflect.get(target, name, receiver);
      },
    });
    const lab = cachedLabSnapshot(labDeps({ reader: counting }), () => clock);
    const first = get('/site-api/v1/lab', { lab });
    clock = NOW + 499;
    const second = get('/site-api/v1/lab', { lab });
    expect(second.body).toBe(first.body);
    expect(builds).toBe(1);
    clock = NOW + 500;
    const third = get('/site-api/v1/lab', { lab });
    expect(builds).toBe(2);
    expect(body(third).takenAt).toBe(NOW + 500);
  });
});

describe('GET /site-api/v1/requirements', () => {
  it('lists unobservable requirements with their reason and unbound ones with their phrases', () => {
    const r = body(get('/site-api/v1/requirements'));
    expect(r.unobservable).toEqual([
      { specName: 'demo-shop', specPath: SPEC_FILE, criterion: '7.1', lineNumber: 40, requirementText: 'THE shop SHALL feel pleasant', reason: 'no observable response' },
    ]);
    expect(r.unbound[0]).toMatchObject({ criterion: '7.2', missingBindings: ['refund'] });
    expect(r.counts).toMatchObject({ checks: 3, parseErrors: 2 });
  });
});

describe('GET /site-api/v1/violations', () => {
  it('pages Violations in the Hunt_API order with headlines (3.11)', () => {
    const api = handleApiRequest(
      { method: 'GET', url: '/api/v1/violations', authorization: 'Bearer t' },
      { reader: seeded.store.reader, heldChecks: () => seeded.heldChecks, apiToken: 't', cwd: '/repo', log: { info() {}, error() {} } },
    );
    const site = body(get('/site-api/v1/violations'));
    expect(site.items.map((v: any) => v.violationId)).toEqual(JSON.parse(api.body).items.map((v: any) => v.violationId));
    expect(site.items.map((v: any) => v.violationId)).toEqual([2, 1]);
    expect(site.items[0].headline).toBe('4 of 5 payment.charge calls failed in 30 s');
    // A reason not in the evaluator's format is its own headline.
    expect(site.items[1].headline).toBe('not the evaluator format');

    const first = body(get('/site-api/v1/violations?limit=1'));
    expect(first.items.map((v: any) => v.violationId)).toEqual([2]);
    const next = body(get(`/site-api/v1/violations?limit=1&cursor=${first.nextCursor}`));
    expect(next.items.map((v: any) => v.violationId)).toEqual([1]);
    expect(next.nextCursor).toBeUndefined();
    expect(body(get('/site-api/v1/violations?status=open')).items.map((v: any) => v.violationId)).toEqual([2]);
    expect(get(`/site-api/v1/violations?status=open&cursor=${first.nextCursor}`).status).toBe(400);
  });
});

describe('GET /site-api/v1/violations/<id>', () => {
  it('returns the detail with only Allowed_Attributes and capped values (3.4, 3.5)', () => {
    const d = body(get('/site-api/v1/violations/2'));
    expect(d.violation).toMatchObject({ violationId: 2, criterion: '6.2' });
    expect(d.headline).toBe('4 of 5 payment.charge calls failed in 30 s');
    expect(d.evidenceTraceIds).toEqual([T1]);
    const charge = d.evidenceSpans.find((s: any) => s.spanName === 'payment.charge');
    const keys = charge.attributes.map((a: any) => a.key);
    expect(keys).toEqual(['http.route', 'payment.outcome']);
    expect(charge.attributes[0].value).toEqual({ truncated: true, value: LONG_ROUTE.slice(0, VALUE_CAP), originalLength: LONG_ROUTE.length });
    expect(JSON.stringify(d)).not.toContain('4111111111111111');
  });

  it('answers 404 for a Violation not in the store (3.7)', () => {
    const r = get('/site-api/v1/violations/999');
    expect(r.status).toBe(404);
    expect(get('/site-api/v1/violations/999/traces/' + T1).status).toBe(404);
  });
});

describe('GET /site-api/v1/violations/<id>/traces/<traceId>', () => {
  it('serves an evidence trace with the Violation check allow-list', () => {
    const r = get(`/site-api/v1/violations/2/traces/${T1}`);
    expect(r.status).toBe(200);
    const page = body(r);
    expect(page.violationId).toBe(2);
    expect(page.traceId).toBe(T1);
    expect(page.items.map((s: any) => s.spanName)).toEqual(['payment.charge', '<script>alert(1)</script>']);
    for (const item of page.items) {
      for (const a of item.attributes) expect(['http.route', 'payment.outcome', 'http.response.status_code']).toContain(a.key);
    }
    expect(r.body).not.toContain('SELECT secret');
    expect(r.body).not.toContain('<script>');

    const one = body(get(`/site-api/v1/violations/2/traces/${T1}?limit=1`));
    expect(one.items).toHaveLength(1);
    const rest = body(get(`/site-api/v1/violations/2/traces/${T1}?limit=1&cursor=${one.nextCursor}`));
    expect(rest.items.map((s: any) => s.spanId)).toEqual(['0000000000000002']);
  });

  it('refuses a trace that is not evidence of that Violation (3.8)', () => {
    // T2 is stored but is nobody's evidence; T3 is evidence of Violation 1, not 2.
    expect(get(`/site-api/v1/violations/2/traces/${T2}`).status).toBe(404);
    expect(get(`/site-api/v1/violations/2/traces/${T3}`).status).toBe(404);
    expect(get(`/site-api/v1/violations/1/traces/${T3}`).status).toBe(200);
  });
});

describe('GET /site-api/v1/config', () => {
  it('returns the Site_Links that are set and the Public_Demo flag (20.1)', () => {
    expect(body(get('/site-api/v1/config'))).toEqual({ publicDemo: false });
    const links = { githubUrl: 'https://example.org/repo', videoUrl: 'https://example.org/video' };
    expect(body(get('/site-api/v1/config', { publicDemo: true, links }))).toEqual({ publicDemo: true, ...links });
  });
});

describe('createSiteViewsListener', () => {
  let server: Server;
  afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it('serves the views through the Site listener and ignores Authorization (2.2)', async () => {
    server = createServer(
      createSiteListener({ assetsDir: join(dir, 'missing-assets'), log: { info() {}, error() {} }, views: createSiteViewsListener(deps()) }),
    );
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/site-api/v1/violations/2`;
    const plain = await fetch(url);
    const withAuth = await fetch(url, { headers: { Authorization: 'Bearer anything' } });
    expect(plain.status).toBe(200);
    expect(plain.headers.get('cache-control')).toBe('no-store');
    expect(plain.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(await withAuth.text()).toBe(await plain.text());
  });
});
