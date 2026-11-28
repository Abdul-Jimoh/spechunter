// Feature: demo-shop, Property 8: Session plans stay on the shop's public routes
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { matchRoute } from '../../src/server.js';
import { createRng } from '../../src/traffic/schedule.js';
import {
  BROWSER_PAGES,
  BUYER_PAGES,
  DEFAULT_TRAFFIC_CONFIG,
  planSession,
  searchWords,
  type ProductRef,
  type SessionKind,
} from '../../src/traffic/session.js';

/** **Validates: Requirements 8.2, 8.6** */
const RUNS = { numRuns: 200 };

// Strings that need URL encoding or that a URL parser treats specially when left raw.
const awkward = fc.constantFrom('.', '..', 'a/b', '?x', '#x', '%', '%2F', 'a b', 'é', '🍌', '+', '&q=1', '\\');
const idArb = fc.oneof(awkward, fc.string({ minLength: 1, maxLength: 12, unit: 'grapheme' }));
const nameArb = fc.oneof(
  awkward,
  fc.string({ maxLength: 20, unit: 'grapheme' }),
  fc.array(fc.string({ minLength: 1, maxLength: 6 }), { minLength: 1, maxLength: 4 }).map((w) => w.join(' ')),
);
const productsArb = fc.uniqueArray(fc.record({ id: idArb, name: nameArb }), {
  minLength: 1,
  maxLength: 8,
  selector: (p) => p.id,
}).filter((ps) => ps.some((p) => p.id !== '.' && p.id !== '..'));
const kindArb = fc.constantFrom<SessionKind>('buyer', 'browser');

/** Resolves a planned path the way the generator's HTTP client will, then routes it as the shop does. */
function route(path: string) {
  const url = new URL(path, DEFAULT_TRAFFIC_CONFIG.shopUrl);
  return { url, match: matchRoute(url.pathname) };
}

describe('Property 8: session plans stay on the shop public routes', () => {
  it('targets only product, search and checkout routes with listed products, within the planned counts and pauses', () => {
    fc.assert(
      fc.property(fc.integer(), kindArb, productsArb, (seed, kind, products: ProductRef[]) => {
        const steps = planSession(createRng(seed), kind, products, DEFAULT_TRAFFIC_CONFIG);
        const ids = new Set(products.map((p) => p.id));
        const words = new Set(products.flatMap((p) => searchWords(p.name)));

        let pages = 0;
        let searches = 0;
        let lastViewed: string | undefined;
        steps.forEach((step, i) => {
          const req = step.request;
          expect(req.path.startsWith('/admin')).toBe(false);
          const { url, match } = route(req.path);
          expect(match).toBeDefined();
          expect(match?.template.startsWith('/admin')).toBe(false);

          if (i === 0) expect(step.pauseMs).toBe(0);
          else {
            expect(step.pauseMs).toBeGreaterThanOrEqual(DEFAULT_TRAFFIC_CONFIG.pauseMinMs);
            expect(step.pauseMs).toBeLessThan(DEFAULT_TRAFFIC_CONFIG.pauseMaxMs);
          }

          switch (req.kind) {
            case 'product':
              // Product pages come first, before any search or checkout.
              expect(searches).toBe(0);
              expect(req.method).toBe('GET');
              expect(match?.template).toBe('/products/:id');
              expect(match?.param).toBe(req.productId);
              expect(ids.has(req.productId)).toBe(true);
              pages++;
              lastViewed = req.productId;
              break;
            case 'search':
              expect(req.method).toBe('GET');
              expect(match?.template).toBe('/search');
              expect(url.searchParams.get('q')).toBe(req.query);
              expect(words.has(req.query)).toBe(true);
              searches++;
              break;
            case 'checkout':
              expect(kind).toBe('buyer');
              expect(i).toBe(steps.length - 1);
              expect(req.method).toBe('POST');
              expect(match?.template).toBe('/checkout');
              expect(req.productId).toBe(lastViewed);
              expect(req.cardNumber).toMatch(/^\d{16}$/);
              break;
          }
        });

        const bounds = kind === 'buyer' ? BUYER_PAGES : BROWSER_PAGES;
        expect(pages).toBeGreaterThanOrEqual(bounds.min);
        expect(pages).toBeLessThanOrEqual(bounds.max);
        expect(searches).toBeLessThanOrEqual(1);
        expect(steps.at(-1)?.request.kind === 'checkout').toBe(kind === 'buyer');
      }),
      RUNS,
    );
  });
});
