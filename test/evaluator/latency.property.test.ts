import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { evaluateLatency, toMilliseconds } from '../../src/evaluator/reference.js';
import { matchingSpanArb, nonMatchingSpanArb, satisfiableLatencyCheckArb } from './arbitraries.js';

// Feature: ears-compiler, Property 12: Latency violation detection
// **Validates: Requirements 7.4, 8.1**
describe('Property 12: Latency violation detection', () => {
  it('reports every matching span slower than the threshold as evidence', () => {
    const scenarioArb = satisfiableLatencyCheckArb.chain((check) => {
      const thresholdMs = toMilliseconds(check.threshold);
      const slow = fc.array(
        matchingSpanArb(check.spanBinding, fc.integer({ min: thresholdMs + 1, max: thresholdMs + 10_000 })),
        { minLength: 1, maxLength: 3 },
      );
      const compliant = fc.array(
        matchingSpanArb(check.spanBinding, fc.integer({ min: 0, max: thresholdMs })),
        { maxLength: 10 },
      );
      // Non-matching spans may be slow too: they must still stay out of the evidence.
      const nonMatching = fc.array(
        nonMatchingSpanArb(check.spanBinding, fc.integer({ min: 0, max: thresholdMs + 10_000 })),
        { maxLength: 10 },
      );
      return fc.tuple(slow, compliant, nonMatching).chain(([s, c, n]) => {
        const tagged = [
          ...s.map((span) => ({ span, slow: true })),
          ...c.map((span) => ({ span, slow: false })),
          ...n.map((span) => ({ span, slow: false })),
        ];
        return fc
          .shuffledSubarray(tagged, { minLength: tagged.length, maxLength: tagged.length })
          .map((order) => ({
            check,
            // Unique ids by position so evidence can be compared by spanId.
            entries: order.map((entry, i) => ({ ...entry, span: { ...entry.span, spanId: `span-${i}` } })),
          }));
      });
    });

    fc.assert(
      fc.property(scenarioArb, ({ check, entries }) => {
        const traces = entries.map((entry) => entry.span);
        const slowIds = entries.filter((entry) => entry.slow).map((entry) => entry.span.spanId);

        const result = evaluateLatency(check, traces);

        expect(result.status).toBe('violation');
        expect(result.check).toBe(check);
        const evidenceIds = (result.evidence?.violatingSpans ?? []).map((span) => span.spanId);
        for (const id of slowIds) expect(evidenceIds).toContain(id);
        expect([...evidenceIds].sort()).toEqual([...slowIds].sort());
        for (const span of result.evidence?.violatingSpans ?? []) {
          expect(traces).toContainEqual(span);
        }
      }),
      { numRuns: 200 },
    );
  });
});

// Feature: ears-compiler, Property 13: Latency compliance verification
// **Validates: Requirements 7.7, 8.2**
describe('Property 13: Latency compliance verification', () => {
  it('passes with no evidence when every matching span finishes within the threshold', () => {
    const scenarioArb = satisfiableLatencyCheckArb.chain((check) => {
      const thresholdMs = toMilliseconds(check.threshold);
      // Weighted so the inclusive boundary (duration exactly T) shows up often.
      const compliantDuration = fc.oneof(
        { arbitrary: fc.constant(thresholdMs), weight: 1 },
        { arbitrary: fc.integer({ min: 0, max: thresholdMs }), weight: 3 },
      );
      const compliant = fc.array(matchingSpanArb(check.spanBinding, compliantDuration), { maxLength: 10 });
      // Slower than T, but they don't match the binding, so they must not cause a violation.
      const slowNonMatching = fc.array(
        nonMatchingSpanArb(check.spanBinding, fc.integer({ min: thresholdMs + 1, max: thresholdMs + 10_000 })),
        { maxLength: 10 },
      );
      return fc.tuple(compliant, slowNonMatching).chain(([c, n]) => {
        const spans = [...c, ...n];
        return fc
          .shuffledSubarray(spans, { minLength: spans.length, maxLength: spans.length })
          .map((traces) => ({ check, traces }));
      });
    });

    fc.assert(
      fc.property(scenarioArb, ({ check, traces }) => {
        const result = evaluateLatency(check, traces);

        expect(result.status).toBe('pass');
        expect(result.evidence).toBeUndefined();
        expect(result.check).toBe(check);
      }),
      { numRuns: 200 },
    );
  });
});
