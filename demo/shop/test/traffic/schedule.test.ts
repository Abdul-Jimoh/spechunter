import { describe, expect, it } from 'vitest';
import {
  createDeclineRule,
  createRng,
  firstSlot,
  isDeclinedSlot,
  slotStarts,
} from '../../src/traffic/schedule.js';

describe('createRng', () => {
  it('replays the same sequence for the same seed and stays in range', () => {
    const a = createRng(42);
    const b = createRng(42);
    for (let i = 0; i < 1000; i++) {
      const x = a.next();
      expect(b.next()).toBe(x);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
    expect(createRng(1).next()).not.toBe(createRng(2).next());
  });

  it('draws integers inclusive of both ends', () => {
    const rng = createRng(7);
    const seen = new Set<number>();
    for (let i = 0; i < 500; i++) seen.add(rng.int(1, 3));
    expect([...seen].sort()).toEqual([1, 2, 3]);
  });
});

describe('slotStarts', () => {
  it('starts one slot per interval in [from, to) with at most ±30% jitter, in order', () => {
    const starts = slotStarts(createRng(3), 1000, 2500, 10_000);
    const k0 = firstSlot(1000, 2500);
    expect(k0).toBe(3);
    expect(starts).toHaveLength(7);
    starts.forEach((start, i) => {
      expect(Math.abs(start - (k0 + i) * 1000)).toBeLessThanOrEqual(300);
      if (i > 0) expect(start).toBeGreaterThan(starts[i - 1]!);
    });
  });

  it('rejects a non-positive interval', () => {
    expect(() => slotStarts(createRng(1), 0, 0, 1000)).toThrow(RangeError);
  });

  it('rejects an infinite bound instead of looping', () => {
    expect(() => slotStarts(createRng(1), 1000, 0, Infinity)).toThrow(RangeError);
  });
});

describe('declines', () => {
  it('declines one slot in every 1 / share with a whole-number period', () => {
    const declined = Array.from({ length: 100 }, (_, k) => isDeclinedSlot(k, 0, 0.1));
    expect(declined.filter(Boolean)).toHaveLength(10);
    expect(declined.slice(0, 10).filter(Boolean)).toHaveLength(1);
  });

  it('rejects a share outside (0, 1)', () => {
    expect(() => createDeclineRule(createRng(1), 0)).toThrow(RangeError);
    expect(() => createDeclineRule(createRng(1), 1)).toThrow(RangeError);
  });

  it('declines about 3% of 10,000 slots at the default share', () => {
    const rule = createDeclineRule(createRng(9), 0.03);
    let count = 0;
    for (let k = 0; k < 10_000; k++) if (rule(k)) count++;
    expect(Math.abs(count - 300)).toBeLessThanOrEqual(1);
  });
});
