/** A seeded source of uniform numbers, so schedules and plans can be replayed and property-tested. */
export interface Rng {
  /** Uniform in [0, 1). */
  next(): number;
  /** Uniform in [min, max). */
  uniform(min: number, max: number): number;
  /** Uniform integer in [min, max], both inclusive. */
  int(min: number, max: number): number;
}

/** mulberry32: small, fast and good enough for traffic jitter; not for anything secret. */
export function createRng(seed: number): Rng {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    uniform: (min, max) => min + next() * (max - min),
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
  };
}

export const JITTER_SHARE = 0.3;

/** The first slot whose nominal start (k × intervalMs) is at or after fromMs. */
export function firstSlot(intervalMs: number, fromMs: number): number {
  return Math.ceil(fromMs / intervalMs);
}

/**
 * Start times of every slot k whose nominal start k × intervalMs lies in [fromMs, toMs), each moved by a jitter
 * uniform in ±30% of the interval. Element i belongs to slot firstSlot(intervalMs, fromMs) + i. The jitter is
 * below half an interval, so the starts stay in slot order.
 */
export function slotStarts(rng: Rng, intervalMs: number, fromMs: number, toMs: number): number[] {
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    throw new RangeError(`intervalMs must be a positive finite number, got ${intervalMs}`);
  }
  // An infinite bound would loop forever.
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) {
    throw new RangeError(`fromMs and toMs must be finite, got ${fromMs} and ${toMs}`);
  }
  const jitter = JITTER_SHARE * intervalMs;
  const starts: number[] = [];
  for (let k = firstSlot(intervalMs, fromMs); k * intervalMs < toMs; k++) {
    starts.push(k * intervalMs + rng.uniform(-jitter, jitter));
  }
  return starts;
}

function assertShare(share: number): void {
  if (!(share > 0 && share < 1)) throw new RangeError(`share must be in (0, 1), got ${share}`);
}

/**
 * Slot k declines exactly when floor((k + phase) × share) steps up from slot k − 1, which spreads declines evenly:
 * any n consecutive slots hold at most ceil(n × share) + 1 of them.
 */
export function isDeclinedSlot(slot: number, phase: number, share: number): boolean {
  return Math.floor((slot + phase) * share) > Math.floor((slot - 1 + phase) * share);
}

/** Draws the phase once, in [0, 1 / share), and returns the decline rule for every buyer slot. */
export function createDeclineRule(rng: Rng, share: number): (slot: number) => boolean {
  assertShare(share);
  const phase = rng.next() / share;
  return (slot) => isDeclinedSlot(slot, phase, share);
}
