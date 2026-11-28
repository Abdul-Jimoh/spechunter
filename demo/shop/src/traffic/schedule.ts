// Type-only imports are erased at compile time; planSession is the one runtime import, and session.ts imports only
// the Rng type from here, so there is no runtime cycle.
import { planSession, type ProductRef, type Step, type TrafficConfig } from './session.js';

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

/** Time allowed for each request a buyer sends up to and including the checkout that triggers the charge. */
export const REQUEST_ALLOWANCE_MS = 250;

/** Nominal milliseconds between consecutive buyer slots at the configured checkouts per minute. */
export function buyerIntervalMs(config: TrafficConfig): number {
  return 60_000 / config.checkoutsPerMinute;
}

/**
 * The buyer cadence's random streams, split from one seeded RNG in a fixed order: the decline phase (one draw),
 * then the seed of the jitter stream, then the seed of the plan stream. Keeping jitter and plans on separate streams
 * means slot k always gets the k-th jitter and the k-th plan counted from the first slot, however the caller chunks
 * its time range, so the generator can schedule slot by slot and still match chargeTimes. Plans are drawn for
 * declined slots too, so a decline never shifts later plans.
 */
export interface BuyerStreams {
  readonly isDeclined: (slot: number) => boolean;
  readonly jitter: Rng;
  readonly plans: Rng;
}

export function splitBuyerStreams(rng: Rng, declineShare: number): BuyerStreams {
  const isDeclined = createDeclineRule(rng, declineShare);
  const jitter = createRng(rng.int(0, 0xffffffff));
  const plans = createRng(rng.int(0, 0xffffffff));
  return { isDeclined, jitter, plans };
}

/** Planned delay from a buyer's slot start to its charge: every pause plus one allowance per request sent. */
export function plannedChargeOffsetMs(steps: readonly Step[]): number {
  const checkout = steps.findIndex((s) => s.request.kind === 'checkout');
  if (checkout < 0) throw new RangeError('plannedChargeOffsetMs needs a plan with a checkout step');
  let offset = 0;
  for (let i = 0; i <= checkout; i++) offset += (steps[i] as Step).pauseMs + REQUEST_ALLOWANCE_MS;
  return offset;
}

// planSession draws the same number of values whatever the product list (each pick and word index is one draw),
// and its pauses never depend on the products, so one placeholder gives the same timings as the shop's catalog.
const TIMING_PRODUCTS: readonly ProductRef[] = [{ id: 'timing', name: 'timing' }];

/**
 * Planned charge times of every non-declined buyer whose slot's nominal start lies in [fromMs, toMs), in slot order.
 * The streams come from splitBuyerStreams(rng, config.declineShare); each buyer's plan is planSession itself, so the
 * times follow the generator's plans exactly. A charge may land after toMs.
 */
export function chargeTimes(rng: Rng, config: TrafficConfig, fromMs: number, toMs: number): number[] {
  const streams = splitBuyerStreams(rng, config.declineShare);
  const intervalMs = buyerIntervalMs(config);
  const starts = slotStarts(streams.jitter, intervalMs, fromMs, toMs);
  const first = firstSlot(intervalMs, fromMs);
  const times: number[] = [];
  starts.forEach((start, i) => {
    const plan = planSession(streams.plans, 'buyer', TIMING_PRODUCTS, config);
    if (!streams.isDeclined(first + i)) times.push(start + plannedChargeOffsetMs(plan));
  });
  return times;
}
