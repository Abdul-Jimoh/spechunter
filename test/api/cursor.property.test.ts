import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  CURSOR_MAX_LENGTH,
  cursorMatches,
  decodeCursor,
  encodeCursor,
  type ChecksFilters,
  type CursorBody,
  type CursorEndpoint,
  type ViolationsFilters,
} from '../../src/api/cursor.js';
import { cursorBodyArb } from './arbitraries.js';
import { toHex, traceIdBytesArb } from '../otlp/arbitraries.js';

// Feature: bugfix-and-mcp, Property 6: A cursor round-trips and is accepted only for its own endpoint and filters
// **Validates: Requirements 4.15**

const RUNS = { numRuns: 200 };
const ENDPOINTS: readonly CursorEndpoint[] = ['checks', 'violations', 'trace'];
const BASE64URL_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

interface PageRequest {
  endpoint: CursorEndpoint;
  filters: ChecksFilters | ViolationsFilters;
  traceId?: string;
}

/** What a Paged_Endpoint does with a `cursor` parameter: accept it, or answer 400 naming `cursor`. */
function accepts(raw: string, request: PageRequest): boolean {
  const body = decodeCursor(raw);
  return body !== 'malformed' && cursorMatches(body, request.endpoint, request.filters, request.traceId);
}

/** The request a cursor was issued for. For violations, `status: 'all'` may also be left unset. */
function ownRequestArb(body: CursorBody): fc.Arbitrary<PageRequest> {
  switch (body.e) {
    case 'checks':
      return fc.constant({ endpoint: 'checks', filters: { ...body.f } });
    case 'violations': {
      const statuses: (ViolationsFilters['status'] | undefined)[] = body.f.status === 'all' ? ['all', undefined] : [body.f.status];
      return fc.constantFrom(...statuses).map((status) => {
        const filters: ViolationsFilters = { ...body.f };
        if (status === undefined) delete filters.status;
        return { endpoint: 'violations', filters };
      });
    }
    case 'trace':
      return fc.constant({ endpoint: 'trace', filters: {}, traceId: body.t });
  }
}

/** A filter value that differs from `current`, or the key left out when it was set. */
function otherStringArb(current: string | undefined): fc.Arbitrary<string | undefined> {
  return fc
    .oneof(fc.constant(undefined), fc.string({ minLength: 1, maxLength: 12 }), fc.constantFrom('demo-shop', '6.1', '6.10'))
    .filter((v) => v !== current);
}

function setOrDelete<T extends object, K extends keyof T>(obj: T, key: K, value: T[K] | undefined): T {
  const copy = { ...obj };
  if (value === undefined) delete copy[key];
  else copy[key] = value;
  return copy;
}

/** A request the cursor was not issued for: another endpoint, filter value or traceId. */
function foreignRequestArb(body: CursorBody): fc.Arbitrary<PageRequest> {
  const otherEndpoint = ownRequestArb(body).chain((own) =>
    fc.constantFrom(...ENDPOINTS.filter((e) => e !== body.e)).map((endpoint) => ({ ...own, endpoint })),
  );
  let otherFilters: fc.Arbitrary<PageRequest>;
  switch (body.e) {
    case 'checks': {
      const f = body.f;
      otherFilters = fc.oneof(
        otherStringArb(f.spec).map((spec) => ({ endpoint: 'checks' as const, filters: setOrDelete(f, 'spec', spec) })),
        otherStringArb(f.criterion).map((c) => ({ endpoint: 'checks' as const, filters: setOrDelete(f, 'criterion', c) })),
      );
      break;
    }
    case 'violations': {
      const f: ViolationsFilters = body.f;
      const statuses = (['open', 'closed', 'all', undefined] as const).filter((s) => (s ?? 'all') !== f.status);
      otherFilters = fc.oneof(
        fc.constantFrom(...statuses).map((status) => ({ endpoint: 'violations' as const, filters: setOrDelete(f, 'status', status) })),
        fc
          .oneof(fc.constant(undefined), fc.maxSafeNat())
          .filter((since) => since !== f.since)
          .map((since) => ({ endpoint: 'violations' as const, filters: setOrDelete(f, 'since', since) })),
        otherStringArb(f.spec).map((spec) => ({ endpoint: 'violations' as const, filters: setOrDelete(f, 'spec', spec) })),
        otherStringArb(f.criterion).map((c) => ({ endpoint: 'violations' as const, filters: setOrDelete(f, 'criterion', c) })),
      );
      break;
    }
    case 'trace':
      otherFilters = fc
        .oneof(fc.constant(undefined), traceIdBytesArb.map(toHex), fc.constant(body.t.toUpperCase()))
        .filter((t) => t !== body.t)
        .map((traceId) => ({ endpoint: 'trace' as const, filters: {}, traceId }));
      break;
  }
  return fc.oneof(otherEndpoint, otherFilters);
}

/** An edit of a base64url string: truncation, one character replaced, inserted or deleted. */
function editArb(raw: string): fc.Arbitrary<string> {
  const pos = fc.nat({ max: raw.length });
  const ch = fc.constantFrom(...BASE64URL_CHARS, '=', '+', '/', '.', ' ');
  return fc
    .oneof(
      pos.map((i) => raw.slice(0, i)),
      fc.tuple(pos, ch).map(([i, c]) => raw.slice(0, i) + c + raw.slice(i + 1)),
      fc.tuple(pos, ch).map(([i, c]) => raw.slice(0, i) + c + raw.slice(i)),
      pos.map((i) => raw.slice(0, i) + raw.slice(i + 1)),
    )
    .filter((edited) => edited !== raw);
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const keysWithin = (v: Record<string, unknown>, required: string[], optional: string[] = []): boolean =>
  required.every((k) => k in v) && Object.keys(v).every((k) => required.includes(k) || optional.includes(k));
const optStr = (v: unknown): boolean => v === undefined || typeof v === 'string';
const nonNegInt = (v: unknown): boolean => Number.isSafeInteger(v) && (v as number) >= 0;
const finite = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v);

/** Independent restatement of the cursor shape of design.md section 8. */
function isWellFormed(v: unknown): boolean {
  if (!isObj(v) || v.v !== 1) return false;
  const { f, k, s } = v as Record<string, unknown>;
  if (v.e === 'checks') {
    return (
      keysWithin(v, ['v', 'e', 'f', 'k']) &&
      isObj(f) && keysWithin(f, [], ['spec', 'criterion']) && optStr(f.spec) && optStr(f.criterion) &&
      isObj(k) && keysWithin(k, ['spec', 'crit', 'id']) &&
      (k.spec === null || typeof k.spec === 'string') && (k.crit === null || typeof k.crit === 'string') &&
      typeof k.id === 'string'
    );
  }
  if (v.e === 'violations') {
    return (
      keysWithin(v, ['v', 'e', 'f', 's', 'k']) &&
      isObj(f) && keysWithin(f, ['status'], ['since', 'spec', 'criterion']) &&
      ['open', 'closed', 'all'].includes(f.status as string) &&
      (f.since === undefined || nonNegInt(f.since)) && optStr(f.spec) && optStr(f.criterion) &&
      isObj(s) && keysWithin(s, ['maxId', 'closeSeq']) && nonNegInt(s.maxId) && nonNegInt(s.closeSeq) &&
      isObj(k) && keysWithin(k, ['openedAt', 'id']) && finite(k.openedAt) && Number.isSafeInteger(k.id)
    );
  }
  if (v.e === 'trace') {
    return (
      keysWithin(v, ['v', 'e', 't', 'k']) &&
      typeof v.t === 'string' && /^[0-9a-f]{32}$/.test(v.t) &&
      isObj(k) && keysWithin(k, ['startTime', 'spanId']) && finite(k.startTime) &&
      typeof k.spanId === 'string' && /^[0-9a-f]{16}$/.test(k.spanId)
    );
  }
  return false;
}

/** A decoded cursor must come from a canonical base64url string of at most 2048 characters holding that JSON. */
function expectDecodingSound(raw: string): void {
  const decoded = decodeCursor(raw);
  if (decoded === 'malformed') return;
  expect(raw.length).toBeGreaterThan(0);
  expect(raw.length).toBeLessThanOrEqual(CURSOR_MAX_LENGTH);
  expect(raw).toMatch(/^[A-Za-z0-9_-]+$/);
  expect(Buffer.from(raw, 'base64url').toString('base64url')).toBe(raw);
  expect(decoded).toEqual(JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')));
  expect(isWellFormed(decoded)).toBe(true);
}

describe('Property 6: cursors round-trip and are accepted only for their own endpoint and filters', () => {
  it('decodeCursor(encodeCursor(body)) equals body, and the own request accepts it', () => {
    fc.assert(
      fc.property(
        cursorBodyArb.chain((body) => ownRequestArb(body).map((request) => ({ body, request }))),
        ({ body, request }) => {
          const raw = encodeCursor(body);
          if (raw.length > CURSOR_MAX_LENGTH) {
            expect(decodeCursor(raw)).toBe('malformed');
            return;
          }
          expect(decodeCursor(raw)).toEqual(body);
          expect(accepts(raw, request)).toBe(true);
        },
      ),
      RUNS,
    );
  });

  it('rejects a well-formed cursor issued for another endpoint, filter value or traceId', () => {
    fc.assert(
      fc.property(
        cursorBodyArb.chain((body) => foreignRequestArb(body).map((request) => ({ body, request }))),
        ({ body, request }) => {
          const raw = encodeCursor(body);
          expect(decodeCursor(raw)).not.toBe('malformed');
          expect(accepts(raw, request)).toBe(false);
        },
      ),
      RUNS,
    );
  });

  it('accepts an edited cursor only when it still decodes to a well-formed body for the request', () => {
    fc.assert(
      fc.property(
        cursorBodyArb.chain((body) =>
          fc.record({
            body: fc.constant(body),
            edited: editArb(encodeCursor(body)),
            request: fc.oneof(ownRequestArb(body), foreignRequestArb(body)),
          }),
        ),
        ({ edited, request }) => {
          expectDecodingSound(edited);
          const decoded = decodeCursor(edited);
          const expected =
            decoded !== 'malformed' && cursorMatches(decoded, request.endpoint, request.filters, request.traceId);
          expect(accepts(edited, request)).toBe(expected);
        },
      ),
      RUNS,
    );
  });

  it('never throws on an arbitrary string, and decodes only sound cursors', () => {
    const jsonCursor = fc.jsonValue().map((v) => Buffer.from(JSON.stringify(v) ?? 'null', 'utf8').toString('base64url'));
    const raw = fc.oneof(
      fc.string({ maxLength: 60 }),
      fc.fullUnicodeString({ maxLength: 30 }),
      fc.stringOf(fc.constantFrom(...BASE64URL_CHARS), { maxLength: 80 }),
      jsonCursor,
      fc.constantFrom('', 'A'.repeat(CURSOR_MAX_LENGTH + 1), 'e30', 'bnVsbA', 'W10'),
    );
    fc.assert(
      fc.property(raw, fc.constantFrom(...ENDPOINTS), (value, endpoint) => {
        expectDecodingSound(value);
        expect(() => accepts(value, { endpoint, filters: {} })).not.toThrow();
      }),
      RUNS,
    );
  });

  it('rejects a cursor longer than 2048 characters even when it holds a well-formed body', () => {
    fc.assert(
      fc.property(cursorBodyArb, fc.integer({ min: 1, max: 400 }), (body, extra) => {
        // A long Check_Id keeps the body well-formed while pushing the encoding past the limit.
        const long: CursorBody =
          body.e === 'checks' ? { ...body, k: { ...body.k, id: 'x'.repeat(1600 + extra) } } : { ...body };
        const raw = encodeCursor(long);
        if (raw.length > CURSOR_MAX_LENGTH) expect(decodeCursor(raw)).toBe('malformed');
        else expect(decodeCursor(raw)).toEqual(long);
      }),
      RUNS,
    );
  });
});
