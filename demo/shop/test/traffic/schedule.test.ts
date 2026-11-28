import { describe, expect, it } from 'vitest';
import {
  REQUEST_ALLOWANCE_MS,
  buyerIntervalMs,
  chargeTimes,
  createDeclineRule,
  createRng,
  firstSlot,
  isDeclinedSlot,
  plannedChargeOffsetMs,
  slotStarts,
  splitBuyerStreams,
} from '../../src/traffic/schedule.js';
import { DEFAULT_TRAFFIC_CONFIG, planSession } from '../../src/traffic/session.js';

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

describe('chargeTimes', () => {
  const products = [
    { id: 'bananas', name: 'Bananas' },
    { id: 'yellow-onions', name: 'Yellow onions' },
    { id: 'red-peppers', name: 'Red bell peppers' },
  ];

  it('agrees with planSession on the shop catalog for a fixed seed', () => {
    const config = DEFAULT_TRAFFIC_CONFIG;
    const fromMs = 0;
    const toMs = 120_000;
    const actual = chargeTimes(createRng(2026), config, fromMs, toMs);

    const streams = splitBuyerStreams(createRng(2026), config.declineShare);
    const intervalMs = buyerIntervalMs(config);
    const starts = slotStarts(streams.jitter, intervalMs, fromMs, toMs);
    const expected: number[] = [];
    let declined = 0;
    starts.forEach((start, i) => {
      const steps = planSession(streams.plans, 'buyer', products, config);
      const checkout = steps.length - 1;
      expect(steps[checkout]?.request.kind).toBe('checkout');
      const pauses = steps.reduce((sum, s) => sum + s.pauseMs, 0);
      if (streams.isDeclined(i)) declined++;
      else expected.push(start + pauses + REQUEST_ALLOWANCE_MS * steps.length);
    });

    expect(starts).toHaveLength(180);
    expect(declined).toBeGreaterThan(0);
    expect(actual).toEqual(expected);
  });

  it('is the same however the caller splits the slots', () => {
    const config = { ...DEFAULT_TRAFFIC_CONFIG, checkoutsPerMinute: 60 };
    const whole = chargeTimes(createRng(5), config, 0, 20_000);
    const streams = splitBuyerStreams(createRng(5), config.declineShare);
    const pieced: number[] = [];
    for (let k = 0; k < 20; k++) {
      const [start] = slotStarts(streams.jitter, 1000, k * 1000, (k + 1) * 1000);
      const plan = planSession(streams.plans, 'buyer', products, config);
      if (!streams.isDeclined(k)) pieced.push((start as number) + plannedChargeOffsetMs(plan));
    }
    expect(pieced).toEqual(whole);
  });

  it('puts each charge between 800 ms and 7250 ms plus jitter after its nominal slot', () => {
    const config = DEFAULT_TRAFFIC_CONFIG;
    const intervalMs = buyerIntervalMs(config);
    const times = chargeTimes(createRng(11), config, 0, 600_000);
    expect(times.length).toBeGreaterThan(800);
    expect(Math.min(...times)).toBeGreaterThanOrEqual(800 - 0.3 * intervalMs);
    expect(Math.max(...times)).toBeLessThanOrEqual(600_000 + 7250 + 0.3 * intervalMs);
  });

  it('rejects a plan without a checkout', () => {
    const browse = planSession(createRng(1), 'browser', products, DEFAULT_TRAFFIC_CONFIG);
    expect(() => plannedChargeOffsetMs(browse)).toThrow(RangeError);
  });
});
