import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';
import { createHuntListener } from '../../src/api/http.js';

// Feature: bugfix-and-mcp, Property 3: Path routing sends only API and traces paths off the 404 branch
// **Validates: Requirements 4.1, 4.2**

const RUNS = { numRuns: 300 };

type Route = 'receiver' | 'api' | '404';

interface FakeResponse {
  statusCode: number;
  headers: Record<string, string | number>;
  body: string | undefined;
}

/** Sends one request through the hunt listener with recording stubs and reports where it went. */
function route(url: string): { route: Route; response: FakeResponse } {
  const calls: Route[] = [];
  const receiver: RequestListener = () => void calls.push('receiver');
  const api: RequestListener = () => void calls.push('api');
  const listener = createHuntListener({ receiver, api });
  const response: FakeResponse = { statusCode: 200, headers: {}, body: undefined };
  const res = {
    set statusCode(value: number) {
      response.statusCode = value;
    },
    get statusCode() {
      return response.statusCode;
    },
    setHeader(name: string, value: string | number) {
      response.headers[name.toLowerCase()] = value;
      return this;
    },
    end(body?: string) {
      response.body = body;
      calls.push('404');
      return this;
    },
  } as unknown as ServerResponse;
  const req = { method: 'GET', url, headers: {} } as unknown as IncomingMessage;
  listener(req, res);
  expect(calls).toHaveLength(1);
  return { route: calls[0]!, response };
}

/** Independent statement of the routing rule in design Property 3. */
function expectedRoute(url: string): Route {
  const q = url.indexOf('?');
  const path = q === -1 ? url : url.slice(0, q);
  if (path === '/v1/traces') return 'receiver';
  if (path === '/api/v1' || path.startsWith('/api/v1/')) return 'api';
  return '404';
}

const baseArb = fc.constantFrom(
  '/v1/traces',
  '/api/v1',
  '/api/v1/',
  '/api/v1/checks',
  '/api/v1/violations/abc',
  '/api/v1/traces/00ff',
  '/v1/trace',
  '/v1/tracesx',
  '/v1',
  '/api',
  '/api/v',
  '/api/v10',
  '/api/v1x',
  '/api/v2/checks',
  '/',
  '',
);

const mutationArb = fc.constantFrom(
  (p: string) => p,
  (p: string) => `${p}/`,
  (p: string) => `${p}//`,
  (p: string) => p.toUpperCase(),
  (p: string) => p.replace('v1', 'V1'),
  (p: string) => p.replace(/\//g, '%2F'),
  (p: string) => p.replace('/v1', '/%76%31'),
  (p: string) => p.replace('traces', 'tr%61ces'),
  (p: string) => `/${p}`,
  (p: string) => `${p}%20`,
  (p: string) => `${p}#frag`,
  (p: string) => `${p}.json`,
  (p: string) => p.slice(1),
  (p: string) => `/prefix${p}`,
);

const suffixArb = fc.oneof(
  fc.constant(''),
  fc.constantFrom('/x', '/checks', '/%2e%2e', '/../v1/traces', '/a/b/c'),
  fc.webSegment().map((s) => `/${s}`),
);

const queryArb = fc.oneof(
  fc.constant(''),
  fc.constant('?'),
  fc.constantFrom('?limit=10', '?a=/api/v1', '?x=/v1/traces', '??', '?status=open&cursor=abc'),
  fc.webQueryParameters().map((q) => `?${q}`),
);

const nearUrlArb = fc
  .tuple(baseArb, mutationArb, suffixArb, queryArb)
  .map(([base, mutate, suffix, query]) => `${mutate(base)}${suffix}${query}`);

const anyUrlArb = fc.oneof(nearUrlArb, fc.webPath(), fc.string(), fc.webUrl().map((u) => new URL(u).pathname));

describe('Property 3: path routing', () => {
  it('routes /v1/traces to the receiver, /api/v1 and /api/v1/* to the API, and everything else to 404', () => {
    fc.assert(
      fc.property(anyUrlArb, (url) => {
        const { route: actual, response } = route(url);
        expect(actual).toBe(expectedRoute(url));
        if (actual === '404') {
          expect(response.statusCode).toBe(404);
          expect(response.headers['content-type']).toBe('application/json');
          expect(JSON.parse(response.body ?? '')).toEqual({ error: { message: 'not found' } });
        }
      }),
      RUNS,
    );
  });

  it('routes the exact paths and their query-string forms as specified', () => {
    expect(route('/v1/traces').route).toBe('receiver');
    expect(route('/v1/traces?x=1').route).toBe('receiver');
    expect(route('/v1/traces/').route).toBe('404');
    expect(route('/V1/traces').route).toBe('404');
    expect(route('/api/v1').route).toBe('api');
    expect(route('/api/v1?limit=1').route).toBe('api');
    expect(route('/api/v1/checks').route).toBe('api');
    expect(route('/api/v1x').route).toBe('404');
    expect(route('/api%2Fv1').route).toBe('404');
  });
});
