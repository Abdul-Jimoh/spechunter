import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { handleApiRequest, type ApiDeps, type ApiResponse } from '../../src/api/handler.js';
import {
  QUERY_PARAMETERS,
  queryCaseArb,
  seedPlanArb,
  seedStore,
  traceIdSegmentArb,
  violationIdSegmentArb,
  type QueryCase,
  type SegmentCase,
} from './arbitraries.js';
// Feature: bugfix-and-mcp, Property 5: Query and path parameters are validated and named
// **Validates: Requirements 4.6, 4.12, 8.5**
const RUNS = { numRuns: 200 };
const TOKEN = 'params-token';

type RouteCase =
  | { kind: 'list'; query: QueryCase }
  | { kind: 'violation'; segment: SegmentCase; pick: number; query: QueryCase }
  | { kind: 'trace'; segment: SegmentCase; pick: number; query: QueryCase };

// `GET /api/v1/violations/{id}` takes no query parameters, so every entry is offending there.
const violationQueryArb: fc.Arbitrary<QueryCase> = queryCaseArb('checks').map((q) => ({
  ...q,
  offending: [...new Set(q.entries.map(([name]) => name))],
}));

const routeCaseArb: fc.Arbitrary<RouteCase> = fc.oneof(
  queryCaseArb('checks').map((query) => ({ kind: 'list' as const, query })),
  queryCaseArb('violations').map((query) => ({ kind: 'list' as const, query })),
  fc
    .record({ segment: violationIdSegmentArb, pick: fc.nat(), query: fc.oneof(fc.constant(undefined), violationQueryArb) })
    .map(({ segment, pick, query }) => ({
      kind: 'violation' as const,
      segment,
      pick,
      query: query ?? { endpoint: 'checks' as const, entries: [], search: '', offending: [] },
    })),
  fc
    .record({ segment: traceIdSegmentArb, pick: fc.nat(), query: queryCaseArb('trace') })
    .map(({ segment, pick, query }) => ({ kind: 'trace' as const, segment, pick, query })),
);

function parseError(response: ApiResponse): { parameter?: unknown } {
  return (JSON.parse(response.body) as { error: { parameter?: unknown } }).error;
}

describe('Property 5: parameter validation', () => {
  it('answers 200 for valid parameters and 400 naming an offending one otherwise', () => {
    fc.assert(
      fc.property(seedPlanArb({ maxChecks: 3, maxSpans: 6, maxSteps: 6 }), routeCaseArb, (plan, rc) => {
        const seeded = seedStore(plan);
        try {
          const deps: ApiDeps = {
            reader: seeded.store.reader,
            heldChecks: () => seeded.heldChecks,
            apiToken: TOKEN,
            cwd: '/abs/repo',
            log: { info: () => {}, error: () => {} },
          };

          let path: string;
          let offending = [...rc.query.offending];
          if (rc.kind === 'list') {
            path = rc.query.endpoint === 'checks' ? '/api/v1/checks' : '/api/v1/violations';
          } else if (rc.kind === 'violation') {
            // A valid id is mapped onto a stored Violation, so a valid request has something to return.
            const ids = seeded.violations().map((v) => v.id);
            const segment = rc.segment.valid && ids.length > 0 ? String(ids[rc.pick % ids.length]) : rc.segment.segment;
            if (!rc.segment.valid) offending.push('id');
            path = `/api/v1/violations/${segment}`;
          } else {
            const traceIds = [...new Set(plan.spans.map((s) => s.traceId))].sort();
            const segment =
              rc.segment.valid && traceIds.length > 0 ? traceIds[rc.pick % traceIds.length]! : rc.segment.segment;
            if (!rc.segment.valid) offending.push('traceId');
            path = `/api/v1/traces/${segment}`;
          }
          offending = [...new Set(offending)];
          const url = rc.query.search === '' ? path : `${path}?${rc.query.search}`;

          const response = handleApiRequest({ method: 'GET', url, authorization: `Bearer ${TOKEN}` }, deps);

          if (offending.length > 0) {
            expect(response.status).toBe(400);
            expect(offending).toContain(parseError(response).parameter);
            return;
          }
          // A valid path segment with nothing stored behind it is the only other answer (4.7).
          const nothingStored =
            (rc.kind === 'violation' && seeded.violations().length === 0) ||
            (rc.kind === 'trace' && plan.spans.length === 0);
          expect(response.status).toBe(nothingStored ? 404 : 200);
          if (rc.kind === 'list') {
            for (const [name] of rc.query.entries) expect(QUERY_PARAMETERS[rc.query.endpoint]).toContain(name);
          }
        } finally {
          seeded.store.close();
        }
      }),
      RUNS,
    );
  });
});
