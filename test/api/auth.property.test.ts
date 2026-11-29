import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { handleApiRequest, type ApiDeps } from '../../src/api/handler.js';
import type { HuntReader } from '../../src/store/reader.js';
import { seedPlanArb, seedStore } from './arbitraries.js';
import { toHex, traceIdBytesArb } from '../otlp/arbitraries.js';
// Feature: bugfix-and-mcp, Property 4: The API reads nothing and answers only 401 or 503 without the token
// **Validates: Requirements 4.4, 5.1, 5.2, 5.7**
const RUNS = { numRuns: 200 };

/** Wraps a real reader and records the name of every method called on it. */
function recordingReader(inner: HuntReader, calls: string[]): HuntReader {
  return new Proxy(inner, {
    get(target, name, receiver) {
      const value = Reflect.get(target, name, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        calls.push(String(name));
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}

const tokenArb = fc.oneof(
  fc.string({ minLength: 1, maxLength: 40 }),
  fc.string({ minLength: 1, maxLength: 40, unit: 'grapheme' }),
  fc.string({ minLength: 1, maxLength: 8, unit: 'binary' }),
  fc.constantFrom('secret-token-123', 'a', ' ', 'Bearer', 'tok en', '\uD800', 'a\uDC00b'),
);

/** Headers near `Bearer <token>`, plus the exact header and unrelated values. */
function headerArb(token: string): fc.Arbitrary<string | undefined> {
  const exact = `Bearer ${token}`;
  return fc.oneof(
    fc.constant(exact),
    fc.constant(undefined),
    fc.constant(''),
    fc.constant(token),
    fc.constantFrom(`bearer ${token}`, `BEARER ${token}`, `Bearer  ${token}`, ` ${exact}`, `${exact} `, `Bearer\t${token}`),
    fc.constantFrom(`Basic ${token}`, `Token ${token}`, `Bearer: ${token}`, `Bearer`, 'Bearer '),
    fc.constantFrom(exact.toUpperCase(), exact.toLowerCase()),
    // A lone surrogate and U+FFFD have the same UTF-8 encoding, so a byte-level compare would confuse them.
    fc.constant(exact.replace(/[\uD800-\uDFFF]/g, '\uFFFD')),
    fc.constant(exact.replace(/[\uD800-\uDFFF]/g, (c) => String.fromCharCode(c.charCodeAt(0) ^ 1))),
    fc.string({ minLength: 1, maxLength: 4 }).map((s) => `${exact}${s}`),
    fc.string({ minLength: 1, maxLength: 4 }).map((s) => `${s}${exact}`),
    fc.nat({ max: Math.max(0, exact.length - 1) }).map((n) => exact.slice(0, n)),
    fc.string({ maxLength: 40 }).map((s) => `Bearer ${s}`),
    fc.string({ maxLength: 60 }),
  );
}

const urlArb = fc.oneof(
  fc.constantFrom(
    '/api/v1/checks',
    '/api/v1/checks?limit=2',
    '/api/v1/checks?spec=demo-shop',
    '/api/v1/violations',
    '/api/v1/violations?status=open&limit=1',
    '/api/v1/violations?since=0',
    '/api/v1/violations/1',
    '/api/v1/violations/2',
    '/api/v1/violations/abc',
    '/api/v1/checks?limit=0',
    '/api/v1/nope',
    '/api/v1',
  ),
  traceIdBytesArb.map((bytes) => `/api/v1/traces/${toHex(bytes)}`),
  fc.string({ maxLength: 30 }).map((s) => `/api/v1/${encodeURIComponent(s)}`),
);

const methodArb = fc.constantFrom('GET', 'GET', 'GET', 'POST', 'PUT', 'DELETE', 'HEAD', 'get');

const caseArb = fc
  .record({
    token: fc.option(tokenArb, { nil: undefined }),
    plan: seedPlanArb({ maxChecks: 3, maxSpans: 6, maxSteps: 4 }),
    method: methodArb,
    url: urlArb,
  })
  .chain((c) =>
    headerArb(c.token ?? 'secret-token-123').map((authorization) => ({ ...c, authorization })),
  );

describe('Property 4: authentication', () => {
  it('reads nothing and answers only 401 or 503 without the exact bearer token', () => {
    fc.assert(
      fc.property(caseArb, ({ token, plan, method, url, authorization }) => {
        const seeded = seedStore(plan);
        try {
          const calls: string[] = [];
          const deps: ApiDeps = {
            reader: recordingReader(seeded.store.reader, calls),
            heldChecks: () => seeded.heldChecks,
            ...(token !== undefined && { apiToken: token }),
            cwd: '/abs/repo',
            log: { info: () => {}, error: () => {} },
          };
          const response = handleApiRequest(
            { method, url, ...(authorization !== undefined && { authorization }) },
            deps,
          );
          const authorized = token !== undefined && authorization === `Bearer ${token}`;
          if (!authorized) {
            expect([401, 503]).toContain(response.status);
            expect(calls).toEqual([]);
          }
          if (token === undefined) expect(response.status).toBe(503);
          if (response.status !== 401 && response.status !== 503) expect(authorized).toBe(true);
        } finally {
          seeded.store.close();
        }
      }),
      RUNS,
    );
  });
});
