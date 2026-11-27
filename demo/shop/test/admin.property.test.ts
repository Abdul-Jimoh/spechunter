// Feature: demo-shop, Property 4: The admin endpoint accepts exactly the bearer token
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAdminHandler, isAuthorized, type AdminRequest, type BodyResult } from '../src/admin.js';
import { openShopDatabase, type ShopDatabase } from '../src/db.js';
import { openFaultStore, type FaultStore } from '../src/faults.js';

/** **Validates: Requirements 7.5, 7.7, 7.8** */

const SEED = fileURLToPath(new URL('../data/catalog.json', import.meta.url));
const RUNS = { numRuns: 200 };

const tokenArb = fc.string({ minLength: 1, maxLength: 40 });

/** Headers close to `Bearer <token>`, plus the exact header and arbitrary strings. */
function headerNear(token: string): fc.Arbitrary<string | undefined> {
  const exact = `Bearer ${token}`;
  const ch = fc.string({ minLength: 1, maxLength: 3 });
  const space = fc.constantFrom(' ', '  ', '\t');
  return fc.oneof(
    fc.constant(exact),
    fc.constant(undefined),
    fc.constant(''),
    fc.constant(token),
    fc.constant('Bearer '),
    ch.map((c) => c + exact),
    ch.map((c) => exact + c),
    space.map((s) => s + exact),
    space.map((s) => exact + s),
    space.map((s) => `Bearer${s}${token}`),
    fc.constantFrom('bearer', 'BEARER', 'BeArEr').map((scheme) => `${scheme} ${token}`),
    fc.constantFrom('Basic', 'Token', 'Digest', 'Bearer:').map((scheme) => `${scheme} ${token}`),
    fc.constant(`Bearer ${token.toUpperCase()}`),
    fc.constant(`Bearer ${token.toLowerCase()}`),
    fc.nat(token.length - 1).map((i) => `Bearer ${token.slice(0, i)}${token.slice(i + 1)}`),
    fc
      .tuple(fc.nat(token.length - 1), fc.char())
      .map(([i, c]) => `Bearer ${token.slice(0, i)}${c}${token.slice(i + 1)}`),
    fc.string({ maxLength: 50 }),
  );
}

const caseArb = tokenArb.chain((token) => headerNear(token).map((header) => ({ token, header })));

describe('Property 4: the admin endpoint accepts exactly the bearer token', () => {
  it('isAuthorized is true exactly for `Bearer <token>`', () => {
    fc.assert(
      fc.property(caseArb, ({ token, header }) => {
        expect(isAuthorized(header, token)).toBe(header === `Bearer ${token}`);
      }),
      RUNS,
    );
  });

  it('isAuthorized is always false with no token configured', () => {
    fc.assert(
      fc.property(fc.constantFrom(undefined, ''), fc.option(fc.string({ maxLength: 50 }), { nil: undefined }), (token, header) => {
        expect(isAuthorized(header, token)).toBe(false);
        expect(isAuthorized('Bearer ', token)).toBe(false);
      }),
      RUNS,
    );
  });

  describe('handler', () => {
    let db: ShopDatabase;
    let faults: FaultStore;
    const logger = { info: () => {}, error: () => {} };

    beforeAll(() => {
      db = openShopDatabase(':memory:', SEED);
      faults = openFaultStore(db);
    });
    afterAll(() => db.close());

    function put(authorization: string | undefined, enabled: boolean) {
      let bodyRead = false;
      const req: AdminRequest = {
        method: 'PUT',
        path: '/admin/faults/slow-db',
        authorization,
        readBody: async (): Promise<BodyResult> => {
          bodyRead = true;
          return { ok: true, text: JSON.stringify({ enabled }) };
        },
      };
      return { req, wasBodyRead: () => bodyRead };
    }

    it('accepts the exact header and answers 401 to every other one without reading the body', async () => {
      await fc.assert(
        fc.asyncProperty(caseArb, fc.boolean(), async ({ token, header }, enabled) => {
          const before = faults.current();
          const p = put(header, enabled);
          const res = await createAdminHandler({ faults, token, logger })(p.req);
          if (header === `Bearer ${token}`) {
            expect(res.status).toBe(200);
            expect(p.wasBodyRead()).toBe(true);
            expect(faults.current()['slow-db']).toBe(enabled);
          } else {
            expect(res.status).toBe(401);
            expect(res.headers['www-authenticate']).toBe('Bearer');
            expect(p.wasBodyRead()).toBe(false);
            expect(faults.current()).toEqual(before);
          }
        }),
        RUNS,
      );
    });

    it('answers 403 to every request when no token is configured, without reading the body', async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom(undefined, ''),
          fc.option(fc.string({ maxLength: 50 }), { nil: undefined }),
          fc.boolean(),
          async (token, header, enabled) => {
            const before = faults.current();
            const p = put(header, enabled);
            const res = await createAdminHandler({ faults, token, logger })(p.req);
            expect(res.status).toBe(403);
            expect(p.wasBodyRead()).toBe(false);
            expect(faults.current()).toEqual(before);
          },
        ),
        RUNS,
      );
    });
  });
});
