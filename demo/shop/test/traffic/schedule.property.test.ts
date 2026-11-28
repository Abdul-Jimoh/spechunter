import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { createDeclineRule, createRng } from '../../src/traffic/schedule.js';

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
