// Feature: demo-shop, Property 5: Fault state survives restarts
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  ADMIN_FAULTS_PATH,
  createAdminHandler,
  MAX_ADMIN_BODY_BYTES,
  type AdminRequest,
  type BodyResult,
} from '../src/admin.js';
import { openShopDatabase } from '../src/db.js';
import { FAULT_NAMES, openFaultStore, type FaultName, type FaultState } from '../src/faults.js';
import type { Logger } from '../src/logger.js';

const SEED = fileURLToPath(new URL('../data/catalog.json', import.meta.url));
const quiet: Logger = { info: () => {}, error: () => {} };

type Auth = 'right' | 'wrong' | 'none';
interface Step {
  method: string;
  path: string;
  auth: Auth;
  body: string;
}

const faultName = fc.constantFrom(...FAULT_NAMES);
const auth = fc.constantFrom<Auth>('right', 'right', 'right', 'wrong', 'none');

const validPut = fc.record({
  method: fc.constant('PUT'),
  path: faultName.map((n) => `${ADMIN_FAULTS_PATH}/${n}`),
  auth,
  body: fc.boolean().map((enabled) => JSON.stringify({ enabled })),
});

const badBody = fc.oneof(
  fc.constant(''),
  fc.constant('{"enabled": "true"}'),
  fc.constant('{"enabled": 1}'),
  fc.constant('{"enabled": true, "extra": 1}'),
  fc.constant('[true]'),
  fc.constant('null'),
  fc.constant('{enabled: true}'),
  fc.boolean().map((enabled) => `{"enabled": ${enabled}, "pad": "${'x'.repeat(MAX_ADMIN_BODY_BYTES)}"}`),
  fc.string(),
);

const invalidPut = fc.record({
  method: fc.constant('PUT'),
  path: faultName.map((n) => `${ADMIN_FAULTS_PATH}/${n}`),
  auth,
  body: badBody,
});

const unknownName = fc.record({
  method: fc.constant('PUT'),
  path: fc
    .oneof(fc.constantFrom('Slow-DB', 'slow-db/', 'slow_db', '', 'skip-email/x'), fc.string())
    .filter((n) => !(FAULT_NAMES as readonly string[]).includes(n))
    .map((n) => `${ADMIN_FAULTS_PATH}/${n}`),
  auth,
  body: fc.boolean().map((enabled) => JSON.stringify({ enabled })),
});

const otherRequest = fc.record({
  method: fc.constantFrom('GET', 'POST', 'DELETE', 'PATCH'),
  path: fc.oneof(
    fc.constant(ADMIN_FAULTS_PATH),
    faultName.map((n) => `${ADMIN_FAULTS_PATH}/${n}`),
  ),
  auth,
  body: fc.boolean().map((enabled) => JSON.stringify({ enabled })),
});

const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 4, arbitrary: validPut },
  { weight: 2, arbitrary: invalidPut },
  { weight: 1, arbitrary: unknownName },
  { weight: 1, arbitrary: otherRequest },
);

// Between one and four process lifetimes, each running a batch of requests before the database is closed.
const lifetimes = fc.array(fc.array(step, { maxLength: 12 }), { minLength: 1, maxLength: 4 });
const token = fc.string({ minLength: 1, maxLength: 40 }).filter((t) => t.trim() === t && t !== '');

/** The model of a valid body: at most 1 KiB, a JSON object whose only key is a boolean `enabled`. */
function enabledOf(body: string): boolean | undefined {
  if (Buffer.byteLength(body, 'utf8') > MAX_ADMIN_BODY_BYTES) return undefined;
  try {
    const value: unknown = JSON.parse(body);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
    const keys = Object.keys(value);
    const enabled = (value as { enabled?: unknown }).enabled;
    return keys.length === 1 && keys[0] === 'enabled' && typeof enabled === 'boolean' ? enabled : undefined;
  } catch {
    return undefined;
  }
}

function bodyReader(body: string, onRead: () => void): AdminRequest['readBody'] {
  return async (maxBytes): Promise<BodyResult> => {
    onRead();
    return Buffer.byteLength(body, 'utf8') > maxBytes ? { ok: false, reason: 'too-large' } : { ok: true, text: body };
  };
}

describe('Property 5: Fault state survives restarts', () => {
  it('reopened Fault_State equals the last successful response; rejected requests change nothing', async () => {
    /** Validates: Requirements 7.9, 7.10, 7.11 */
    await fc.assert(
      fc.asyncProperty(token, lifetimes, async (adminToken, runs) => {
        const dir = mkdtempSync(join(tmpdir(), 'shop-faults-prop-'));
        try {
          const dbPath = join(dir, 'shop.db');
          let reported: FaultState = { 'slow-db': false, 'payment-failure': false, 'skip-email': false };

          for (const run of runs) {
            const db = openShopDatabase(dbPath, SEED);
            try {
              const faults = openFaultStore(db);
              expect(faults.current()).toEqual(reported);
              const handler = createAdminHandler({ faults, token: adminToken, logger: quiet });

              for (const s of run) {
                const before = faults.current();
                let bodyRead = false;
                const response = await handler({
                  method: s.method,
                  path: s.path,
                  authorization:
                    s.auth === 'right' ? `Bearer ${adminToken}` : s.auth === 'wrong' ? `Bearer ${adminToken}x` : undefined,
                  readBody: bodyReader(s.body, () => {
                    bodyRead = true;
                  }),
                });

                if (s.auth !== 'right') {
                  expect(response.status).toBe(401);
                  expect(bodyRead).toBe(false);
                }
                if (response.status === 200) {
                  reported = (JSON.parse(response.body) as { faults: FaultState }).faults;
                  expect(reported).toEqual(faults.current());
                } else {
                  expect(faults.current()).toEqual(before);
                }

                const name = s.path.slice(ADMIN_FAULTS_PATH.length + 1) as FaultName;
                const isValid =
                  s.auth === 'right' &&
                  s.method === 'PUT' &&
                  (FAULT_NAMES as readonly string[]).includes(name) &&
                  enabledOf(s.body) !== undefined;
                expect(response.status === 200 && s.method === 'PUT').toBe(isValid);
                if (isValid) expect(reported[name]).toBe(enabledOf(s.body));
              }
            } finally {
              db.close();
            }
          }

          const reopened = openShopDatabase(dbPath, SEED);
          try {
            expect(openFaultStore(reopened).current()).toEqual(reported);
          } finally {
            reopened.close();
          }
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }),
      { numRuns: 100 },
    );
  });
});
