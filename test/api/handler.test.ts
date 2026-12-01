import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { tokenMatches } from '../../src/api/auth.js';
import { createApiListener, createHuntListener } from '../../src/api/http.js';
import type { ApiDeps } from '../../src/api/handler.js';
import type { CompiledCheck, LatencyCheck, SequenceCheck } from '../../src/checks/types.js';
import type { TraceSpan } from '../../src/evaluator/types.js';
import { readConfig } from '../../src/hunt-server.js';
import { encodeSpans } from '../../src/otlp/encoder.js';
import { createReceiver } from '../../src/otlp/receiver.js';
import type { HuntReader } from '../../src/store/reader.js';
import { openHuntStore, type HuntStore } from '../../src/store/store.js';
import { SITE_CSP } from '../../src/site/headers.js';
import { createSiteListener } from '../../src/site/listener.js';

const API_TOKEN = 'http-test-api-token-7f2a';
const INGEST_TOKEN = 'http-test-ingest-token-91c3';
const CWD = '/repo';
const T1 = 'c'.repeat(32);

function latency(id: string, criterion: string): LatencyCheck {
  return {
    type: 'latency',
    id,
    threshold: { value: 2, unit: 'seconds', rawText: '2 seconds' },
    spanBinding: { spanName: 'GET /products/:id' },
    metadata: {
      requirementId: id,
      requirementText: `THE shop SHALL respond within 2 seconds (${id})`,
      filePath: '/repo/.kiro/specs/demo-shop/requirements.md',
      lineNumber: 12,
      criterionNumber: criterion,
    },
  };
}

const sequence: SequenceCheck = {
  type: 'sequence',
  id: 'req-seq',
  triggerEvent: { spanName: 'order.placed', correlationAttribute: 'order.id' },
  responseEvent: { spanName: 'email.sent', correlationAttribute: 'order.id' },
  timeWindow: { value: 30, unit: 's', rawText: '30 seconds' },
  metadata: {
    requirementId: 'req-seq',
    requirementText: 'WHEN an order is placed THE shop SHALL send an email within 30 seconds',
    filePath: '/repo/.kiro/specs/demo-shop/requirements.md',
    criterionNumber: '6.3',
  },
};

function span(i: number, attributes: TraceSpan['attributes'] = {}): TraceSpan {
  return {
    traceId: T1,
    spanId: i.toString(16).padStart(16, '0'),
    spanName: 'order.placed',
    startTime: 1000 + i,
    endTime: 1010 + i,
    status: 'OK',
    attributes,
  };
}

interface Hunt {
  url: string;
  store: HuntStore;
  logs: string[];
}

const servers: Server[] = [];
const stores: HuntStore[] = [];

afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  for (const s of stores.splice(0)) s.close();
});

interface HuntOptions {
  apiToken?: string;
  ingestToken?: string;
  held?: CompiledCheck[];
  reader?: HuntReader;
  /** Mounts the Site part over this folder, as the hunt server does when the Site_Flag is `1`. */
  siteAssetsDir?: string;
}

/** The receiver and the API on one http.Server, mounted as startHuntServer mounts them, with one capturing logger. */
async function startHunt(options: HuntOptions = {}): Promise<Hunt> {
  const store = openHuntStore(':memory:');
  stores.push(store);
  const logs: string[] = [];
  const log = { info: (m: string) => logs.push(m), error: (m: string) => logs.push(m) };
  const held = options.held ?? [];
  const apiDeps: ApiDeps = { reader: options.reader ?? store.reader, heldChecks: () => held, cwd: CWD, log };
  if (options.apiToken !== undefined) apiDeps.apiToken = options.apiToken;
  const listener = createHuntListener({
    receiver: createReceiver({
      store,
      onStored: () => {},
      log,
      ...(options.ingestToken !== undefined && { ingestToken: options.ingestToken }),
    }),
    api: createApiListener(apiDeps),
    ...(options.siteAssetsDir !== undefined && {
      site: createSiteListener({ assetsDir: options.siteAssetsDir, log }),
    }),
  });
  const server = createServer(listener);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, store, logs };
}

function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function postTraces(url: string, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${url}/v1/traces`, {
    method: 'POST',
    body: encodeSpans([span(1)], 'json'),
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function getApi(url: string, path: string, headers: Record<string, string> = bearer(API_TOKEN)): Promise<Response> {
  return fetch(`${url}${path}`, { headers });
}

function body(res: Response): Promise<any> {
  return res.json();
}

/** A reader whose every call throws, as a failing store would. */
const throwingReader = new Proxy({} as HuntReader, {
  get: () => () => {
    throw new Error('database is locked');
  },
});

function expectNoSecrets(lines: string[]): void {
  for (const line of lines) {
    expect(line).not.toContain(API_TOKEN);
    expect(line).not.toContain(INGEST_TOKEN);
    expect(line.toLowerCase()).not.toContain('bearer');
    expect(line.toLowerCase()).not.toContain('authorization');
  }
}

describe('Hunt_API over HTTP', () => {
  it('serves the receiver and the API on one port (4.1)', async () => {
    const hunt = await startHunt({ apiToken: API_TOKEN });
    expect((await postTraces(hunt.url)).status).toBe(200);
    const res = await getApi(hunt.url, `/api/v1/traces/${T1}`);
    expect(res.status).toBe(200);
    const page = await body(res);
    expect(page.items.map((s: { spanId: string }) => s.spanId)).toEqual([span(1).spanId]);
  });

  it('answers 405 with Allow: GET for other methods under /api/v1/ (4.3)', async () => {
    const hunt = await startHunt({ apiToken: API_TOKEN });
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      const res = await fetch(`${hunt.url}/api/v1/checks`, { method, headers: bearer(API_TOKEN) });
      expect(res.status, method).toBe(405);
      expect(res.headers.get('allow'), method).toBe('GET');
    }
  });

  it('sends a JSON body with content type application/json on every answer (4.5)', async () => {
    const hunt = await startHunt({ apiToken: API_TOKEN, held: [sequence] });
    const disabled = await startHunt({});
    const failing = await startHunt({ apiToken: API_TOKEN, reader: throwingReader, held: [sequence] });
    const answers = await Promise.all([
      getApi(hunt.url, '/api/v1/checks'),
      getApi(hunt.url, '/api/v1/violations'),
      getApi(hunt.url, '/api/v1/violations/7'),
      getApi(hunt.url, `/api/v1/traces/${T1}`),
      getApi(hunt.url, '/api/v1/traces/XYZ'),
      getApi(hunt.url, '/api/v1/checks?limit=0'),
      getApi(hunt.url, '/api/v1/nope'),
      getApi(hunt.url, '/api/v1/checks', {}),
      fetch(`${hunt.url}/api/v1/checks`, { method: 'POST', headers: bearer(API_TOKEN) }),
      getApi(disabled.url, '/api/v1/checks'),
      getApi(failing.url, '/api/v1/checks'),
    ]);
    expect(answers.map((r) => r.status)).toEqual([200, 200, 404, 404, 400, 400, 404, 401, 405, 503, 503]);
    for (const res of answers) {
      expect(res.headers.get('content-type')).toBe('application/json');
      const text = await res.text();
      expect(() => JSON.parse(text)).not.toThrow();
    }
  });

  it('answers 503 when the store fails and logs the error without the Authorization header (4.8)', async () => {
    const hunt = await startHunt({ apiToken: API_TOKEN, reader: throwingReader, held: [sequence] });
    const res = await getApi(hunt.url, '/api/v1/violations?status=open');
    expect(res.status).toBe(503);
    expect((await body(res)).error.message).toBe('the Hunt store could not answer');
    expect(hunt.logs).toHaveLength(1);
    expect(hunt.logs[0]).toContain('503 GET /api/v1/violations');
    expect(hunt.logs[0]).toContain('database is locked');
    expect(hunt.logs[0]).not.toContain('status=open');
    expectNoSecrets(hunt.logs);
  });

  it('accepts the Ingest_Token only on /v1/traces and the API_Token only under /api/v1/ (5.5)', async () => {
    const hunt = await startHunt({ apiToken: API_TOKEN, ingestToken: INGEST_TOKEN });
    expect((await postTraces(hunt.url, bearer(INGEST_TOKEN))).status).toBe(200);
    expect((await postTraces(hunt.url, bearer(API_TOKEN))).status).toBe(401);
    expect((await postTraces(hunt.url)).status).toBe(401);
    expect((await getApi(hunt.url, '/api/v1/checks', bearer(API_TOKEN))).status).toBe(200);
    expect((await getApi(hunt.url, '/api/v1/checks', bearer(INGEST_TOKEN))).status).toBe(401);
    expect((await getApi(hunt.url, '/api/v1/checks', {})).status).toBe(401);
  });

  it('treats an empty SPECHUNTER_API_TOKEN as unset, so the API stays disabled (5.3)', async () => {
    const config = readConfig({ SPECHUNTER_BINDINGS_FILE: 'bindings.json', SPECHUNTER_API_TOKEN: '' });
    if ('type' in config) throw new Error(config.message);
    expect(config).not.toHaveProperty('apiToken');
    const hunt = await startHunt(config.apiToken === undefined ? {} : { apiToken: config.apiToken });
    for (const headers of [{}, { authorization: 'Bearer ' }, { authorization: 'Bearer' }] as Record<string, string>[]) {
      const res = await getApi(hunt.url, '/api/v1/checks', headers);
      expect(res.status).toBe(503);
      expect((await body(res)).error.message).toContain('SPECHUNTER_API_TOKEN is not set');
    }
  });

  it('tokenMatches rejects headers of every other length without throwing (5.4)', () => {
    const exact = `Bearer ${API_TOKEN}`;
    expect(tokenMatches(exact, API_TOKEN)).toBe(true);
    for (const header of [undefined, '', 'B', exact.slice(0, -1), `${exact}0`, `${exact}${'x'.repeat(4096)}`]) {
      expect(() => tokenMatches(header, API_TOKEN)).not.toThrow();
      expect(tokenMatches(header, API_TOKEN)).toBe(false);
    }
  });

  it('logs no token and no Authorization header across 401, 503 and 200 answers (5.6)', async () => {
    const hunt = await startHunt({ apiToken: API_TOKEN, ingestToken: INGEST_TOKEN });
    const failing = await startHunt({ apiToken: API_TOKEN, ingestToken: INGEST_TOKEN, reader: throwingReader, held: [sequence] });
    const disabled = await startHunt({ ingestToken: INGEST_TOKEN });
    const statuses = [
      (await getApi(hunt.url, '/api/v1/checks', bearer(`${API_TOKEN}x`))).status,
      (await getApi(hunt.url, '/api/v1/checks', bearer(INGEST_TOKEN))).status,
      (await postTraces(hunt.url, bearer(API_TOKEN))).status,
      (await getApi(failing.url, '/api/v1/checks')).status,
      (await getApi(disabled.url, '/api/v1/checks')).status,
      (await getApi(hunt.url, '/api/v1/checks')).status,
      (await postTraces(hunt.url, bearer(INGEST_TOKEN))).status,
    ];
    expect(statuses).toEqual([401, 401, 401, 503, 503, 200, 200]);
    const lines = [...hunt.logs, ...failing.logs, ...disabled.logs];
    expect(lines.length).toBeGreaterThanOrEqual(5);
    expectNoSecrets(lines);
  });

  it('returns the item fields of each endpoint (6.1, 7.1, 8.1)', async () => {
    const checks = [latency('req-1', '6.1'), sequence];
    const hunt = await startHunt({ apiToken: API_TOKEN, held: checks });
    hunt.store.saveChecks(checks);
    hunt.store.insertSpans([span(1, { 'order.id': 'o-1', 'card.number': '4000' })]);
    const violationId = hunt.store.applyEvaluation('req-seq', 5000, 'violation', {
      kind: 'open',
      reason: 'no email.sent for order.placed',
      traceIds: [T1],
      spanKeys: [
        { traceId: T1, spanId: span(1).spanId },
        { traceId: T1, spanId: 'f'.repeat(16) },
      ],
    }).openedViolationId!;
    hunt.store.applyEvaluation('req-1', 4000, 'pass', { kind: 'none' });

    const checkItems = (await body(await getApi(hunt.url, '/api/v1/checks'))).items;
    expect(checkItems).toEqual([
      {
        checkId: 'req-1',
        shape: 'latency',
        specName: 'demo-shop',
        specPath: '.kiro/specs/demo-shop/requirements.md',
        criterion: '6.1',
        requirementText: 'THE shop SHALL respond within 2 seconds (req-1)',
        status: 'pass',
        evaluatedAt: 4000,
      },
      {
        checkId: 'req-seq',
        shape: 'sequence',
        specName: 'demo-shop',
        specPath: '.kiro/specs/demo-shop/requirements.md',
        criterion: '6.3',
        requirementText: 'WHEN an order is placed THE shop SHALL send an email within 30 seconds',
        status: 'violation',
        evaluatedAt: 5000,
        openViolationId: violationId,
      },
    ]);

    const violationItem = {
      violationId,
      checkId: 'req-seq',
      specName: 'demo-shop',
      criterion: '6.3',
      openedAt: 5000,
      reason: 'no email.sent for order.placed',
      evidenceTraceCount: 1,
      evidenceSpanCount: 2,
    };
    const violations = (await body(await getApi(hunt.url, '/api/v1/violations'))).items;
    expect(violations).toEqual([violationItem]);

    const detail = await body(await getApi(hunt.url, `/api/v1/violations/${violationId}`));
    expect(detail.violation).toEqual(violationItem);
    expect(detail.check).toMatchObject({
      checkId: 'req-seq',
      shape: 'sequence',
      specPath: '.kiro/specs/demo-shop/requirements.md',
      requirementText: 'WHEN an order is placed THE shop SHALL send an email within 30 seconds',
      held: true,
      threshold: { shape: 'sequence', windowMs: 30_000, correlationAttribute: 'order.id', text: '30 seconds' },
    });
    expect(detail.evidenceTraceIds).toEqual([T1]);
    expect(detail.evidenceSpans).toEqual([
      {
        traceId: T1,
        spanId: span(1).spanId,
        spanName: 'order.placed',
        startTime: 1001,
        endTime: 1011,
        durationMs: 10,
        status: 'OK',
        attributes: [{ key: 'order.id', value: 'o-1' }],
      },
    ]);
    expect(detail.evidenceSpanTotal).toBe(2);
    expect(detail.missingSpanKeys).toEqual([{ traceId: T1, spanId: 'f'.repeat(16) }]);
  });

  it('describes a Violation whose check is no longer held from the checks table (7.8)', async () => {
    const retired = latency('req-old', '2.4');
    const hunt = await startHunt({ apiToken: API_TOKEN, held: [sequence] });
    hunt.store.saveChecks([retired, sequence]);
    const violationId = hunt.store.applyEvaluation('req-old', 3000, 'violation', {
      kind: 'open',
      reason: 'slow GET /products/:id',
      traceIds: [],
      spanKeys: [],
    }).openedViolationId!;

    const checkIds = (await body(await getApi(hunt.url, '/api/v1/checks'))).items.map((i: { checkId: string }) => i.checkId);
    expect(checkIds).toEqual(['req-seq']);

    const list = (await body(await getApi(hunt.url, '/api/v1/violations?criterion=2.4'))).items;
    expect(list).toEqual([
      {
        violationId,
        checkId: 'req-old',
        specName: 'demo-shop',
        criterion: '2.4',
        openedAt: 3000,
        reason: 'slow GET /products/:id',
        evidenceTraceCount: 0,
        evidenceSpanCount: 0,
      },
    ]);

    const detail = await body(await getApi(hunt.url, `/api/v1/violations/${violationId}`));
    expect(detail.check).toMatchObject({
      checkId: 'req-old',
      held: false,
      shape: 'latency',
      specName: 'demo-shop',
      criterion: '2.4',
      requirementText: 'THE shop SHALL respond within 2 seconds (req-old)',
      threshold: { shape: 'latency', maxMs: 2000, text: '2 seconds' },
      lineNumber: 12,
    });
  });
});

const SITE_PATHS = [
  '/',
  '/lab',
  '/autopsy',
  '/autopsy/1',
  '/judges',
  '/docs',
  '/docs/sending-traces',
  '/assets/app.js',
  '/site-api/v1/lab',
  '/site-api/v1/config',
];

function expectSiteHeaders(res: Response, label: string): void {
  expect(res.headers.get('content-security-policy'), label).toBe(SITE_CSP);
  expect(res.headers.get('x-content-type-options'), label).toBe('nosniff');
  expect(res.headers.get('referrer-policy'), label).toBe('no-referrer');
}

describe('Site routing on the shared listener', () => {
  let assetsRoot: string;

  beforeAll(() => {
    assetsRoot = mkdtempSync(join(tmpdir(), 'spechunter-site-routing-'));
    mkdirSync(join(assetsRoot, 'assets'));
    writeFileSync(join(assetsRoot, 'lab.html'), '<h1>lab</h1>');
    writeFileSync(join(assetsRoot, 'assets', 'app.js'), 'export {};');
  });

  afterAll(() => rmSync(assetsRoot, { recursive: true, force: true }));

  it('answers 404 on every Site path when the Site part is absent (1.2)', async () => {
    const hunt = await startHunt({ apiToken: API_TOKEN });
    for (const path of SITE_PATHS) {
      const res = await fetch(`${hunt.url}${path}`);
      expect(res.status, path).toBe(404);
      expect(await res.json()).toEqual({ error: { message: 'not found' } });
      expect(res.headers.get('content-security-policy'), path).toBeNull();
    }
  });

  it('logs npm run build:site and answers 503 for pages while traces and the API still work (1.3, 1.9)', async () => {
    const hunt = await startHunt({ apiToken: API_TOKEN, siteAssetsDir: join(assetsRoot, 'missing') });
    expect(hunt.logs.some((line) => line.includes('npm run build:site'))).toBe(true);
    for (const path of ['/', '/lab', '/autopsy/1', '/judges', '/docs']) {
      expect((await fetch(`${hunt.url}${path}`)).status, path).toBe(503);
    }
    expect((await postTraces(hunt.url)).status).toBe(200);
    expect((await getApi(hunt.url, '/api/v1/checks')).status).toBe(200);
    expect((await getApi(hunt.url, '/api/v1/checks', {})).status).toBe(401);
  });

  it('serves the Site with its headers on every answer and leaves the Hunt_API unchanged (1.1, 1.4, 1.7, 1.9)', async () => {
    const hunt = await startHunt({ apiToken: API_TOKEN, siteAssetsDir: assetsRoot });
    const answers: [string, RequestInit, number][] = [
      ['/lab', {}, 200],
      ['/assets/app.js', {}, 200],
      ['/assets/app.js', { method: 'HEAD' }, 200],
      ['/lab', { method: 'POST' }, 405],
      ['/judges', {}, 503],
      ['/nope', {}, 404],
      ['/v1/metrics', { method: 'POST' }, 404],
      ['/assets/%2e%2e/%2e%2e/etc/passwd', {}, 404],
      ['/site-api/v1/lab', {}, 404],
    ];
    for (const [path, init, status] of answers) {
      const res = await fetch(`${hunt.url}${path}`, init);
      const label = `${init.method ?? 'GET'} ${path}`;
      expect(res.status, label).toBe(status);
      expectSiteHeaders(res, label);
    }
    expect(await (await fetch(`${hunt.url}/lab`)).text()).toBe('<h1>lab</h1>');

    const api = await getApi(hunt.url, '/api/v1/checks');
    expect(api.status).toBe(200);
    expect(api.headers.get('content-security-policy')).toBeNull();
    expect((await getApi(hunt.url, '/api/v1/checks', {})).status).toBe(401);
    expect((await getApi(hunt.url, '/api/v1/checks', bearer(INGEST_TOKEN))).status).toBe(401);
    expect((await postTraces(hunt.url)).status).toBe(200);
  });
});
