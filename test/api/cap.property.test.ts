import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { handleApiRequest, RESPONSE_CAP, type ApiDeps } from '../../src/api/handler.js';
import { utf8Length } from '../../src/api/paging.js';
import { VALUE_CAP } from '../../src/evidence/guard.js';
import { SPEC_NAME_POOL, CRITERION_POOL, seedPlanArb, seedStore, type SeededStore } from './arbitraries.js';
// Feature: bugfix-and-mcp, Property 8: Every response fits the Response_Cap
// **Validates: Requirements 4.16, 4.17, 4.19**
const RUNS = { numRuns: 150 };
const TOKEN = 'cap-property-token';
const PAGES_WALKED = 3;

type Body = { items: unknown[]; nextCursor?: string };

interface RequestCase {
  endpoint: 'checks' | 'violations' | 'trace';
  params: [string, string][];
  /** Index into the seeded trace ids, for the trace endpoint. */
  traceIndex: number;
}

const requestArb: fc.Arbitrary<RequestCase> = fc.oneof(
  fc.record({
    endpoint: fc.constant('checks' as const),
    params: fc
      .record(
        { spec: fc.constantFrom(...SPEC_NAME_POOL), criterion: fc.constantFrom(...CRITERION_POOL), limit: fc.integer({ min: 1, max: 8 }) },
        { requiredKeys: [] },
      )
      .map((p) => Object.entries(p).map(([k, v]): [string, string] => [k, String(v)])),
    traceIndex: fc.constant(0),
  }),
  fc.record({
    endpoint: fc.constant('violations' as const),
    params: fc
      .record(
        {
          status: fc.constantFrom('open', 'closed', 'all'),
          spec: fc.constantFrom(...SPEC_NAME_POOL),
          since: fc.constantFrom(0, 1_700_000_005_000),
          limit: fc.integer({ min: 1, max: 8 }),
        },
        { requiredKeys: [] },
      )
      .map((p) => Object.entries(p).map(([k, v]): [string, string] => [k, String(v)])),
    traceIndex: fc.constant(0),
  }),
  fc.record({
    endpoint: fc.constant('trace' as const),
    params: fc
      .option(fc.integer({ min: 1, max: 8 }), { nil: undefined })
      .map((limit): [string, string][] => (limit === undefined ? [] : [['limit', String(limit)]])),
    traceIndex: fc.nat(),
  }),
);

// Small caps force cuts and single oversized items; an occasional large one leaves pages whole.
// The floor is above the largest empty page (the trace envelope, about 60 bytes): below it not even
// an empty page fits, which no handler can meet and the real 1 MiB cap never comes near.
const capArb = fc.oneof(
  { arbitrary: fc.integer({ min: 100, max: 600 }), weight: 3 },
  { arbitrary: fc.integer({ min: 600, max: 6000 }), weight: 3 },
  { arbitrary: fc.constant(RESPONSE_CAP), weight: 1 },
);

function pathOf(request: RequestCase, seeded: SeededStore): string | undefined {
  if (request.endpoint === 'checks') return '/api/v1/checks';
  if (request.endpoint === 'violations') return '/api/v1/violations';
  const traceIds = [...new Set(seeded.plan.spans.map((s) => s.traceId))].sort();
  if (traceIds.length === 0) return undefined;
  return `/api/v1/traces/${traceIds[request.traceIndex % traceIds.length]}`;
}

function get(deps: ApiDeps, path: string, params: [string, string][], cursor: string | undefined) {
  const entries = cursor === undefined ? params : [...params, ['cursor', cursor] as [string, string]];
  const search = new URLSearchParams(entries).toString();
  return handleApiRequest({ method: 'GET', url: search === '' ? path : `${path}?${search}`, authorization: `Bearer ${TOKEN}` }, deps);
}

/** Every string in a value, with the code-point length of each. */
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) strings(v, out);
  else if (value !== null && typeof value === 'object') for (const v of Object.values(value)) strings(v, out);
  return out;
}

describe('Property 8: response cap', () => {
  it('keeps every page within the cap, or returns one oversized item with capped telemetry', () => {
    fc.assert(
      fc.property(
        seedPlanArb({ adversarial: true, maxChecks: 4, maxSpans: 12, maxSteps: 8 }),
        requestArb,
        capArb,
        (plan, request, cap) => {
          const seeded = seedStore(plan);
          try {
            const path = pathOf(request, seeded);
            if (path === undefined) return;
            const base = {
              reader: seeded.store.reader,
              heldChecks: () => seeded.heldChecks,
              apiToken: TOKEN,
              cwd: '/abs/repo',
              log: { info: () => {}, error: () => {} },
            };
            const capped: ApiDeps = { ...base, responseCap: cap };
            const uncapped: ApiDeps = { ...base, responseCap: Number.MAX_SAFE_INTEGER };

            let cursor: string | undefined;
            for (let page = 0; page < PAGES_WALKED; page++) {
              const response = get(capped, path, request.params, cursor);
              expect(response.status).toBe(200);
              const body = JSON.parse(response.body) as Body;

              // The same request with no cap is the oracle for what the page may hold.
              const reference = JSON.parse(get(uncapped, path, request.params, cursor).body) as Body;
              expect(body.items).toEqual(reference.items.slice(0, body.items.length));
              const more = body.items.length < reference.items.length || reference.nextCursor !== undefined;
              expect(body.nextCursor !== undefined).toBe(more);

              const size = utf8Length(response.body);
              if (size > cap) {
                // Over the cap only as one item alone, with its Telemetry_Values cut (4.17).
                expect(body.items).toHaveLength(1);
                for (const s of strings(body.items[0])) {
                  expect(Array.from(s).length).toBeLessThanOrEqual(VALUE_CAP);
                }
              }
              if (body.nextCursor === undefined) break;
              expect(body.items.length).toBeGreaterThan(0);
              cursor = body.nextCursor;
            }
          } finally {
            seeded.store.close();
          }
        },
      ),
      RUNS,
    );
  });
});
