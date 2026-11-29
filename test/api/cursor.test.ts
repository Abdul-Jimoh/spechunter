import { describe, expect, it } from 'vitest';
import { CURSOR_MAX_LENGTH, cursorMatches, decodeCursor, encodeCursor, type CursorBody } from '../../src/api/cursor.js';

const checks: CursorBody = { v: 1, e: 'checks', f: { spec: 'demo-shop' }, k: { spec: 'demo-shop', crit: '6.10', id: 'req-3' } };
const violations: CursorBody = {
  v: 1,
  e: 'violations',
  f: { status: 'open', since: 0 },
  s: { maxId: 9, closeSeq: 4 },
  k: { openedAt: 1764363840120.5, id: 7 },
};
const trace: CursorBody = {
  v: 1,
  e: 'trace',
  t: '0123456789abcdef0123456789abcdef',
  k: { startTime: 1764363840120, spanId: '0123456789abcdef' },
};

const raw = (value: unknown): string => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');

describe('encodeCursor and decodeCursor', () => {
  it('round-trips each endpoint', () => {
    for (const body of [checks, violations, trace]) {
      const encoded = encodeCursor(body);
      expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(decodeCursor(encoded)).toEqual(body);
    }
  });

  it.each([
    ['empty', ''],
    ['not base64url', 'ab+c/'],
    ['padding', `${encodeCursor(trace)}=`],
    ['not JSON', Buffer.from('nope').toString('base64url')],
    ['JSON null', raw(null)],
    ['an array', raw([])],
    ['unknown version', raw({ ...trace, v: 2 })],
    ['unknown endpoint', raw({ ...trace, e: 'spans' })],
    ['an extra key', raw({ ...trace, x: 1 })],
    ['an extra filter key', raw({ ...checks, f: { spec: 'a', status: 'open' } })],
    ['a missing key', raw({ v: 1, e: 'trace', k: trace.k })],
    ['a __proto__ key', Buffer.from('{"v":1,"e":"checks","f":{"__proto__":{}},"k":{"spec":null,"crit":null,"id":"r"}}').toString('base64url')],
    ['an upper-case span id', raw({ ...trace, k: { startTime: 1, spanId: '0123456789ABCDEF' } })],
    ['a short trace id', raw({ ...trace, t: 'abc' })],
    ['a fractional violation id', raw({ ...violations, k: { openedAt: 1, id: 1.5 } })],
    ['a negative snapshot', raw({ ...violations, s: { maxId: -1, closeSeq: 0 } })],
    ['an unsafe since', raw({ ...violations, f: { status: 'all', since: 2 ** 53 } })],
    ['a bad status', raw({ ...violations, f: { status: 'any' } })],
    ['a string start time', raw({ ...trace, k: { startTime: '1', spanId: '0123456789abcdef' } })],
    ['a numeric check key', raw({ ...checks, k: { spec: 1, crit: null, id: 'r' } })],
    ['invalid UTF-8', Buffer.from([0x7b, 0xff, 0x7d]).toString('base64url')],
    ['too long', 'A'.repeat(CURSOR_MAX_LENGTH + 1)],
  ])('rejects %s', (_label, cursor) => {
    expect(decodeCursor(cursor)).toBe('malformed');
  });

  it('rejects a non-canonical encoding of a valid body', () => {
    const encoded = [checks, violations, trace].map(encodeCursor).find((e) => e.length % 4 !== 0)!;
    expect(encoded).toBeDefined();
    // The last character carries unused low bits; setting one gives the same bytes in a non-canonical form.
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const tweaked = encoded.slice(0, -1) + alphabet[alphabet.indexOf(encoded.at(-1)!) ^ 1];
    expect(Buffer.from(tweaked, 'base64url')).toEqual(Buffer.from(encoded, 'base64url'));
    expect(decodeCursor(tweaked)).toBe('malformed');
  });
});

describe('cursorMatches', () => {
  it('requires the same endpoint', () => {
    expect(cursorMatches(trace, 'checks', {})).toBe(false);
    expect(cursorMatches(checks, 'violations', { spec: 'demo-shop' })).toBe(false);
  });

  it('requires the same check filters', () => {
    expect(cursorMatches(checks, 'checks', { spec: 'demo-shop' })).toBe(true);
    expect(cursorMatches(checks, 'checks', {})).toBe(false);
    expect(cursorMatches(checks, 'checks', { spec: 'demo-shop', criterion: '6.1' })).toBe(false);
  });

  it('counts an unset status as all', () => {
    const all: CursorBody = { ...violations, f: { status: 'all' } } as CursorBody;
    expect(cursorMatches(all, 'violations', {})).toBe(true);
    expect(cursorMatches(all, 'violations', { status: 'all' })).toBe(true);
    expect(cursorMatches(all, 'violations', { status: 'open' })).toBe(false);
    expect(cursorMatches(violations, 'violations', { status: 'open', since: 0 })).toBe(true);
    expect(cursorMatches(violations, 'violations', { status: 'open' })).toBe(false);
  });

  it('requires the same traceId', () => {
    expect(cursorMatches(trace, 'trace', {}, trace.t)).toBe(true);
    expect(cursorMatches(trace, 'trace', {}, 'f'.repeat(32))).toBe(false);
    expect(cursorMatches(trace, 'trace', {})).toBe(false);
  });
});
