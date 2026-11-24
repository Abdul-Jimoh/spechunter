import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import type { CompiledCheck, ErrorConditionRule, ErrorRateCheck } from '../../src/checks/types.js';
import type { TraceSpan } from '../../src/evaluator/types.js';
import { evaluate, isErrorSpan, matchesBinding, toMilliseconds } from '../../src/evaluator/reference.js';
import {
  SEQUENCE_MODES,
  classifiedSpanArb,
  compiledCheckArb,
  matchingSpanArb,
  satisfiableErrorRateCheckArb,
  satisfiableLatencyCheckArb,
  sequenceScenarioArb,
  shuffledWithIds,
  tracesArb,
  withEndTime,
} from './arbitraries.js';

// Feature: ears-compiler, Property 11: Reference evaluator determinism
// **Validates: Requirements 7.3, 12.4, 12.5, 12.6, 13.1**
describe('Reference Evaluator Property Tests', () => {
  it('Property 11: evaluating the same check and traces twice gives identical results', () => {
    fc.assert(
      fc.property(compiledCheckArb, tracesArb, (check, traces) => {
        const tracesBefore = structuredClone(traces);
        const checkBefore = structuredClone(check);

        const first = evaluate({ check, traces });
        const second = evaluate({ check, traces });
        // Equal copies must also agree, so the result cannot depend on object identity.
        const fromCopies = evaluate({ check: structuredClone(check), traces: structuredClone(traces) });

        expect(second).toStrictEqual(first);
        expect(fromCopies).toStrictEqual(first);
        expect(traces).toStrictEqual(tracesBefore);
        expect(check).toStrictEqual(checkBefore);
      }),
      { numRuns: 200 },
    );
  });
});

interface ViolatingScenario {
  check: CompiledCheck;
  traces: TraceSpan[];
  /** Spans built to violate the check, held by identity in `traces`; empty for error-rate (see below). */
  planted: TraceSpan[];
}

const evidenceDurationArb = fc.integer({ min: 0, max: 1_000 });

// The rules use an attribute outside the generated binding keys so setting it never breaks a span's match.
const evidenceErrorRuleArb: fc.Arbitrary<ErrorConditionRule | undefined> = fc.constantFrom(
  undefined,
  { attribute: 'http.status_code', gte: 500 },
  { attribute: 'http.status_code', equals: 503 },
  { attribute: 'http.status_code', notEquals: 200 },
  { attribute: 'http.status_code', lte: 399 },
);

/** Smallest k with 100k > P*n, in integers; P has at most two decimals, so P * 100 is an exact integer. */
function minimumErrorCount(n: number, thresholdPercentage: number): number {
  const hundredths = Math.round(thresholdPercentage * 100);
  let k = 0;
  while (k * 100 * 100 <= hundredths * n) k++;
  return k;
}

const latencyViolationArb: fc.Arbitrary<ViolatingScenario> = satisfiableLatencyCheckArb.chain((check) => {
  const thresholdMs = toMilliseconds(check.threshold);
  return fc
    .array(matchingSpanArb(check.spanBinding, fc.integer({ min: thresholdMs + 1, max: thresholdMs + 10_000 })), {
      minLength: 1,
      maxLength: 4,
    })
    .map((spans) => {
      const traces = spans.map((span, i) => ({ ...span, spanId: `span-${i}` }));
      return { check, traces, planted: traces };
    });
});

// One burst of n matching spans within W holding at least the minimum error count, as in Property 14.
const errorRateViolationArb: fc.Arbitrary<ViolatingScenario> = fc
  .tuple(
    satisfiableErrorRateCheckArb,
    // Below 100, since no error share can exceed a 100% ceiling.
    fc.integer({ min: 0, max: 9_999 }).map((n) => n / 100),
    fc.integer({ min: 1, max: 10 }),
    evidenceErrorRuleArb,
  )
  .chain(([base, thresholdPercentage, minRequestCount, rule]) => {
    const { errorCondition: _ignored, ...rest } = base;
    const check: ErrorRateCheck =
      rule === undefined
        ? { ...rest, thresholdPercentage, minRequestCount }
        : { ...rest, thresholdPercentage, minRequestCount, errorCondition: rule };
    const windowMs = toMilliseconds(check.timeWindow);
    const binding = check.spanBinding;
    return fc
      .integer({ min: minRequestCount, max: minRequestCount + 10 })
      .chain((n) => fc.tuple(fc.constant(n), fc.integer({ min: minimumErrorCount(n, thresholdPercentage), max: n })))
      .chain(([n, k]) =>
        fc.tuple(
          fc.integer({ min: 0, max: 600_000 }).map((a) => windowMs + 20_000 + a),
          fc.array(classifiedSpanArb(binding, rule, true, evidenceDurationArb), { minLength: k, maxLength: k }),
          fc.array(classifiedSpanArb(binding, rule, false, evidenceDurationArb), { minLength: n - k, maxLength: n - k }),
          fc.array(fc.integer({ min: 0, max: windowMs }), { minLength: n, maxLength: n }),
        ),
      )
      .chain(([start, errors, oks, offsets]) => {
        const burst = [...errors, ...oks].map((span, i) => withEndTime(span, start + offsets[i]!));
        return fc
          .shuffledSubarray(burst, { minLength: burst.length, maxLength: burst.length })
          .map((order) => ({
            check,
            traces: order.map((span, i) => ({ ...span, spanId: `span-${i}` })),
            planted: [],
          }));
      });
  });

const sequenceViolationArb: fc.Arbitrary<ViolatingScenario> = fc
  .constantFrom(...SEQUENCE_MODES)
  .chain((mode) => sequenceScenarioArb(mode))
  .chain((s) =>
    shuffledWithIds(s.trigger, []).map(({ trigger, traces }) => ({ check: s.check, traces, planted: [trigger] })),
  );

// Feature: ears-compiler, Property 19: Violation evidence completeness
// **Validates: Requirements 7.8**
describe('Property 19: Violation evidence completeness', () => {
  it('returns the violating input spans as evidence for every check type', () => {
    fc.assert(
      fc.property(fc.oneof(latencyViolationArb, errorRateViolationArb, sequenceViolationArb), ({ check, traces, planted }) => {
        const result = evaluate({ check, traces });
        expect(result.status).toBe('violation');
        expect(result.evidence).toBeDefined();
        const evidence = result.evidence!;
        expect(evidence.violatingSpans.length).toBeGreaterThan(0);
        // Identity, not equality: evidence must be the caller's spans, not copies.
        for (const span of evidence.violatingSpans) expect(traces.includes(span)).toBe(true);
        expect(typeof evidence.reason).toBe('string');
        expect(evidence.reason.length).toBeGreaterThan(0);
        expect(Number.isFinite(evidence.timestamp)).toBe(true);
        for (const span of planted) expect(evidence.violatingSpans.includes(span)).toBe(true);
        // Evidence covers only the first violating window, so not every planted error need appear.
        if (check.type === 'error-rate') {
          for (const span of evidence.violatingSpans) {
            expect(matchesBinding(span, check.spanBinding)).toBe(true);
            expect(isErrorSpan(span, check.errorCondition)).toBe(true);
          }
        }
      }),
      { numRuns: 300 },
    );
  });
});
