import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CLIENT_BODY_LIMIT,
  createHuntApiClient,
  describeApiFailure,
  huntApiReportSource,
  isApiFailure,
  type ApiFailure,
  type HuntApiClient,
} from '../../src/api/client.js';
import { handleApiRequest } from '../../src/api/handler.js';
import type { LatencyCheck } from '../../src/checks/types.js';
import { openHuntStore, type HuntStore } from '../../src/store/store.js';

const TOKEN = 'client-test-token-5d81';
const BASE = new URL('http://hunt.example:4318/');

interface Call {
  url: string;
  init: RequestInit | undefined;
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
}

function recordingFetch(answer: (url: string) => Response, calls: Call[]): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    return answer(url);
  }) as typeof fetch;
}

function client(fetchImpl: typeof fetch, timeoutMs?: number, baseUrl = BASE): HuntApiClient {
  return createHuntApiClient({ baseUrl, token: TOKEN, fetch: fetchImpl, ...(timeoutMs !== undefined && { timeoutMs }) });
}

function expectFailure(result: unknown): ApiFailure {
  expect(isApiFailure(result)).toBe(true);
  return result as ApiFailure;
}

function expectNoToken(c: HuntApiClient, failure: ApiFailure): string {
  const text = describeApiFailure(c, failure);
  expect(text).toContain(c.baseUrl);
  expect(text).not.toContain(TOKEN);
  expect(JSON.stringify(failure)).not.toContain(TOKEN);
  return text;
}

describe('createHuntApiClient requests', () => {
  it('sends the bearer token, a timeout signal and the query to each endpoint (14.2)', async () => {
    const calls: Call[] = [];
    const c = client(
      recordingFetch((url) => {
        if (url.includes('/traces/')) return jsonResponse({ traceId: 'a'.repeat(32), items: [] });
        return jsonResponse({ items: [], nextCursor: 'next' });
      }, calls),
    );
    expect(await c.checks({ spec: 'demo shop', criterion: '6.2', limit: 5 })).toEqual({ items: [], nextCursor: 'next' });
    await c.violations({ status: 'open', since: 0 });
    await c.trace('a'.repeat(32), { cursor: 'x/y' });
    expect(calls.map((call) => call.url)).toEqual([
      'http://hunt.example:4318/api/v1/checks?spec=demo+shop&criterion=6.2&limit=5',
      'http://hunt.example:4318/api/v1/violations?status=open&since=0',
      `http://hunt.example:4318/api/v1/traces/${'a'.repeat(32)}?cursor=x%2Fy`,
    ]);
    for (const call of calls) {
      expect(new Headers(call.init?.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
      expect(call.init?.signal).toBeInstanceOf(AbortSignal);
      expect(call.init?.redirect).toBe('error');
    }
  });

  it('keeps a base path and drops userinfo from the base URL', async () => {
    const calls: Call[] = [];
    const c = client(
      recordingFetch(() => jsonResponse({ items: [] }), calls),
      undefined,
      new URL('https://user:pw@hunt.example/team/'),
    );
    expect(c.baseUrl).toBe('https://hunt.example/team');
    await c.checks();
    expect(calls[0]!.url).toBe('https://hunt.example/team/api/v1/checks');
  });

  it('defaults to a 10 second timeout (14.9)', () => {
    const c = createHuntApiClient({ baseUrl: BASE, token: TOKEN });
    expect(c.timeoutMs).toBe(10_000);
    expect(describeApiFailure(c, { kind: 'timeout' })).toBe('Hunt API at http://hunt.example:4318 did not answer within 10 seconds');
  });
});

describe('createHuntApiClient failures', () => {
  it('times out a fetch that never resolves, even one that ignores the signal (14.9)', async () => {
    let signal: AbortSignal | undefined;
    const c = client(((_: unknown, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise(() => undefined);
    }) as typeof fetch, 50);
    const failure = expectFailure(await c.violation(1));
    expect(failure).toEqual({ kind: 'timeout' });
    expect(signal?.aborted).toBe(true);
    expectNoToken(c, failure);
  });

  it('times out a fetch that rejects on abort', async () => {
    const c = client(((_: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)))) as typeof fetch, 50);
    expect(await c.checks()).toEqual({ kind: 'timeout' });
  });

  it('refuses a body over 2 MiB while streaming, without reading the rest', async () => {
    let pulled = 0;
    const chunk = new Uint8Array(64 * 1024).fill(0x20);
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(chunk);
      },
    });
    const c = client((async () => new Response(endless, { status: 200 })) as typeof fetch);
    const failure = expectFailure(await c.violations());
    expect(failure).toEqual({ kind: 'status', status: 200, message: 'response body is larger than 2 MiB' });
    expect(pulled * chunk.byteLength).toBeLessThan(CLIENT_BODY_LIMIT + 4 * chunk.byteLength);
    expectNoToken(c, failure);
  });

  it('accepts a body of exactly 2 MiB', async () => {
    const body = JSON.stringify({ items: [], nextCursor: '' }).padEnd(CLIENT_BODY_LIMIT, ' ');
    const c = client((async () => new Response(body)) as typeof fetch);
    expect(await c.checks()).toEqual({ items: [], nextCursor: '' });
  });

  it('reports a malformed or mismatching body as an unexpected response', async () => {
    for (const body of ['not json', JSON.stringify({ items: [{ checkId: 7 }] }), JSON.stringify({ kind: 'timeout' })]) {
      const c = client((async () => new Response(body)) as typeof fetch);
      expect(await c.checks()).toEqual({ kind: 'status', status: 200, message: 'unexpected response' });
    }
  });

  it('reports an error status with the message from the error body (13.3, 14.7)', async () => {
    const c = client((async () => jsonResponse({ error: { message: 'violation 9 not found' } }, 404)) as typeof fetch);
    const failure = expectFailure(await c.violation(9));
    expect(failure).toEqual({ kind: 'status', status: 404, message: 'violation 9 not found' });
    expect(expectNoToken(c, failure)).toBe('Hunt API at http://hunt.example:4318 answered 404: violation 9 not found');
  });

  it('reports a refused connection as unreachable (13.3, 14.7)', async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const c = createHuntApiClient({ baseUrl: new URL(`http://127.0.0.1:${port}`), token: TOKEN });
    const failure = expectFailure(await c.checks());
    expect(failure.kind).toBe('unreachable');
    expect(expectNoToken(c, failure)).toMatch(new RegExp(`^Hunt API at http://127\\.0\\.0\\.1:${port} could not be reached: .*ECONNREFUSED`));
  });

  it('never puts the token in a message, even when an error or the server echoes it (13.3, 14.5)', async () => {
    const throwing = client((async () => {
      throw new Error(`socket closed while sending Bearer ${TOKEN}`);
    }) as typeof fetch);
    expectNoToken(throwing, expectFailure(await throwing.checks()));
    const echoing = client((async () => jsonResponse({ error: { message: `bad token ${TOKEN}` } }, 401)) as typeof fetch);
    expectNoToken(echoing, expectFailure(await echoing.checks()));
  });
});

describe('huntApiReportSource over the real handler', () => {
  let store: HuntStore | undefined;
  afterEach(() => store?.close());

  function check(id: string): LatencyCheck {
    return {
      type: 'latency',
      id,
      threshold: { value: 2, unit: 'seconds', rawText: '2 seconds' },
      spanBinding: { spanName: 'GET /products/:id', errorCondition: { attribute: 'http.status_code', gte: 500 } },
      metadata: {
        requirementId: id,
        requirementText: `THE shop SHALL respond within 2 seconds (${id})`,
        filePath: '/repo/.kiro/specs/demo-shop/requirements.md',
        criterionNumber: '6.1',
      },
    };
  }

  it('reads a violation detail and every check of the spec across pages', async () => {
    store = openHuntStore(':memory:');
    const held = Array.from({ length: 205 }, (_, i) => check(`req-${String(i).padStart(3, '0')}`));
    store.saveChecks(held);
    const violationId = store.applyEvaluation('req-000', 5000, 'violation', {
      kind: 'open',
      reason: 'slow',
      traceIds: [],
      spanKeys: [],
    }).openedViolationId!;
    const deps = { reader: store.reader, heldChecks: () => held, apiToken: TOKEN, cwd: '/repo', log: { info() {}, error() {} } };
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      const authorization = new Headers(init?.headers).get('authorization') ?? undefined;
      const answer = handleApiRequest({ method: 'GET', url: url.pathname + url.search, ...(authorization && { authorization }) }, deps);
      return new Response(answer.body, { status: answer.status, headers: answer.headers });
    }) as typeof fetch;
    const source = huntApiReportSource(client(fetchImpl));
    const detail = await source.violationDetail(violationId);
    expect(detail.violation.violationId).toBe(violationId);
    expect(detail.check).toMatchObject({ checkId: 'req-000', held: true, specName: 'demo-shop' });
    const checks = await source.checksOfSpec('demo-shop');
    expect(checks.map((c) => c.checkId)).toEqual(held.map((c) => c.id));
    await expect(source.violationDetail(999)).rejects.toThrow('Hunt API at http://hunt.example:4318 answered 404: violation 999 not found');
  });
});
