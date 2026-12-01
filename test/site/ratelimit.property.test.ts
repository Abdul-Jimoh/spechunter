import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { createRateLimiter, RATE_WINDOW_MS } from '../../src/site/ratelimit.js';

// Feature: interface, Property 3: Forwarded fault toggles stay within the limits
// **Validates: Requirements 13.1, 13.2, 13.7**

const RUNS = { numRuns: 150 };
const TOGGLE_LIMIT = 6;
const GLOBAL_TOGGLE_LIMIT = 60;

interface Request {
  /** Milliseconds since the previous request; many zeros and small gaps so both limits are reached. */
  gapMs: number;
  address: string;
}

const gapArb = fc.oneof(
  { weight: 20, arbitrary: fc.constant(0) },
  { weight: 20, arbitrary: fc.integer({ min: 1, max: 300 }) },
  { weight: 1, arbitrary: fc.integer({ min: 300, max: RATE_WINDOW_MS + 5_000 }) },
);

const requestsArb = (addressCount: number): fc.Arbitrary<Request[]> =>
  fc.array(
    fc.record({ gapMs: gapArb, address: fc.integer({ min: 0, max: addressCount - 1 }).map((n) => `10.0.${n >> 8}.${n & 255}`) }),
    // Long sequences: with the default small size the limits are almost never reached.
    { minLength: 1, maxLength: 400, size: 'max' },
  );

interface Accepted {
  at: number;
  address: string;
}

function run(requests: Request[], maxAddresses?: number): Accepted[] {
  let clock = 1_700_000_000_000;
  const limiter = createRateLimiter({
    perAddress: TOGGLE_LIMIT,
    global: GLOBAL_TOGGLE_LIMIT,
    ...(maxAddresses === undefined ? {} : { maxAddresses }),
    now: () => clock,
  });
  const accepted: Accepted[] = [];
  for (const request of requests) {
    clock += request.gapMs;
    const decision = limiter.take(request.address);
    if (decision.allowed) accepted.push({ at: clock, address: request.address });
    else expect(decision.retryAfterSeconds).toBeGreaterThanOrEqual(1);
  }
  return accepted;
}

/** The most accepted requests in any window of RATE_WINDOW_MS; the busiest window can start at an accepted request. */
function busiestWindow(times: number[]): number {
  let most = 0;
  let end = 0;
  for (let start = 0; start < times.length; start += 1) {
    while (end < times.length && times[end]! - times[start]! < RATE_WINDOW_MS) end += 1;
    most = Math.max(most, end - start);
  }
  return most;
}

describe('rate limiter: Property 3', () => {
  it('accepts at most the Toggle_Limit per Client_Address and the Global_Toggle_Limit in total in any window', () => {
    // Fewer addresses than the 10000 tracked, so no address is dropped; eviction is tested below.
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 40 }).chain(requestsArb), (requests) => {
        const accepted = run(requests);
        expect(busiestWindow(accepted.map((a) => a.at))).toBeLessThanOrEqual(GLOBAL_TOGGLE_LIMIT);
        const byAddress = new Map<string, number[]>();
        for (const a of accepted) byAddress.set(a.address, [...(byAddress.get(a.address) ?? []), a.at]);
        for (const times of byAddress.values()) expect(busiestWindow(times)).toBeLessThanOrEqual(TOGGLE_LIMIT);
      }),
      RUNS,
    );
  });

  it('keeps the Global_Toggle_Limit when tracked addresses are dropped', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 5 }), requestsArb(60), (maxAddresses, requests) => {
        const accepted = run(requests, maxAddresses);
        expect(busiestWindow(accepted.map((a) => a.at))).toBeLessThanOrEqual(GLOBAL_TOGGLE_LIMIT);
      }),
      RUNS,
    );
  });
});
