import type { Rng } from './schedule.js';

/** A product as the Traffic_Generator reads it from the shop's home page. */
export interface ProductRef {
  readonly id: string;
  readonly name: string;
}

export type SessionKind = 'buyer' | 'browser';

export interface TrafficConfig {
  readonly shopUrl: string;
  readonly checkoutsPerMinute: number;
  readonly browsersPerMinute: number;
  readonly declineShare: number;
  readonly maxInFlight: number;
  /** Pause before every step but the first, uniform in [pauseMinMs, pauseMaxMs). */
  readonly pauseMinMs: number;
  readonly pauseMaxMs: number;
}

export const DEFAULT_TRAFFIC_CONFIG: TrafficConfig = {
  shopUrl: 'http://127.0.0.1:3000',
  checkoutsPerMinute: 90,
  browsersPerMinute: 20,
  declineShare: 0.03,
  maxInFlight: 200,
  pauseMinMs: 300,
  pauseMaxMs: 1500,
};

export const BUYER_PAGES = { min: 1, max: 3 } as const;
export const BROWSER_PAGES = { min: 1, max: 4 } as const;
export const BUYER_SEARCH_PROBABILITY = 0.3;
export const BROWSER_SEARCH_PROBABILITY = 0.6;

/** What one step asks of the shop. Only public shop routes; the admin endpoint is never planned. */
export type StepRequest =
  | { readonly kind: 'product'; readonly method: 'GET'; readonly path: string; readonly productId: string }
  | { readonly kind: 'search'; readonly method: 'GET'; readonly path: string; readonly query: string }
  | {
      readonly kind: 'checkout';
      readonly method: 'POST';
      readonly path: '/checkout';
      readonly productId: string;
      /** A random approving test card; the runner swaps in a declining card for declined slots. */
      readonly cardNumber: string;
    };

export interface Step {
  /** Wait before sending this step's request; 0 for the first step. */
  readonly pauseMs: number;
  readonly request: StepRequest;
}

const CARD_PREFIX = '4111';
const CARD_RANDOM_DIGITS = 12;

/**
 * Plans one Shopper_Session. RNG draw order, which chargeTimes relies on:
 *   1. page count (rng.int)
 *   2. for each product page: its pause (rng.uniform, not for the first page), then the product index (rng.int)
 *   3. the search coin (rng.next); when searching: its pause, the product index, then the word index
 *   4. buyers only: the checkout pause, then 12 card digits (rng.int each)
 * The checkout buys the last product page viewed.
 */
export function planSession(
  rng: Rng,
  kind: SessionKind,
  products: readonly ProductRef[],
  config: TrafficConfig,
): Step[] {
  // A URL client resolves "." and ".." as dot segments even when percent-encoded, so their product page would hit
  // another route; such products are never planned.
  const addressable = products.filter((p) => p.id !== '.' && p.id !== '..');
  if (addressable.length === 0) throw new RangeError('planSession needs at least one product with an addressable id');
  const pause = (): number => rng.uniform(config.pauseMinMs, config.pauseMaxMs);
  const pick = (): ProductRef => addressable[rng.int(0, addressable.length - 1)] as ProductRef;

  const pages = kind === 'buyer' ? BUYER_PAGES : BROWSER_PAGES;
  const pageCount = rng.int(pages.min, pages.max);
  const steps: Step[] = [];
  let lastViewed: ProductRef | undefined;
  for (let i = 0; i < pageCount; i++) {
    const pauseMs = i === 0 ? 0 : pause();
    const product = pick();
    lastViewed = product;
    steps.push({
      pauseMs,
      request: { kind: 'product', method: 'GET', path: `/products/${encodeURIComponent(product.id)}`, productId: product.id },
    });
  }

  const searchProbability = kind === 'buyer' ? BUYER_SEARCH_PROBABILITY : BROWSER_SEARCH_PROBABILITY;
  if (rng.next() < searchProbability) {
    const pauseMs = pause();
    const words = searchWords(pick().name);
    const query = words[rng.int(0, words.length - 1)] as string;
    steps.push({
      pauseMs,
      request: { kind: 'search', method: 'GET', path: `/search?q=${encodeURIComponent(query)}`, query },
    });
  }

  if (kind === 'buyer') {
    const pauseMs = pause();
    let cardNumber = CARD_PREFIX;
    for (let i = 0; i < CARD_RANDOM_DIGITS; i++) cardNumber += String(rng.int(0, 9));
    steps.push({
      pauseMs,
      request: { kind: 'checkout', method: 'POST', path: '/checkout', productId: (lastViewed as ProductRef).id, cardNumber },
    });
  }
  return steps;
}

/** The words of a product name; the whole name when it has no separable word. */
export function searchWords(name: string): string[] {
  const words = name.split(/\s+/).filter((w) => w !== '');
  return words.length > 0 ? words : [name];
}
