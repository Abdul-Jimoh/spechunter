import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { handleApiRequest, type ApiDeps } from '../../src/api/handler.js';
import type { CompiledCheck } from '../../src/checks/types.js';
import type { TraceSpan } from '../../src/evaluator/types.js';
import {
  applySeedStep,
  CRITERION_POOL,
  seedPlanArb,
  seedStore,
  SPEC_NAME_POOL,
  type SeedPlan,
  type SeededStore,
} from './arbitraries.js';
import { spanIdBytesArb, toHex } from '../otlp/arbitraries.js';

// Feature: bugfix-and-mcp, Property 7: Pages cover exactly the matching items once, in order, under every filter
// **Validates: Requirements 4.11, 4.13, 4.14, 4.18, 6.2, 6.3, 6.4, 6.5, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.9, 8.4**

// One run picks one of three endpoints (trace only when the plan has spans), so 300 runs give each about 100.
const RUNS = { numRuns: 300 };
// Each run seeds a SQLite store and pages through it, so the test takes seconds, and longer under full-suite load
// than Vitest's 5 s default allows.
const TEST_TIMEOUT_MS = 30_000;
const TOKEN = 'paging-token';
const MAX_PAGES = 1000;

// ---------------------------------------------------------------------------
// Expected order and filters, written independently of src/api/views.ts
// ---------------------------------------------------------------------------

function specOf(check: CompiledCheck): string | undefined {
  const m = /\.kiro\/specs\/(.+)\/requirements\.md$/.exec(check.metadata.filePath ?? '');
  return m?.[1];
}

function cmpText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function cmpCriterion(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.min(pa.length, pb.length); i++) if (pa[i] !== pb[i]) return pa[i]! - pb[i]!;
  return pa.length - pb.length || cmpText(a, b);
}

function absentLast<T>(a: T | undefined, b: T | undefined, cmp: (x: T, y: T) => number): number {
  if (a === undefined) return b === undefined ? 0 : 1;
  return b === undefined ? -1 : cmp(a, b);
}

function cmpChecks(a: CompiledCheck, b: CompiledCheck): number {
  return (
    absentLast(specOf(a), specOf(b), cmpText) ||
    absentLast(a.metadata.criterionNumber, b.metadata.criterionNumber, cmpCriterion) ||
    cmpText(a.id, b.id)
  );
}

// ---------------------------------------------------------------------------
// Requests and changes between pages
// ---------------------------------------------------------------------------

interface Mutation {
  /** Evaluations of existing checks: opens, extends and closes. */
  steps: { checkIndex: number; status: 'pass' | 'violation'; gap: number }[];
  /** New stored (not held) checks, copied from existing ones under fresh ids. */
  newChecks: number[];
  /** New spans: in the paged trace or in another one. */
  spans: { spanId: string; startTime: number; duration: number; sameTrace: boolean }[];
}

const mutationArb: fc.Arbitrary<Mutation> = fc.record({
  steps: fc.array(
    fc.record({
      checkIndex: fc.nat(),
      status: fc.constantFrom('pass' as const, 'violation' as const),
      gap: fc.integer({ min: 0, max: 20_000 }),
    }),
    { maxLength: 4 },
  ),
  newChecks: fc.array(fc.nat(), { maxLength: 2 }),
  spans: fc.array(
    fc.record({
      spanId: spanIdBytesArb.map(toHex),
      startTime: fc.integer({ min: 1_700_000_000_000 - 1000, max: 1_700_000_000_000 + 700_000 }),
      duration: fc.integer({ min: 0, max: 5000 }),
      sameTrace: fc.boolean(),
    }),
    { maxLength: 3 },
  ),
});

// Small limits mostly, so most runs take several pages; unset now and then for the default page size.
const limitArb = fc.oneof(
  { arbitrary: fc.constant(undefined), weight: 1 },
  { arbitrary: fc.integer({ min: 1, max: 3 }), weight: 5 },
);

// Unset filters are weighted up, so most cases page through more than a handful of items.
function mostlyUnset<T>(arb: fc.Arbitrary<T>): fc.Arbitrary<T | undefined> {
  return fc.oneof({ arbitrary: fc.constant(undefined), weight: 2 }, { arbitrary: arb, weight: 1 });
}

// Filter values come mostly from the plan's own checks, so a set filter usually matches something; the pools and a
// value no check has cover the rest.
function filterArbs(plan: SeedPlan): { spec: fc.Arbitrary<string | undefined>; criterion: fc.Arbitrary<string | undefined> } {
  const specs = plan.checks.map(specOf).filter((s): s is string => s !== undefined);
  const criteria = plan.checks.map((c) => c.metadata.criterionNumber).filter((c): c is string => c !== undefined);
  const pick = (present: string[], pool: readonly string[], none: string): fc.Arbitrary<string> =>
    present.length === 0
      ? fc.constantFrom(...pool, none)
      : fc.oneof({ arbitrary: fc.constantFrom(...present), weight: 3 }, { arbitrary: fc.constantFrom(...pool, none), weight: 1 });
  return {
    spec: mostlyUnset(pick(specs, SPEC_NAME_POOL, 'no-such-spec')),
    criterion: mostlyUnset(pick(criteria, CRITERION_POOL, '9.9')),
  };
}

type Endpoint =
  | { kind: 'checks'; spec?: string; criterion?: string }
  | { kind: 'violations'; status?: 'open' | 'closed' | 'all'; since?: number; spec?: string; criterion?: string }
  | { kind: 'trace'; traceIndex: number };

function endpointArb(plan: SeedPlan): fc.Arbitrary<Endpoint> {
  const stepTimes = plan.steps.map((s) => s.evaluationTime);
  const sinceArb = mostlyUnset(
    stepTimes.length === 0
      ? fc.constantFrom(0, 2_000_000_000_000)
      : fc.oneof(fc.constantFrom(0, 2_000_000_000_000), fc.constantFrom(...stepTimes)),
  );
  const filters = filterArbs(plan);
  const options: fc.Arbitrary<Endpoint>[] = [
    fc.record({ kind: fc.constant('checks' as const), spec: filters.spec, criterion: filters.criterion }, { requiredKeys: ['kind'] }),
    fc.record(
      {
        kind: fc.constant('violations' as const),
        // Set more often than the other filters: a close between pages is what tests the status snapshot.
        status: fc.constantFrom(undefined, 'open' as const, 'closed' as const, 'all' as const),
        since: sinceArb,
        spec: filters.spec,
        criterion: filters.criterion,
      },
      { requiredKeys: ['kind', 'status'] },
    ),
  ];
  if (plan.spans.length > 0) {
    options.push(fc.record({ kind: fc.constant('trace' as const), traceIndex: fc.nat() }));
  }
  return fc.oneof(...options);
}

// The shared plan holds few evaluations, so a run adds its own after them: enough opens and closes that the
// violations endpoint spans several pages.
const extraStepsArb = fc.array(
  fc.record({
    checkIndex: fc.nat(),
    status: fc.constantFrom('pass' as const, 'violation' as const),
    gap: fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 20_000 })),
  }),
  { maxLength: 30, size: 'max' },
);

const planArb: fc.Arbitrary<SeedPlan> = fc
  .tuple(seedPlanArb({ maxChecks: 8, maxSpans: 24, maxSteps: 40 }), extraStepsArb)
  .map(([plan, extra]) => {
    let time = plan.steps.at(-1)?.evaluationTime ?? 1_700_000_000_000;
    const steps = extra.map((e) => {
      time += e.gap;
      return {
        checkId: plan.checks[e.checkIndex % plan.checks.length]!.id,
        evaluationTime: time,
        status: e.status,
        reason: 'reason',
        evidence: [],
      };
    });
    return { ...plan, steps: [...plan.steps, ...steps] };
  });

const caseArb = planArb.chain((plan) =>
  fc.record({
    plan: fc.constant(plan),
    endpoint: endpointArb(plan),
    limits: fc.array(limitArb, { minLength: 1, maxLength: 8 }),
    mutations: fc.array(fc.option(mutationArb, { nil: undefined }), { maxLength: 8 }),
  }),
);

function stripUndefined(o: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(Object.entries(o).filter((e): e is [string, string] => e[1] !== undefined));
}

// ---------------------------------------------------------------------------

interface Expected {
  path: string;
  query: Record<string, string>;
  /** The matching items at the first request, as keys, in the endpoint's order. */
  keys: string[];
  traceId?: string;
  keyOf: (item: Record<string, unknown>) => string;
}

function expectedFor(endpoint: Endpoint, seeded: SeededStore): Expected {
  const { plan } = seeded;
  const byId = new Map(plan.checks.map((c) => [c.id, c]));
  switch (endpoint.kind) {
    case 'checks': {
      const keys = seeded.heldChecks
        .filter((c) => endpoint.spec === undefined || specOf(c) === endpoint.spec)
        .filter((c) => endpoint.criterion === undefined || c.metadata.criterionNumber === endpoint.criterion)
        .sort(cmpChecks)
        .map((c) => c.id);
      return {
        path: '/api/v1/checks',
        query: stripUndefined({ spec: endpoint.spec, criterion: endpoint.criterion }),
        keys,
        keyOf: (item) => item.checkId as string,
      };
    }
    case 'violations': {
      const status = endpoint.status ?? 'all';
      const keys = seeded
        .violations()
        .filter((v) => status === 'all' || (status === 'open') === (v.closedAt === undefined))
        .filter((v) => endpoint.since === undefined || v.closedAt === undefined || v.closedAt >= endpoint.since)
        .filter((v) => {
          const check = byId.get(v.checkId)!;
          return (
            (endpoint.spec === undefined || specOf(check) === endpoint.spec) &&
            (endpoint.criterion === undefined || check.metadata.criterionNumber === endpoint.criterion)
          );
        })
        .sort((a, b) => b.openedAt - a.openedAt || b.id - a.id)
        .map((v) => String(v.id));
      return {
        path: '/api/v1/violations',
        query: stripUndefined({
          status: endpoint.status,
          since: endpoint.since === undefined ? undefined : String(endpoint.since),
          spec: endpoint.spec,
          criterion: endpoint.criterion,
        }),
        keys,
        keyOf: (item) => String(item.violationId),
      };
    }
    case 'trace': {
      const traceIds = [...new Set(plan.spans.map((s) => s.traceId))].sort();
      const traceId = traceIds[endpoint.traceIndex % traceIds.length]!;
      const keys = plan.spans
        .filter((s) => s.traceId === traceId)
        .sort((a, b) => a.startTime - b.startTime || cmpText(a.spanId, b.spanId))
        .map((s) => s.spanId);
      return { path: `/api/v1/traces/${traceId}`, query: {}, keys, traceId, keyOf: (item) => item.spanId as string };
    }
  }
}

/** Applies one batch of changes the way a running hunt would make them. */
function mutate(seeded: SeededStore, m: Mutation, clock: { time: number; nextCheck: number }, traceId: string | undefined, inserted: Set<string>): void {
  const { store, plan } = seeded;
  for (const step of m.steps) {
    clock.time += step.gap;
    applySeedStep(store, {
      checkId: plan.checks[step.checkIndex % plan.checks.length]!.id,
      evaluationTime: clock.time,
      status: step.status,
      reason: 'reason',
      evidence: [],
    });
  }
  store.saveChecks(m.newChecks.map((i) => ({ ...plan.checks[i % plan.checks.length]!, id: `new-${clock.nextCheck++}` })));
  const otherTrace = 'f'.repeat(32);
  const spans: TraceSpan[] = m.spans.map((s) => ({
    traceId: s.sameTrace && traceId !== undefined ? traceId : otherTrace,
    spanId: s.spanId,
    spanName: 'GET /checkout',
    startTime: s.startTime,
    endTime: s.startTime + s.duration,
    attributes: {},
  }));
  store.insertSpans(spans);
  for (const s of spans) if (s.traceId === traceId) inserted.add(s.spanId);
}

describe('Property 7: paging', () => {
  it('covers exactly the matching items once, in order, under every filter', () => {
    fc.assert(
      fc.property(caseArb, ({ plan, endpoint, limits, mutations }) => {
        const seeded = seedStore(plan);
        try {
          const deps: ApiDeps = {
            reader: seeded.store.reader,
            heldChecks: () => seeded.heldChecks,
            apiToken: TOKEN,
            cwd: '/abs/repo',
            log: { info: () => {}, error: () => {} },
          };
          const expected = expectedFor(endpoint, seeded);
          const preexisting = new Set(expected.keys);
          const inserted = new Set<string>();
          const clock = {
            time: Math.max(1_700_000_000_000, ...plan.steps.map((s) => s.evaluationTime)),
            nextCheck: 1,
          };

          const returned: string[] = [];
          let cursor: string | undefined;
          for (let page = 0; ; page++) {
            expect(page).toBeLessThan(MAX_PAGES);
            const limit = limits[page % limits.length];
            const query = new URLSearchParams({
              ...expected.query,
              ...(limit !== undefined && { limit: String(limit) }),
              ...(cursor !== undefined && { cursor }),
            });
            const qs = query.toString();
            const response = handleApiRequest(
              { method: 'GET', url: `${expected.path}${qs === '' ? '' : `?${qs}`}`, authorization: `Bearer ${TOKEN}` },
              deps,
            );
            expect(response.status).toBe(200);
            const body = JSON.parse(response.body) as { items: Record<string, unknown>[]; nextCursor?: string };
            expect(body.items.length).toBeLessThanOrEqual(limit ?? (endpoint.kind === 'trace' ? 200 : 50));
            // A page reached through a nextCursor holds at least one item: the cursor promised more.
            if (cursor !== undefined) expect(body.items.length).toBeGreaterThan(0);
            returned.push(...body.items.map(expected.keyOf));
            if (body.nextCursor === undefined) break;
            cursor = body.nextCursor;
            const m = mutations[page];
            if (m !== undefined) mutate(seeded, m, clock, expected.traceId, inserted);
          }

          expect(new Set(returned).size).toBe(returned.length);
          if (endpoint.kind === 'trace') {
            // Spans stored after the first page may appear once, in order; every other item is from M.
            expect(returned.filter((k) => preexisting.has(k))).toEqual(expected.keys);
            for (const k of returned) expect(preexisting.has(k) || inserted.has(k)).toBe(true);
          } else {
            expect(returned).toEqual(expected.keys);
          }
        } finally {
          seeded.store.close();
        }
      }),
      RUNS,
    );
  }, TEST_TIMEOUT_MS);
});
