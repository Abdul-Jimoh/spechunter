import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import type { ErrorConditionRule, ErrorRateCheck } from '../../src/checks/types.js';
import type { TraceSpan } from '../../src/evaluator/types.js';
import {
  evaluateErrorRate,
  isErrorSpan,
  matchesBinding,
  toMilliseconds,
} from '../../src/evaluator/reference.js';
import {
  classifiedSpanArb,
  nonMatchingSpanArb,
  satisfiableErrorRateCheckArb,
  withEndTime,
} from './arbitraries.js';

// undefined means the default test (status ERROR). The rules use an attribute outside the
// generated binding keys so setting it never breaks a span's match.
const errorRuleArb: fc.Arbitrary<ErrorConditionRule | undefined> = fc.constantFrom(
  undefined,
  { attribute: 'http.status_code', gte: 500 },
  { attribute: 'http.status_code', equals: 503 },
  { attribute: 'http.status_code', notEquals: 200 },
  { attribute: 'http.status_code', lte: 399 },
);

const durationArb = fc.integer({ min: 0, max: 1_000 });

/**
 * Smallest k with k/n*100 > P, in integers as the evaluator compares. P here has at most
 * two decimals, so P * 100 rounds back to the exact integer number of hundredths.
 */
function minimumErrors(n: number, thresholdPercentage: number): number {
  const hundredths = Math.round(thresholdPercentage * 100);
  let k = 0;
  while (k * 100 * 100 <= hundredths * n) k++;
  return k;
}

// Feature: ears-compiler, Property 14: Error-rate violation detection
// **Validates: Requirements 7.5, 8.3**
describe('Property 14: Error-rate violation detection', () => {
  it('reports a violation with error spans as evidence when a window exceeds the ceiling', () => {
    const scenarioArb = fc
      .tuple(
        satisfiableErrorRateCheckArb,
        // Below 100, since no error share can exceed a 100% ceiling.
        fc.integer({ min: 0, max: 9_999 }).map((n) => n / 100),
        fc.integer({ min: 1, max: 10 }),
        errorRuleArb,
      )
      .chain(([base, thresholdPercentage, minRequestCount, rule]) => {
        const { errorCondition: _ignored, ...rest } = base;
        const check: ErrorRateCheck =
          rule === undefined
            ? { ...rest, thresholdPercentage, minRequestCount }
            : { ...rest, thresholdPercentage, minRequestCount, errorCondition: rule };
        const windowMs = toMilliseconds(check.timeWindow);
        const binding = check.spanBinding;
        const anySpan = fc.boolean().chain((isError) => classifiedSpanArb(binding, rule, isError, durationArb));

        return fc
          .integer({ min: minRequestCount, max: minRequestCount + 10 })
          .chain((n) => fc.tuple(fc.constant(n), fc.integer({ min: minimumErrors(n, thresholdPercentage), max: n })))
          .chain(([n, k]) =>
            fc.tuple(
              // Burst start; the offset keeps spans placed before the burst at positive times.
              fc.integer({ min: 0, max: 600_000 }).map((a) => windowMs + 20_000 + a),
              fc.array(classifiedSpanArb(binding, rule, true, durationArb), { minLength: k, maxLength: k }),
              fc.array(classifiedSpanArb(binding, rule, false, durationArb), { minLength: n - k, maxLength: n - k }),
              fc.array(fc.integer({ min: 0, max: windowMs }), { minLength: n, maxLength: n }),
              fc.array(fc.tuple(anySpan, fc.boolean(), fc.integer({ min: 1, max: 10_000 })), { maxLength: 5 }),
              fc.array(
                fc.tuple(
                  nonMatchingSpanArb(binding, durationArb),
                  fc.integer({ min: 0, max: 1_000_000 }),
                  fc.constantFrom(200, 500, 503),
                ),
                { maxLength: 10 },
              ),
            ),
          )
          .chain(([start, errors, oks, offsets, far, nonMatching]) => {
            const burst = [...errors, ...oks].map((span, i) => withEndTime(span, start + offsets[i]!));
            // More than W from every burst end, so no window holding burst spans holds these.
            const outside = far.map(([span, before, gap]) =>
              withEndTime(span, before ? start - windowMs - gap : start + 2 * windowMs + gap),
            );
            // Anywhere in time, sometimes errors by status or by rule, but never matching.
            const unrelated = nonMatching.map(([span, at, code]) =>
              withEndTime({ ...span, attributes: { ...span.attributes, 'http.status_code': code } }, start - windowMs + at),
            );
            const spans: TraceSpan[] = [...burst, ...outside, ...unrelated];
            return fc
              .shuffledSubarray(spans, { minLength: spans.length, maxLength: spans.length })
              .map((order) => ({ check, traces: order.map((span, i) => ({ ...span, spanId: `span-${i}` })) }));
          });
      });

    fc.assert(
      fc.property(scenarioArb, ({ check, traces }) => {
        const result = evaluateErrorRate(check, traces);

        expect(result.status).toBe('violation');
        expect(result.check).toBe(check);
        const evidence = result.evidence?.violatingSpans ?? [];
        expect(evidence.length).toBeGreaterThan(0);
        for (const span of evidence) {
          expect(traces).toContain(span);
          expect(matchesBinding(span, check.spanBinding)).toBe(true);
          expect(isErrorSpan(span, check.errorCondition)).toBe(true);
        }
      }),
      { numRuns: 200 },
    );
  });
});

// Feature: ears-compiler, Property 15: Error-rate compliance verification
// **Validates: Requirements 7.7, 8.4**
describe('Property 15: Error-rate compliance verification', () => {
  it('passes when no window holds more than P% errors among enough spans', () => {
    // Construction. Compliant spans come in groups whose spans all end at the same instant,
    // so a window [a, a + W] holds a whole group or none of it. Each group has k errors among
    // n spans with 100k <= P*n (integers, so the bound is exact), and summing over the groups
    // in a window gives 100*sum(k) <= P*sum(n): every window is at or under P.
    // Bursts may exceed P but have fewer than minRequestCount spans spread over at most W,
    // and sit more than W from every other matching span. A window touching a burst holds
    // only spans of that burst, too few to count, so the evaluator skips it.
    const scenarioArb = fc
      .tuple(
        satisfiableErrorRateCheckArb,
        // Integers keep 100k <= P*n exact; P = 0 is weighted so the no-error case is common.
        fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 100 })),
        fc.integer({ min: 0, max: 10 }),
        errorRuleArb,
      )
      .chain(([base, thresholdPercentage, minRequestCount, rule]) => {
        const { errorCondition: _ignored, ...rest } = base;
        const check: ErrorRateCheck =
          rule === undefined
            ? { ...rest, thresholdPercentage, minRequestCount }
            : { ...rest, thresholdPercentage, minRequestCount, errorCondition: rule };
        const windowMs = toMilliseconds(check.timeWindow);
        const binding = check.spanBinding;
        const spansOf = (count: number, isError: boolean) =>
          fc.array(classifiedSpanArb(binding, rule, isError, durationArb), { minLength: count, maxLength: count });

        const groupArb = fc
          .integer({ min: 1, max: 10 })
          .chain((n) =>
            fc.tuple(fc.constant(n), fc.integer({ min: 0, max: Math.floor((thresholdPercentage * n) / 100) })),
          )
          .chain(([n, k]) =>
            fc.tuple(spansOf(k, true), spansOf(n - k, false), fc.integer({ min: 0, max: 3 * windowMs + 1_000 })),
          )
          .map(([errors, oks, at]) => ({ spans: [...errors, ...oks], at }));

        // A burst needs 1 <= n < minRequestCount and more than P% errors, so P must be below 100.
        const burstArb =
          minRequestCount >= 2 && thresholdPercentage < 100
            ? fc
                .integer({ min: 1, max: minRequestCount - 1 })
                .chain((n) =>
                  fc.tuple(
                    fc.constant(n),
                    fc.integer({ min: Math.floor((thresholdPercentage * n) / 100) + 1, max: n }),
                  ),
                )
                .chain(([n, k]) =>
                  fc.tuple(
                    spansOf(k, true),
                    spansOf(n - k, false),
                    fc.array(fc.integer({ min: 0, max: windowMs }), { minLength: n, maxLength: n }),
                    fc.integer({ min: 0, max: 10_000 }),
                  ),
                )
            : undefined;

        return fc
          .tuple(
            fc.array(groupArb, { maxLength: 8 }),
            burstArb === undefined ? fc.constant([]) : fc.array(burstArb, { maxLength: 3 }),
            fc.array(
              fc.tuple(nonMatchingSpanArb(binding, durationArb), fc.constantFrom(200, 500, 503), fc.double({ min: 0, max: 1, noNaN: true })),
              { maxLength: 10 },
            ),
          )
          .chain(([groups, bursts, nonMatching]) => {
            const origin = 10_000;
            const compliant = groups.flatMap(({ spans, at }) => spans.map((span) => withEndTime(span, origin + at)));
            // Each burst starts 2W + 1 + gap after the previous region's start, and every
            // region spans at most W, so neighbouring regions are more than W apart.
            let start = origin + 3 * windowMs + 1_000;
            const burstSpans = bursts.flatMap(([errors, oks, offsets, gap]) => {
              start += 2 * windowMs + 1 + gap;
              const s = start;
              return [...errors, ...oks].map((span, i) => withEndTime(span, s + offsets[i]!));
            });
            const end = start + windowMs;
            // Errors by status and by every rule's attribute, placed anywhere, but never matching.
            const unrelated = nonMatching.map(([span, code, where]) =>
              withEndTime(
                { ...span, status: 'ERROR' as const, attributes: { ...span.attributes, 'http.status_code': code } },
                origin + Math.floor(where * (end - origin)),
              ),
            );
            const spans: TraceSpan[] = [...compliant, ...burstSpans, ...unrelated];
            return fc
              .shuffledSubarray(spans, { minLength: spans.length, maxLength: spans.length })
              .map((order) => ({ check, traces: order.map((span, i) => ({ ...span, spanId: `span-${i}` })) }));
          });
      });
    fc.assert(
      fc.property(scenarioArb, ({ check, traces }) => {
        const result = evaluateErrorRate(check, traces);
        expect(result.status).toBe('pass');
        expect(result.check).toBe(check);
        expect(result.evidence).toBeUndefined();
      }),
      { numRuns: 200 },
    );
  });

  it('passes with a 0% ceiling and no errors', () => {
    const scenarioArb = fc
      .tuple(satisfiableErrorRateCheckArb, fc.integer({ min: 0, max: 10 }))
      .chain(([base, minRequestCount]) => {
        const { errorCondition: _ignored, ...rest } = base;
        const check: ErrorRateCheck = { ...rest, thresholdPercentage: 0, minRequestCount };
        return fc
          .array(
            fc.tuple(classifiedSpanArb(check.spanBinding, undefined, false, durationArb), fc.integer({ min: 0, max: 600_000 })),
            { maxLength: 30 },
          )
          .map((placed) => ({ check, traces: placed.map(([span, at]) => withEndTime(span, at)) }));
      });
    fc.assert(
      fc.property(scenarioArb, ({ check, traces }) => {
        const result = evaluateErrorRate(check, traces);
        expect(result.status).toBe('pass');
        expect(result.evidence).toBeUndefined();
      }),
      { numRuns: 100 },
    );
  });

  it('skips an all-error burst smaller than minRequestCount', () => {
    const scenarioArb = fc
      .tuple(satisfiableErrorRateCheckArb, fc.integer({ min: 2, max: 10 }), fc.integer({ min: 0, max: 600_000 }))
      .chain(([base, minRequestCount, at]) => {
        const { errorCondition: _ignored, ...rest } = base;
        const check: ErrorRateCheck = { ...rest, thresholdPercentage: 0, minRequestCount };
        const count = minRequestCount - 1;
        return fc
          .array(classifiedSpanArb(check.spanBinding, undefined, true, durationArb), { minLength: count, maxLength: count })
          .map((spans) => ({ check, traces: spans.map((span) => withEndTime(span, at)) }));
      });
    fc.assert(
      fc.property(scenarioArb, ({ check, traces }) => {
        const result = evaluateErrorRate(check, traces);
        expect(result.status).toBe('pass');
        expect(result.evidence).toBeUndefined();
      }),
      { numRuns: 100 },
    );
  });
});
