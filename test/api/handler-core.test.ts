import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { encodeCursor } from '../../src/api/cursor.js';
import { tokenMatches } from '../../src/api/auth.js';
import { handleApiRequest, type ApiDeps, type ApiResponse } from '../../src/api/handler.js';
import type { CompiledCheck, LatencyCheck, SequenceCheck } from '../../src/checks/types.js';
import type { TraceSpan } from '../../src/evaluator/types.js';
import type { HuntReader } from '../../src/store/reader.js';
import { openHuntStore, type HuntStore } from '../../src/store/store.js';

const TOKEN = 'secret-token-123';
const AUTH = `Bearer ${TOKEN}`;
const CWD = '/repo';
const T1 = 'a'.repeat(32);
const T2 = 'b'.repeat(32);

function latency(id: string, spec: string, criterion: string | undefined): LatencyCheck {
  return {
    type: 'latency',
    id,
    threshold: { value: 2, unit: 'seconds', rawText: '2 seconds' },
    spanBinding: { spanName: 'GET /products/:id' },
    metadata: {
      requirementId: id,
      requirementText: `THE shop SHALL respond within 2 seconds (${id})`,
      filePath: `/repo/.kiro/specs/${spec}/requirements.md`,
      ...(criterion !== undefined && { criterionNumber: criterion }),
    },
  };
}

const sequence: SequenceCheck = {
  type: 'sequence',
  id: 'req-seq',
  triggerEvent: { spanName: 'order.placed', correlationAttribute: 'order.id' },
  responseEvent: { spanName: 'email.sent', correlationAttribute: 'order.id' },
  timeWindow: { value: 30, unit: 's', rawText: '30 seconds' },
  metadata: { requirementId: 'r', requirementText: 'WHEN an order is placed THE shop SHALL email', filePath: '/repo/.kiro/specs/demo-shop/requirements.md', criterionNumber: '6.3' },
};

function span(traceId: string, i: number, attributes: TraceSpan['attributes'] = {}): TraceSpan {
  return {
    traceId,
    spanId: i.toString(16).padStart(16, '0'),
    spanName: 'order.placed',
    startTime: 1000 + i,
    endTime: 1010 + i,
    attributes,
  };
}

interface Captured {
  info: string[];
  error: string[];
}

let store: HuntStore;
let held: CompiledCheck[];
let logs: Captured;

function deps(over: Partial<ApiDeps> = {}): ApiDeps {
  return {
    reader: store.reader,
    heldChecks: () => held,
    apiToken: TOKEN,
    cwd: CWD,
    log: { info: (m) => logs.info.push(m), error: (m) => logs.error.push(m) },
    ...over,
  };
}

/** A GET; pass `null` to send no Authorization header. */
function get(url: string, over: Partial<ApiDeps> = {}, authorization: string | null = AUTH): ApiResponse {
  return handleApiRequest({ method: 'GET', url, ...(authorization !== null && { authorization }) }, deps(over));
}

function body(response: ApiResponse): any {
  return JSON.parse(response.body);
}

function open(checkId: string, time: number, traceIds: string[] = [], spanKeys: { traceId: string; spanId: string }[] = []): number {
  return store.applyEvaluation(checkId, time, 'violation', { kind: 'open', reason: `slow ${checkId}`, traceIds, spanKeys }).openedViolationId!;
}

function close(checkId: string, violationId: number, time: number): void {
  store.applyEvaluation(checkId, time, 'pass', { kind: 'close', violationId });
}

/** A reader that records every call and throws, to show a request read nothing. */
function recordingReader(calls: string[]): HuntReader {
  return new Proxy({} as HuntReader, {
    get: (_t, name) => () => {
      calls.push(String(name));
      throw new Error('reader used');
    },
  });
}

beforeEach(() => {
  store = openHuntStore(':memory:');
  held = [latency('req-1', 'demo-shop', '6.10'), latency('req-2', 'demo-shop', '6.9'), latency('req-3', 'billing', '1.1'), sequence];
  store.saveChecks(held);
  logs = { info: [], error: [] };
});
afterEach(() => store.close());

describe('tokenMatches', () => {
  it('accepts exactly Bearer <token>', () => {
    expect(tokenMatches(AUTH, TOKEN)).toBe(true);
    for (const header of [undefined, '', TOKEN, `bearer ${TOKEN}`, `${AUTH} `, `Bearer ${TOKEN}x`, 'Bearer secret', `Basic ${TOKEN}`]) {
      expect(tokenMatches(header, TOKEN)).toBe(false);
    }
    // Lone surrogates and U+FFFD share a UTF-8 encoding; they must still differ.
    expect(tokenMatches('Bearer \uFFFD', '\uD800')).toBe(false);
    expect(tokenMatches('Bearer \uDBFF', '\uD800')).toBe(false);
    expect(tokenMatches('Bearer \uD800', '\uD800')).toBe(true);
  });
});

describe('authentication and request checks', () => {
  it('answers 503 without an API token and reads nothing (5.2)', () => {
    const calls: string[] = [];
    const response = get('/api/v1/checks', { apiToken: undefined, reader: recordingReader(calls) });
    expect(response.status).toBe(503);
    expect(body(response).error.message).toContain('SPECHUNTER_API_TOKEN is not set');
    expect(calls).toEqual([]);
  });

  it('answers 401 for a missing or wrong token and reads nothing (5.1)', () => {
    const calls: string[] = [];
    for (const authorization of [null, 'Bearer wrong', `Bearer ${TOKEN} `]) {
      expect(get('/api/v1/violations/1', { reader: recordingReader(calls) }, authorization).status).toBe(401);
    }
    // Authentication comes before the method and route checks.
    expect(handleApiRequest({ method: 'POST', url: '/api/v1/nope' }, deps()).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it('answers 405 with Allow: GET for other methods (4.3)', () => {
    const response = handleApiRequest({ method: 'DELETE', url: '/api/v1/checks', authorization: AUTH }, deps());
    expect(response.status).toBe(405);
    expect(response.headers.Allow).toBe('GET');
  });

  it('answers 404 for an unknown route', () => {
    for (const url of ['/api/v1', '/api/v1/', '/api/v1/checks/', '/api/v1/Checks', '/api/v1/violations/1/x']) {
      expect(get(url).status, url).toBe(404);
    }
  });

  it('answers 400 naming the parameter (4.6, 4.12, 8.5)', () => {
    const cases: [string, string][] = [
      ['/api/v1/checks?foo=1', 'foo'],
      ['/api/v1/checks?limit=0', 'limit'],
      ['/api/v1/checks?limit=201', 'limit'],
      ['/api/v1/checks?limit=1.5', 'limit'],
      ['/api/v1/checks?limit=1&limit=2', 'limit'],
      ['/api/v1/checks?criterion=6.', 'criterion'],
      ['/api/v1/checks?cursor=abc', 'cursor'],
      ['/api/v1/violations?status=OPEN', 'status'],
      ['/api/v1/violations?since=-1', 'since'],
      ['/api/v1/violations?spec=', 'spec'],
      ['/api/v1/violations/0', 'id'],
      ['/api/v1/violations/abc', 'id'],
      ['/api/v1/violations/1?limit=5', 'limit'],
      ['/api/v1/traces/ABC', 'traceId'],
      [`/api/v1/traces/${T1}?limit=501`, 'limit'],
    ];
    for (const [url, parameter] of cases) {
      const response = get(url);
      expect(response.status, url).toBe(400);
      expect(body(response).error.parameter, url).toBe(parameter);
    }
    expect(get(`/api/v1/traces/${T1}?limit=500`).status).not.toBe(400);
  });

  it('rejects a cursor issued for another endpoint or other filters (4.15)', () => {
    const checksCursor = encodeCursor({ v: 1, e: 'checks', f: { spec: 'demo-shop' }, k: { spec: 'demo-shop', crit: '6.9', id: 'req-2' } });
    expect(body(get(`/api/v1/checks?cursor=${checksCursor}`)).error.parameter).toBe('cursor');
    expect(body(get(`/api/v1/violations?cursor=${checksCursor}`)).error.parameter).toBe('cursor');
    expect(get(`/api/v1/checks?spec=demo-shop&cursor=${checksCursor}`).status).toBe(200);
    const traceCursor = encodeCursor({ v: 1, e: 'trace', t: T1, k: { startTime: 1, spanId: '0'.repeat(16) } });
    expect(body(get(`/api/v1/traces/${T2}?cursor=${traceCursor}`)).error.parameter).toBe('cursor');
  });

  it('answers 404 for a missing violation or trace (4.7)', () => {
    expect(get('/api/v1/violations/99').status).toBe(404);
    expect(get(`/api/v1/traces/${T1}`).status).toBe(404);
  });

  it('answers 503 when the reader throws, logging status, method and path only (4.8, 5.6)', () => {
    const response = get('/api/v1/checks?spec=demo-shop', { reader: recordingReader([]) });
    expect(response.status).toBe(503);
    expect(logs.error).toHaveLength(1);
    expect(logs.error[0]).toContain('503 GET /api/v1/checks');
    expect(logs.error[0]).not.toContain('spec=');
  });

  it('logs one line per failure and never the token or header (5.6)', () => {
    get('/api/v1/checks', {}, 'Bearer wrong-value');
    get('/api/v1/checks?limit=0');
    get('/api/v1/checks');
    handleApiRequest({ method: 'GET', url: '/api/v1/checks', authorization: AUTH }, deps({ apiToken: undefined }));
    const lines = [...logs.info, ...logs.error];
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      expect(line).not.toContain(TOKEN);
      expect(line).not.toContain('wrong-value');
      expect(line).not.toContain('Bearer');
    }
  });

  it('sends JSON on every answer (4.5)', () => {
    const responses = [
      get('/api/v1/checks'),
      get('/api/v1/checks', {}, null),
      get('/api/v1/nope'),
      get('/api/v1/checks?limit=x'),
      get('/api/v1/checks', { apiToken: undefined }),
      handleApiRequest({ method: 'PUT', url: '/api/v1/checks', authorization: AUTH }, deps()),
    ];
    for (const response of responses) {
      expect(response.headers['Content-Type']).toBe('application/json');
      expect(() => JSON.parse(response.body)).not.toThrow();
    }
  });
});

describe('GET /api/v1/checks', () => {
  it('lists Held_Checks in order with status and open violation (6.1, 6.4)', () => {
    const id = open('req-2', 5000);
    const items = body(get('/api/v1/checks')).items;
    expect(items.map((i: any) => i.checkId)).toEqual(['req-3', 'req-seq', 'req-2', 'req-1']);
    expect(items[2]).toEqual({
      checkId: 'req-2',
      shape: 'latency',
      specName: 'demo-shop',
      specPath: '.kiro/specs/demo-shop/requirements.md',
      criterion: '6.9',
      requirementText: 'THE shop SHALL respond within 2 seconds (req-2)',
      status: 'violation',
      evaluatedAt: 5000,
      openViolationId: id,
    });
    expect(items[0].status).toBe('none');
  });

  it('filters by spec and criterion (6.2, 6.3)', () => {
    expect(body(get('/api/v1/checks?spec=demo-shop')).items.map((i: any) => i.checkId)).toEqual(['req-seq', 'req-2', 'req-1']);
    expect(body(get('/api/v1/checks?criterion=6.10')).items.map((i: any) => i.checkId)).toEqual(['req-1']);
    expect(body(get('/api/v1/checks?spec=billing&criterion=6.10')).items).toEqual([]);
  });

  it('pages with nextCursor and leaves it out of the last page (4.11, 4.13, 4.14)', () => {
    const first = body(get('/api/v1/checks?limit=3'));
    expect(first.items).toHaveLength(3);
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = body(get(`/api/v1/checks?limit=3&cursor=${first.nextCursor}`));
    expect(second.items.map((i: any) => i.checkId)).toEqual(['req-1']);
    expect(second).not.toHaveProperty('nextCursor');
  });

  it('returns at most Page_Limit items when limit is unset (4.9)', () => {
    held = Array.from({ length: 60 }, (_, i) => latency(`req-${String(i).padStart(2, '0')}`, 'demo-shop', `1.${i}`));
    const page = body(get('/api/v1/checks'));
    expect(page.items).toHaveLength(50);
    expect(page.nextCursor).toBeDefined();
    expect(body(get('/api/v1/checks?limit=200')).items).toHaveLength(60);
  });
});

describe('GET /api/v1/violations', () => {
  let ids: { a: number; b: number; c: number };

  beforeEach(() => {
    const a = open('req-1', 1000);
    close('req-1', a, 2000);
    const b = open('req-2', 3000);
    const c = open('gone', 3000);
    ids = { a, b, c };
  });

  it('lists violations newest first, then by id (7.1, 7.7)', () => {
    const items = body(get('/api/v1/violations')).items;
    expect(items.map((i: any) => i.violationId)).toEqual([ids.c, ids.b, ids.a]);
    expect(items[2]).toEqual({
      violationId: ids.a,
      checkId: 'req-1',
      specName: 'demo-shop',
      criterion: '6.10',
      openedAt: 1000,
      closedAt: 2000,
      reason: 'slow req-1',
      evidenceTraceCount: 0,
      evidenceSpanCount: 0,
    });
  });

  it('filters by status, since, spec and criterion (7.2 to 7.6)', () => {
    const list = (q: string): number[] => body(get(`/api/v1/violations${q}`)).items.map((i: any) => i.violationId);
    expect(list('?status=open')).toEqual([ids.c, ids.b]);
    expect(list('?status=closed')).toEqual([ids.a]);
    expect(list('?status=all')).toEqual([ids.c, ids.b, ids.a]);
    expect(list('?since=2001')).toEqual([ids.c, ids.b]);
    expect(list('?since=2000')).toEqual([ids.c, ids.b, ids.a]);
    expect(list('?spec=demo-shop')).toEqual([ids.b, ids.a]);
    expect(list('?criterion=6.9')).toEqual([ids.b]);
  });

  it('keeps a violation that closes between pages in the status=open walk (4.18)', () => {
    const first = body(get('/api/v1/violations?status=open&limit=1'));
    expect(first.items.map((i: any) => i.violationId)).toEqual([ids.c]);
    close('req-2', ids.b, 4000);
    open('req-3', 5000);
    const second = body(get(`/api/v1/violations?status=open&limit=1&cursor=${first.nextCursor}`));
    expect(second.items.map((i: any) => i.violationId)).toEqual([ids.b]);
    expect(second).not.toHaveProperty('nextCursor');
  });
});

describe('GET /api/v1/violations/{id}', () => {
  it('returns the violation with its check and evidence (8.1)', () => {
    store.insertSpans([span(T1, 1, { 'order.id': 'o-1', 'card.number': '4000' })]);
    const id = open('req-seq', 5000, [T1], [{ traceId: T1, spanId: span(T1, 1).spanId }]);
    const detail = body(get(`/api/v1/violations/${id}`));
    expect(detail.violation).toMatchObject({ violationId: id, checkId: 'req-seq', criterion: '6.3' });
    expect(detail.check).toMatchObject({ held: true, shape: 'sequence', threshold: { windowMs: 30_000 } });
    expect(detail.evidenceTraceIds).toEqual([T1]);
    expect(detail.evidenceSpans[0].attributes).toEqual([{ key: 'order.id', value: 'o-1' }]);
    expect(detail.evidenceSpanTotal).toBe(1);
  });
});

describe('GET /api/v1/traces/{traceId}', () => {
  it('returns spans by start time with Allowed_Attributes of the Held_Checks (8.4)', () => {
    store.insertSpans([span(T1, 2, { 'order.id': 'o', secret: 'x' }), span(T1, 1), span(T2, 3)]);
    const page = body(get(`/api/v1/traces/${T1}`));
    expect(page.traceId).toBe(T1);
    expect(page.items.map((s: any) => s.startTime)).toEqual([1001, 1002]);
    expect(page.items[1].attributes).toEqual([{ key: 'order.id', value: 'o' }]);
    expect(page).not.toHaveProperty('nextCursor');
  });

  it('returns at most Trace_Page_Limit spans by default and pages the rest (4.10)', () => {
    store.insertSpans(Array.from({ length: 210 }, (_, i) => span(T1, i)));
    const first = body(get(`/api/v1/traces/${T1}`));
    expect(first.items).toHaveLength(200);
    const second = body(get(`/api/v1/traces/${T1}?cursor=${first.nextCursor}`));
    expect(second.items).toHaveLength(10);
    expect(second.items[0].startTime).toBe(1200);
    expect(second).not.toHaveProperty('nextCursor');
  });
});
