import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { clientAddress, createRateLimiter } from '../../src/site/ratelimit.js';

describe('createRateLimiter', () => {
  it('accepts the per-address limit in a sliding window and gives Retry-After seconds', () => {
    let clock = 1_000_000;
    const limiter = createRateLimiter({ perAddress: 3, now: () => clock });
    for (let i = 0; i < 3; i += 1) {
      expect(limiter.take('a').allowed).toBe(true);
      clock += 10_000;
    }
    // Requests at 0, 10 s and 20 s; now 30 s, so the first frees up in 30 s.
    expect(limiter.take('a')).toEqual({ allowed: false, retryAfterSeconds: 30 });
    expect(limiter.take('b').allowed).toBe(true);
    clock = 1_000_000 + 59_999;
    expect(limiter.take('a')).toEqual({ allowed: false, retryAfterSeconds: 1 });
    clock = 1_000_000 + 60_000;
    expect(limiter.take('a').allowed).toBe(true);
    expect(limiter.take('a').allowed).toBe(false);
  });

  it('applies a global limit across addresses', () => {
    let clock = 0;
    const limiter = createRateLimiter({ perAddress: 6, global: 2, now: () => clock });
    expect(limiter.take('a').allowed).toBe(true);
    clock = 5_000;
    expect(limiter.take('b').allowed).toBe(true);
    expect(limiter.take('c')).toEqual({ allowed: false, retryAfterSeconds: 55 });
    clock = 60_000;
    expect(limiter.take('c').allowed).toBe(true);
  });

  it('drops the address whose latest request is oldest past the address cap (13.4)', () => {
    let clock = 0;
    const limiter = createRateLimiter({ perAddress: 1, maxAddresses: 2, now: () => clock });
    limiter.take('a');
    clock += 1;
    limiter.take('b');
    clock += 1;
    expect(limiter.take('a').allowed).toBe(false);
    clock += 1;
    limiter.take('c');
    expect(limiter.trackedAddresses()).toBe(2);
    // b was dropped, so its history is gone; a was kept.
    expect(limiter.take('a').allowed).toBe(false);
    expect(limiter.take('b').allowed).toBe(true);
  });
});

describe('clientAddress', () => {
  const req = (forwarded?: string | string[]) =>
    ({
      headers: forwarded === undefined ? {} : { 'x-forwarded-for': forwarded },
      socket: { remoteAddress: '10.0.0.9' },
    }) as unknown as IncomingMessage;

  it('ignores X-Forwarded-For unless the proxy is trusted (13.5)', () => {
    expect(clientAddress(req('1.1.1.1, 2.2.2.2'), false)).toBe('10.0.0.9');
    expect(clientAddress(req('1.1.1.1, 2.2.2.2'), true)).toBe('2.2.2.2');
    expect(clientAddress(req(['1.1.1.1', '3.3.3.3 ']), true)).toBe('3.3.3.3');
    expect(clientAddress(req(' , '), true)).toBe('10.0.0.9');
    expect(clientAddress(req(), true)).toBe('10.0.0.9');
  });
});
