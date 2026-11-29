import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { handleApiRequest } from '../../src/api/handler.js';
import { EVIDENCE_SPAN_LIMIT } from '../../src/api/views.js';
import type { TraceSpan } from '../../src/evaluator/types.js';
import type { SpanKey } from '../../src/store/store.js';
import { spanIdBytesArb, toHex, traceIdBytesArb } from '../otlp/arbitraries.js';
import { seedPlanArb, seedStore, type SeedPlan, type SeedStep } from './arbitraries.js';

const TOKEN = 'evidence-token';

const keyOf = (k: SpanKey): string => `${k.traceId}/${k.spanId}`;
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * A bulk violation step on top of a seed plan: enough stored evidence spans to pass the
 * 100-span limit, plus evidence keys whose spans are not stored (as after a prune).
 * End times come from a small pool, so ties must be broken by trace id and span id.
 */
const bulkArb = fc.record({
  traceIds: fc.uniqueArray(traceIdBytesArb.map(toHex), { minLength: 1, maxLength: 3 }),
  spanPrefix: spanIdBytesArb.map((b) => toHex(b).slice(0, 8)),
  stored: fc.integer({ min: 0, max: 180 }),
  missing: fc.integer({ min: 0, max: 130 }),
  endTimes: fc.array(fc.oneof(fc.integer({ min: 1_700_000_000_000, max: 1_700_000_010_000 }), fc.constant(1_700_000_005_000.5)), {
    minLength: 1,
    maxLength: 4,
  }),
  seed: fc.nat(),
});

const planArb: fc.Arbitrary<SeedPlan> = fc
  .tuple(seedPlanArb({ maxSpans: 20 }), fc.option(bulkArb, { nil: undefined, freq: 3 }))
  .map(([plan, bulk]) => {
    if (bulk === undefined) return plan;
    const taken = new Set([...plan.spans, ...plan.missingSpanKeys].map(keyOf));
    const spans: TraceSpan[] = [];
    const missing: SpanKey[] = [];
    const total = bulk.stored + bulk.missing;
    for (let i = 0; i < total; i++) {
      const traceId = bulk.traceIds[(i * 7 + bulk.seed) % bulk.traceIds.length]!;
      const spanId = bulk.spanPrefix + ((i * 2654435761 + bulk.seed) >>> 0).toString(16).padStart(8, '0');
      const key = { traceId, spanId };
      if (taken.has(keyOf(key))) continue;
      taken.add(keyOf(key));
      if (i < bulk.stored) {
        const endTime = bulk.endTimes[(i + bulk.seed) % bulk.endTimes.length]!;
        spans.push({ traceId, spanId, spanName: 'payment.charge', startTime: endTime - 5, endTime, attributes: {} });
      } else {
        missing.push(key);
      }
    }
    const lastTime = plan.steps.at(-1)?.evaluationTime ?? 1_700_000_000_000;
    const step: SeedStep = {
      checkId: plan.checks[0]!.id,
      evaluationTime: lastTime + 1,
      status: 'violation',
      reason: 'bulk',
      evidence: [...spans, ...missing].map((s) => ({ traceId: s.traceId, spanId: s.spanId })),
    };
    return {
      ...plan,
      spans: [...plan.spans, ...spans],
      missingSpanKeys: [...plan.missingSpanKeys, ...missing],
      steps: [...plan.steps, step],
    };
  });

describe('evidence spans of a violation detail', () => {
  // Feature: bugfix-and-mcp, Property 9: Evidence spans are the first hundred present, with the total and the missing keys
  it('returns the first 100 stored evidence spans in order, the total, and the missing keys (8.3, 8.6)', () => {
    let sawOverLimit = false;
    let sawMissing = false;
    fc.assert(
      fc.property(planArb, (plan) => {
        const seeded = seedStore(plan);
        try {
          const stored = new Map(plan.spans.map((s) => [keyOf(s), s]));
          for (const violation of seeded.violations()) {
            const response = handleApiRequest(
              { method: 'GET', url: `/api/v1/violations/${violation.id}`, authorization: `Bearer ${TOKEN}` },
              {
                reader: seeded.store.reader,
                heldChecks: () => seeded.heldChecks,
                apiToken: TOKEN,
                cwd: '/abs/repo',
                log: { info: () => {}, error: () => {} },
              },
            );
            expect(response.status).toBe(200);
            const detail = JSON.parse(response.body);

            const keys = violation.evidenceSpanKeys;
            const present = keys
              .filter((k) => stored.has(keyOf(k)))
              .map((k) => stored.get(keyOf(k))!)
              .sort((a, b) => a.endTime - b.endTime || compareText(a.traceId, b.traceId) || compareText(a.spanId, b.spanId));
            const absent = keys
              .filter((k) => !stored.has(keyOf(k)))
              .sort((a, b) => compareText(a.traceId, b.traceId) || compareText(a.spanId, b.spanId));
            if (present.length > EVIDENCE_SPAN_LIMIT) sawOverLimit = true;
            if (absent.length > 0) sawMissing = true;

            expect(detail.evidenceSpanTotal).toBe(keys.length);
            expect(
              detail.evidenceSpans.map((s: { traceId: string; spanId: string; endTime: number }) => [s.traceId, s.spanId, s.endTime]),
            ).toEqual(present.slice(0, EVIDENCE_SPAN_LIMIT).map((s) => [s.traceId, s.spanId, s.endTime]));
            expect(detail.missingSpanKeys).toEqual(
              absent.slice(0, EVIDENCE_SPAN_LIMIT).map((k) => ({ traceId: k.traceId, spanId: k.spanId })),
            );

            // Returned spans and missing keys are disjoint subsets of the evidence keys.
            const evidence = new Set(keys.map(keyOf));
            const returned = [...detail.evidenceSpans, ...detail.missingSpanKeys].map(keyOf);
            expect(new Set(returned).size).toBe(returned.length);
            for (const key of returned) expect(evidence.has(key)).toBe(true);
          }
        } finally {
          seeded.store.close();
        }
      }),
      { numRuns: 100 },
    );
    expect(sawOverLimit).toBe(true);
    expect(sawMissing).toBe(true);
  });
});
