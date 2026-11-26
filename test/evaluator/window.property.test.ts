import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import type { CompiledCheck } from '../../src/checks/types.js';
import { matchesBinding, toMilliseconds } from '../../src/evaluator/reference.js';
import {
  affectedChecks,
  inEvaluationWindow,
  selectWindowSpans,
  windowRange,
} from '../../src/evaluator/window.js';
import {
  SPAN_NAMES,
  compiledCheckArb,
  matchingSpanArb,
  requiredAttributes,
  sequenceCheckArb,
  traceSpanArb,
  withEndTime,
} from './arbitraries.js';
import type { TraceSpan } from '../../src/evaluator/types.js';

function boundSpanNames(check: CompiledCheck): string[] {
  return check.type === 'sequence'
    ? [check.triggerEvent.spanName, check.responseEvent.spanName]
    : [check.spanBinding.spanName];
}

// Names outside SPAN_NAMES, so no generated binding can name them.
const unrelatedNameArb = fc.string({ maxLength: 12 }).map((s) => `unrelated:${s}`);

const spanNamesArb: fc.Arbitrary<Set<string>> = fc
  .tuple(fc.subarray([...SPAN_NAMES]), fc.array(unrelatedNameArb, { maxLength: 4 }))
  .map(([bound, unrelated]) => new Set([...bound, ...unrelated]));

describe('affectedChecks', () => {
  // Feature: telemetry-hunt, Property 11: For any list of Compiled_Checks and set of span names, affectedChecks returns, in input order, exactly the checks whose span binding, trigger binding or response binding names a span name in the set
  it('returns, in input order, exactly the checks whose bindings name a stored span (Property 11)', () => {
    /** **Validates: Requirements 7.2** */
    fc.assert(
      fc.property(fc.array(compiledCheckArb, { maxLength: 12 }), spanNamesArb, (checks, spanNames) => {
        const result = affectedChecks(checks, spanNames);

        const expected = checks.filter((check) => boundSpanNames(check).some((name) => spanNames.has(name)));
        // Same objects in the same order: membership and input order are both checked.
        expect(result.length).toBe(expected.length);
        result.forEach((check, i) => expect(check).toBe(expected[i]));

        // Every check left out names no span in the set.
        for (const check of checks) {
          if (!result.includes(check)) {
            expect(boundSpanNames(check).some((name) => spanNames.has(name))).toBe(false);
          }
        }
      }),
      { numRuns: 200 },
    );
  });
});

// Sequence checks whose trigger binding some span can match, so unsettled triggers can be generated.
const satisfiableTriggerSequenceCheckArb = sequenceCheckArb.filter(
  (check) => requiredAttributes(check.triggerEvent) !== undefined,
);

const durationArb = fc.integer({ min: 0, max: 10_000 });

const settledTriggerScenarioArb = fc
  .record({
    check: satisfiableTriggerSequenceCheckArb,
    t: fc.integer({ min: 0, max: 1_000_000 }),
    lookbackMs: fc.integer({ min: 1, max: 600_000 }),
  })
  .chain(({ check, t, lookbackMs }) => {
    const w = toMilliseconds(check.timeWindow);
    // Trigger spans ending after T − W: from 1 ms past it, through T, to 10 s beyond T.
    // With W = 0, T itself equals T − W and is settled, so it is only offered when W > 0.
    const unsettledEndArb = fc.oneof(
      fc.constant(t - w + 1),
      ...(w > 0 ? [fc.constant(t)] : []),
      fc.integer({ min: t - w + 1, max: t + 10_000 }),
    );
    const unsettledTriggerArb = fc
      .tuple(matchingSpanArb(check.triggerEvent, durationArb), unsettledEndArb)
      .map(([span, end]) => withEndTime(span, end));
    // Other spans anywhere around the window, including settled triggers and responses.
    const otherEndArb = fc.integer({ min: t - lookbackMs - w - 1_000, max: t + 1_000 });
    const otherSpanArb = fc
      .tuple(
        fc.oneof(traceSpanArb, matchingSpanArb(check.triggerEvent, durationArb)),
        otherEndArb,
      )
      .map(([span, end]) => withEndTime(span, end));
    return fc.record({
      check: fc.constant(check),
      t: fc.constant(t),
      lookbackMs: fc.constant(lookbackMs),
      unsettled: fc.array(unsettledTriggerArb, { minLength: 1, maxLength: 6 }),
      others: fc.array(otherSpanArb, { maxLength: 20 }),
    });
  })
  .chain((s) =>
    fc
      .shuffledSubarray([...s.unsettled, ...s.others], {
        minLength: s.unsettled.length + s.others.length,
        maxLength: s.unsettled.length + s.others.length,
      })
      .map((spans) => ({ ...s, spans })),
  );

interface BoundCase {
  label: string;
  endTime: number;
  inside: boolean;
}

/**
 * Every closed bound of the check's Evaluation_Window at T, each paired with the point 1 ms
 * outside it. A sequence bound that only admits response-only spans is checked only for such
 * spans, and the T − W edge is checked from outside only for spans the recent part rejects.
 */
function boundCases(check: CompiledCheck, t: number, lookbackMs: number, span: TraceSpan): BoundCase[] {
  if (check.type === 'latency') {
    return [
      { label: 'T − L', endTime: t - lookbackMs, inside: true },
      { label: 'T − L − 1', endTime: t - lookbackMs - 1, inside: false },
      { label: 'T', endTime: t, inside: true },
      { label: 'T + 1', endTime: t + 1, inside: false },
    ];
  }
  const w = toMilliseconds(check.timeWindow);
  if (check.type === 'error-rate') {
    return [
      { label: 'T − W', endTime: t - w, inside: true },
      { label: 'T − W − 1', endTime: t - w - 1, inside: false },
      { label: 'T', endTime: t, inside: true },
      { label: 'T + 1', endTime: t + 1, inside: false },
    ];
  }
  const responseOnly = matchesBinding(span, check.responseEvent) && !matchesBinding(span, check.triggerEvent);
  const cases: BoundCase[] = [
    { label: 'T − L − W', endTime: t - lookbackMs - w, inside: true },
    { label: 'T − L − W − 1', endTime: t - lookbackMs - w - 1, inside: false },
    { label: 'T − W', endTime: t - w, inside: true },
    { label: 'T + 1', endTime: t + 1, inside: false },
  ];
  // With W = 0, T − W + 1 is T + 1, already covered above; with W > 0 it lies in (T − W, T].
  if (w > 0 && !responseOnly) cases.push({ label: 'T − W + 1', endTime: t - w + 1, inside: false });
  if (responseOnly) cases.push({ label: 'T (response)', endTime: t, inside: true });
  return cases;
}

const boundaryScenarioArb = compiledCheckArb.chain((check) => {
  const bindings = check.type === 'sequence' ? [check.triggerEvent, check.responseEvent] : [check.spanBinding];
  const matching = bindings
    .filter((binding) => requiredAttributes(binding) !== undefined)
    .map((binding) => matchingSpanArb(binding, durationArb));
  return fc.record({
    check: fc.constant(check),
    t: fc.integer({ min: 0, max: 1_000_000 }),
    lookbackMs: fc.integer({ min: 1, max: 600_000 }),
    span: fc.oneof(traceSpanArb, ...matching),
  });
});

describe('window boundaries', () => {
  // Feature: telemetry-hunt, Property 14: For any Compiled_Check and Evaluation_Time T, a span whose endTime equals a closed bound of the check's Evaluation_Window (and, for sequence checks, matches the bindings that bound requires) is in selectWindowSpans, and the same span moved 1 ms outside that bound is not
  it('includes spans on every closed bound and excludes them 1 ms outside (Property 14)', () => {
    /** **Validates: Requirements 7.10** */
    fc.assert(
      fc.property(boundaryScenarioArb, ({ check, t, lookbackMs, span }) => {
        for (const { label, endTime, inside } of boundCases(check, t, lookbackMs, span)) {
          const placed = withEndTime(span, endTime);
          const selected = selectWindowSpans(check, t, lookbackMs, [placed]);
          expect(selected.length, `${check.type} at ${label}`).toBe(inside ? 1 : 0);
          expect(inEvaluationWindow(check, t, lookbackMs, placed), `${check.type} at ${label}`).toBe(inside);
        }
      }),
      { numRuns: 300 },
    );
  });
});

describe('selectWindowSpans for sequence checks', () => {
  // Feature: telemetry-hunt, Property 13: For any sequence check with time window W, span list and Evaluation_Time T, no span in selectWindowSpans(check, T, L, spans) matches the trigger binding and has endTime later than T − W
  it('leaves out every trigger span ending after T − W (Property 13)', () => {
    /** **Validates: Requirements 7.9** */
    fc.assert(
      fc.property(settledTriggerScenarioArb, ({ check, t, lookbackMs, unsettled, spans }) => {
        const w = toMilliseconds(check.timeWindow);
        const selected = selectWindowSpans(check, t, lookbackMs, spans);

        for (const span of selected) {
          expect(matchesBinding(span, check.triggerEvent) && span.endTime > t - w).toBe(false);
        }
        // The generated unsettled triggers in particular are each rejected.
        for (const trigger of unsettled) {
          expect(inEvaluationWindow(check, t, lookbackMs, trigger)).toBe(false);
          expect(selected).not.toContain(trigger);
        }
      }),
      { numRuns: 200 },
    );
  });
});

const lateSpanScenarioArb = compiledCheckArb.chain((check) => {
  const bindings = check.type === 'sequence' ? [check.triggerEvent, check.responseEvent] : [check.spanBinding];
  const matching = bindings
    .filter((binding) => requiredAttributes(binding) !== undefined)
    .map((binding) => matchingSpanArb(binding, durationArb));
  return fc.record({
    check: fc.constant(check),
    t0: fc.integer({ min: 0, max: 1_000_000 }),
    lookbackMs: fc.integer({ min: 1, max: 600_000 }),
    span: fc.oneof(traceSpanArb, ...matching),
    // How far below the window start at T0 the span ends; 1 ms is the edge case.
    lateByMs: fc.oneof(fc.constant(1), fc.integer({ min: 1, max: 100_000 })),
    // Gaps between successive later Evaluation_Times; 0 repeats a time.
    gaps: fc.array(fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 1_000_000 })), {
      minLength: 1,
      maxLength: 8,
    }),
  });
});

describe('late spans', () => {
  // Feature: telemetry-hunt, Property 18: For any Compiled_Check, span and two Evaluation_Times T1 ≤ T2, if the span is absent from selectWindowSpans(check, T1, L, [span]) because its endTime is below that window's start, then it is also absent from selectWindowSpans(check, T2, L, [span]); the window's lower bound is non-decreasing in T, so a Late_Span is never evaluated again
  it('never selects a span that ended below the window start at any later Evaluation_Time (Property 18)', () => {
    /** **Validates: Requirements 7.11** */
    fc.assert(
      fc.property(lateSpanScenarioArb, ({ check, t0, lookbackMs, span, lateByMs, gaps }) => {
        const start = windowRange(check, t0, lookbackMs).from;
        const late = withEndTime(span, start - lateByMs);
        expect(selectWindowSpans(check, t0, lookbackMs, [late])).toEqual([]);

        let t = t0;
        let previousStart = start;
        for (const gap of gaps) {
          t += gap;
          const nextStart = windowRange(check, t, lookbackMs).from;
          expect(nextStart).toBeGreaterThanOrEqual(previousStart);
          previousStart = nextStart;
          expect(selectWindowSpans(check, t, lookbackMs, [late]), `${check.type} at T = ${t}`).toEqual([]);
          expect(inEvaluationWindow(check, t, lookbackMs, late)).toBe(false);
        }
      }),
      { numRuns: 300 },
    );
  });
});
