import { describe, expect, it } from 'vitest';
import { createRng } from '../../src/traffic/schedule.js';
import { DEFAULT_TRAFFIC_CONFIG, planSession, searchWords, type ProductRef } from '../../src/traffic/session.js';

const products: ProductRef[] = [
  { id: 'bananas', name: 'Bananas' },
  { id: 'yellow-onions', name: 'Yellow onions' },
  { id: 'cherry-tomatoes', name: 'Cherry tomatoes' },
];

describe('planSession', () => {
  it('plans a buyer as 1-3 product pages, an optional search and a checkout of the last viewed product', () => {
    for (let seed = 0; seed < 200; seed++) {
      const steps = planSession(createRng(seed), 'buyer', products, DEFAULT_TRAFFIC_CONFIG);
      const pages = steps.filter((s) => s.request.kind === 'product');
      expect(pages.length).toBeGreaterThanOrEqual(1);
      expect(pages.length).toBeLessThanOrEqual(3);
      const last = steps.at(-1)?.request;
      expect(last?.kind).toBe('checkout');
      const lastPage = pages.at(-1)?.request;
      if (last?.kind === 'checkout' && lastPage?.kind === 'product') {
        expect(last.productId).toBe(lastPage.productId);
        expect(last.cardNumber).toMatch(/^\d{16}$/);
        expect(last.cardNumber).not.toBe('4000000000000002');
      }
      expect(steps[0]?.pauseMs).toBe(0);
      for (const s of steps.slice(1)) {
        expect(s.pauseMs).toBeGreaterThanOrEqual(300);
        expect(s.pauseMs).toBeLessThan(1500);
      }
    }
  });

  it('plans a browser as 1-4 product pages and never a checkout', () => {
    const counts = new Set<number>();
    for (let seed = 0; seed < 200; seed++) {
      const steps = planSession(createRng(seed), 'browser', products, DEFAULT_TRAFFIC_CONFIG);
      expect(steps.some((s) => s.request.kind === 'checkout')).toBe(false);
      counts.add(steps.filter((s) => s.request.kind === 'product').length);
    }
    expect([...counts].sort()).toEqual([1, 2, 3, 4]);
  });

  it('searches with roughly the configured probability, using words from product names', () => {
    const words = new Set(products.flatMap((p) => searchWords(p.name)));
    const share = (kind: 'buyer' | 'browser'): number => {
      let searches = 0;
      for (let seed = 0; seed < 2000; seed++) {
        const search = planSession(createRng(seed), kind, products, DEFAULT_TRAFFIC_CONFIG).find(
          (s) => s.request.kind === 'search',
        );
        if (search?.request.kind === 'search') {
          searches++;
          expect(words.has(search.request.query)).toBe(true);
          expect(search.request.path).toBe(`/search?q=${encodeURIComponent(search.request.query)}`);
        }
      }
      return searches / 2000;
    };
    expect(share('buyer')).toBeCloseTo(0.3, 1);
    expect(share('browser')).toBeCloseTo(0.6, 1);
  });

  it('is deterministic for a seed', () => {
    const a = planSession(createRng(42), 'buyer', products, DEFAULT_TRAFFIC_CONFIG);
    const b = planSession(createRng(42), 'buyer', products, DEFAULT_TRAFFIC_CONFIG);
    expect(a).toEqual(b);
  });

  it('rejects an empty product list', () => {
    expect(() => planSession(createRng(1), 'buyer', [], DEFAULT_TRAFFIC_CONFIG)).toThrow(RangeError);
  });

  it('never plans a product whose id is a dot segment, since its URL would resolve to another route', () => {
    const dots: ProductRef[] = [
      { id: '.', name: 'Dot' },
      { id: '..', name: 'Dots' },
    ];
    expect(() => planSession(createRng(1), 'buyer', dots, DEFAULT_TRAFFIC_CONFIG)).toThrow(RangeError);
    for (let seed = 0; seed < 50; seed++) {
      const steps = planSession(createRng(seed), 'buyer', [...dots, ...products], DEFAULT_TRAFFIC_CONFIG);
      for (const s of steps) {
        if (s.request.kind !== 'search') expect(['.', '..']).not.toContain(s.request.productId);
      }
    }
  });
});
