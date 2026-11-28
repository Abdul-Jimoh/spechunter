import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  buyerIntervalMs,
  chargeTimes,
  createDeclineRule,
  createRng,
  JITTER_SHARE,
} from '../../src/traffic/schedule.js';
import { DEFAULT_TRAFFIC_CONFIG } from '../../src/traffic/session.js';

const RUNS = { numRuns: 100 };

const seedArb = fc.integer({ min: 0, max: 0xffffffff });
// Open interval (0, 1): both ends are rejected by createDeclineRule.
const shareArb = fc.double({ min: 0.001, max: 0.999, noNaN: true });

function countDeclines(rule: (slot: number) => boolean, from: number, n: number): number {
  let count = 0;
  for (let k = from; k < from + n; k++) if (rule(k)) count++;
  return count;
}

describe('declines', () => {
  // Feature: demo-shop, Property 9: Declines are evenly spread
  // **Validates: Requirements 8.3**
  it('any n consecutive slots hold at most ceil(n × share) + 1 declines, and 10,000 slots are within 1 point of share', () => {
    fc.assert(
      fc.property(
        seedArb,
        shareArb,
        fc.integer({ min: 0, max: 100_000 }),
        fc.integer({ min: 1, max: 2_000 }),
        (seed, share, from, n) => {
          const rule = createDeclineRule(createRng(seed), share);
          expect(countDeclines(rule, from, n)).toBeLessThanOrEqual(Math.ceil(n * share) + 1);
          const declinedShare = countDeclines(rule, 0, 10_000) / 10_000;
          expect(Math.abs(declinedShare - share)).toBeLessThanOrEqual(0.01);
        },
      ),
      RUNS,
    );
  });
});

const WINDOW_MS = 30_000;
const SCHEDULE_MS = 10 * 60_000;
// design.md component 11: a buyer's charge lands between 300 ms and 4 × 1500 + 5 × 250 = 7250 ms after its slot start.
const MIN_CHARGE_OFFSET_MS = 300;
const MAX_CHARGE_OFFSET_MS = 7_250;
const REQUIRED_CHARGES = 20;

/** Charges in [w, w + WINDOW_MS); times are sorted. */
function countInWindow(times: readonly number[], w: number): number {
  let count = 0;
  for (const t of times) if (t >= w && t < w + WINDOW_MS) count++;
  return count;
}

/**
 * The fewest charges in any window [w, w + WINDOW_MS) with w in [lo, hi]. The count only drops just after w passes
 * a charge time, so the range ends and the points just after each charge time cover every window.
 */
function fewestCharges(times: readonly number[], lo: number, hi: number): { count: number; at: number } {
  const candidates = [lo, hi, ...times.map((t) => t + 1e-6).filter((w) => w > lo && w < hi)];
  let worst = { count: Number.POSITIVE_INFINITY, at: lo };
  for (const w of candidates) {
    const count = countInWindow(times, w);
    if (count < worst.count) worst = { count, at: w };
  }
  return worst;
}

describe('chargeTimes', () => {
  // Feature: demo-shop, Property 7: Every 30 seconds holds enough charges
  // **Validates: Requirements 8.3, 8.4, 8.5**
  it('at the default settings any 30-second window inside the schedule holds at least 20 charges', () => {
    const config = DEFAULT_TRAFFIC_CONFIG;
    const interval = buyerIntervalMs(config);
    const jitter = JITTER_SHARE * interval;
    fc.assert(
      fc.property(seedArb, fc.integer({ min: 0, max: 1_000_000 }), (seed, fromMs) => {
        const toMs = fromMs + SCHEDULE_MS;
        const times = [...chargeTimes(createRng(seed), config, fromMs, toMs)].sort((a, b) => a - b);
        // Inside the schedule: the window starts after the latest charge a slot before fromMs could have made, and
        // ends before the earliest charge a slot at or after toMs could make, so no missing slot is miscounted.
        const lo = fromMs + jitter + MAX_CHARGE_OFFSET_MS;
        const hi = toMs - jitter + MIN_CHARGE_OFFSET_MS - WINDOW_MS;
        const worst = fewestCharges(times, lo, hi);
        expect(worst.count, `window starting at ${worst.at} ms`).toBeGreaterThanOrEqual(REQUIRED_CHARGES);
      }),
      RUNS,
    );
  });
});
