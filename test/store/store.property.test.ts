import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { TraceSpan } from '../../src/evaluator/types.js';
import { openHuntStore, type HuntStore } from '../../src/store/store.js';
import { validTraceSpanArb } from '../otlp/arbitraries.js';

function withStore<T>(fn: (store: HuntStore) => T): T {
  const store = openHuntStore(':memory:');
  try {
    return fn(store);
  } finally {
    store.close();
  }
}

const everything = { from: -Number.MAX_VALUE, to: Number.MAX_VALUE, fromInclusive: true, toInclusive: true };

const keyOf = (s: TraceSpan): string => `${s.traceId}/${s.spanId}`;

// Store order: endTime, then traceId, then spanId (lowercase hex, so code-unit order matches SQLite's).
function storeOrder(a: TraceSpan, b: TraceSpan): number {
  if (a.endTime !== b.endTime) return a.endTime - b.endTime;
  if (a.traceId !== b.traceId) return a.traceId < b.traceId ? -1 : 1;
  if (a.spanId !== b.spanId) return a.spanId < b.spanId ? -1 : 1;
  return 0;
}

/**
 * A batch where some spans reuse the Span_Key of another span in the batch but differ in every
 * other field, shuffled so a copy may come before or after the span whose key it borrows.
 */
const batchWithRepeatedKeysArb: fc.Arbitrary<TraceSpan[]> = fc
  .array(validTraceSpanArb(), { minLength: 1, maxLength: 10 })
  .chain((originals) =>
    fc
      .array(fc.tuple(fc.nat({ max: originals.length - 1 }), validTraceSpanArb()), { maxLength: 6 })
      .map((copies) => [
        ...originals,
        ...copies.map(([i, body]) => ({ ...body, traceId: originals[i]!.traceId, spanId: originals[i]!.spanId })),
      ]),
  )
  .chain((batch) => fc.shuffledSubarray(batch, { minLength: batch.length, maxLength: batch.length }));

describe('Hunt_Store span storage', () => {
  // Feature: telemetry-hunt, Property 8: For any batch of valid TraceSpans, with fractional times and with
  // some Span_Keys repeated, storing the batch once or twice and loading every span returns, for each
  // distinct Span_Key, one span equal to the first copy in the batch, and nothing else
  it('Property 8: stored spans load back unchanged, once per key', () => {
    // **Validates: Requirements 5.1, 5.2, 5.11**
    fc.assert(
      fc.property(batchWithRepeatedKeysArb, fc.integer({ min: 1, max: 2 }), (batch, times) => {
        const firstCopies = new Map<string, TraceSpan>();
        for (const span of batch) if (!firstCopies.has(keyOf(span))) firstCopies.set(keyOf(span), span);
        const expected = [...firstCopies.values()].sort(storeOrder);

        const loaded = withStore((store) => {
          for (let i = 0; i < times; i++) store.insertSpans(batch);
          return store.spansByEndTime(everything);
        });

        expect(loaded).toStrictEqual(expected);
      }),
      { numRuns: 200 },
    );
  });

  // Feature: telemetry-hunt, Property 9: For any stored spans and any range whose ends are drawn from the
  // spans' endTimes (and ±1 ms of them), with each end inclusive or exclusive, spansByEndTime(range)
  // returns exactly the stored spans whose endTime lies in the range, and spansByNameAndEndTime(names, range)
  // exactly those of them named one of `names`
  it('Property 9: range queries return exactly the spans in range', () => {
    // **Validates: Requirements 5.3**
    fc.assert(
      fc.property(
        rangeScenarioArb,
        fc.integer({ min: 0, max: 3 }),
        ({ spans, from, to, fromInclusive, toInclusive }, nameCount) => {
          const inRange = (t: number): boolean =>
            (fromInclusive ? t >= from : t > from) && (toInclusive ? t <= to : t < to);
          const expected = spans.filter((s) => inRange(s.endTime)).sort(storeOrder);

          const names = [...new Set(spans.map((s) => s.spanName))].slice(0, nameCount);
          const range = { from, to, fromInclusive, toInclusive };
          const [loaded, named] = withStore((store) => {
            store.insertSpans(spans);
            return [store.spansByEndTime(range), store.spansByNameAndEndTime([...names, 'no such span'], range)];
          });

          expect(loaded).toStrictEqual(expected);
          expect(named).toStrictEqual(expected.filter((s) => names.includes(s.spanName)));
        },
      ),
      { numRuns: 200 },
    );
  });

  // Feature: telemetry-hunt, Property 10: For any stored spans, Check_Results and Violations, prune time T
  // and retention R, after prune(T, R) the remaining spans are exactly those with endTime ≥ T − R or whose
  // traceId is in some Kept_Violation's Evidence_Trace_IDs, the remaining Check_Results are exactly those with
  // Evaluation_Time ≥ T − R, and every Violation and its evidence is unchanged
  it('Property 10: prune removes only old, uncited records', () => {
    // **Validates: Requirements 6.1, 6.2, 6.3, 8.4**
    fc.assert(
      fc.property(pruneScenarioArb, ({ now, retentionMs, spans, evaluations }) => {
        const cutoff = now - retentionMs;
        const checkIds = [...new Set(evaluations.map((e) => e.checkId))];
        const cited = new Set(evaluations.flatMap((e) => (e.open ? e.open.traceIds : [])));

        withStore((store) => {
          store.insertSpans(spans);
          for (const e of evaluations) {
            store.applyEvaluation(
              e.checkId,
              e.evaluationTime,
              e.open ? 'violation' : 'pass',
              e.open ? { kind: 'open', ...e.open } : { kind: 'none' },
            );
          }
          const historyBefore = new Map(checkIds.map((id) => [id, store.history(id)]));
          const violationsBefore = new Map(checkIds.map((id) => [id, store.violations(id)]));

          const counts = store.prune(now, retentionMs);

          const expectedSpans = spans.filter((s) => s.endTime >= cutoff || cited.has(s.traceId)).sort(storeOrder);
          const remaining = store.spansByEndTime(everything);
          expect(remaining).toStrictEqual(expectedSpans);
          expect(counts.spans).toBe(spans.length - expectedSpans.length);

          // 5.12 with 8.4: a span older than the cutoff survives when a Violation cites its trace.
          const remainingKeys = new Set(remaining.map(keyOf));
          for (const s of spans) {
            if (s.endTime < cutoff && cited.has(s.traceId)) expect(remainingKeys.has(keyOf(s))).toBe(true);
          }

          let deletedResults = 0;
          for (const id of checkIds) {
            const before = historyBefore.get(id)!;
            const kept = before.filter((r) => r.evaluationTime >= cutoff);
            deletedResults += before.length - kept.length;
            expect(store.history(id)).toStrictEqual(kept);
            expect(store.violations(id)).toStrictEqual(violationsBefore.get(id));
          }
          expect(counts.results).toBe(deletedResults);
        });
      }),
      { numRuns: 200 },
    );
  });
});

/**
 * Times as offsets from the prune cutoff: exactly on it, half a millisecond and one millisecond either
 * side, or anywhere within a second, so both sides of the `<` cutoff rule are hit on most runs.
 */
const offsetArb = fc.oneof(
  fc.constantFrom(0, -0.5, 0.5, -1, 1),
  fc.integer({ min: -1000, max: 1000 }),
);

/**
 * Spans whose traceIds come from a small pool (so several spans share a trace), and evaluations over a
 * few check ids. An evaluation either records a plain pass or opens a Violation citing some pool traces,
 * the Span_Keys of some of their spans, and sometimes a trace no stored span has.
 */
const pruneScenarioArb = fc
  .record({
    now: fc.integer({ min: 2000, max: 1_000_000 }),
    retentionMs: fc.integer({ min: 0, max: 1000 }),
    bodies: fc.uniqueArray(validTraceSpanArb(), { minLength: 1, maxLength: 12, selector: (s) => s.spanId }),
    poolSize: fc.integer({ min: 1, max: 4 }),
  })
  .chain(({ now, retentionMs, bodies, poolSize }) => {
    const pool = bodies.slice(0, poolSize).map((s) => s.traceId);
    const cutoff = now - retentionMs;
    return fc
      .array(fc.tuple(fc.nat({ max: pool.length - 1 }), offsetArb), {
        minLength: bodies.length,
        maxLength: bodies.length,
      })
      .chain((assignments) => {
        const spans: TraceSpan[] = bodies.map((s, i) => {
          const [traceIdx, offset] = assignments[i]!;
          const endTime = cutoff + offset;
          return { ...s, traceId: pool[traceIdx]!, startTime: Math.min(s.startTime, endTime), endTime };
        });
        const openArb = fc
          .record({
            traceIds: fc.subarray(pool),
            extraTrace: fc.option(fc.constant('f'.repeat(32)), { nil: undefined }),
            reason: fc.string({ maxLength: 20 }),
            keyPicks: fc.array(fc.boolean(), { minLength: spans.length, maxLength: spans.length }),
          })
          .map(({ traceIds, extraTrace, reason, keyPicks }) => ({
            reason,
            traceIds: [...traceIds, ...(extraTrace !== undefined && !pool.includes(extraTrace) ? [extraTrace] : [])],
            spanKeys: spans
              .filter((s, i) => keyPicks[i] && traceIds.includes(s.traceId))
              .map((s) => ({ traceId: s.traceId, spanId: s.spanId })),
          }));
        const evaluationArb = fc.record({
          checkId: fc.constantFrom('check-a', 'check-b', 'check-c'),
          evaluationTime: offsetArb.map((o) => cutoff + o),
          open: fc.option(openArb, { nil: undefined }),
        });
        return fc.record({
          now: fc.constant(now),
          retentionMs: fc.constant(retentionMs),
          spans: fc.constant(spans),
          evaluations: fc.array(evaluationArb, { maxLength: 8 }),
        });
      });
  });

/**
 * Spans with distinct Span_Keys whose endTimes come from a small pool (whole and fractional ms), so
 * several spans share an endTime and range ends land exactly on stored endTimes. Each range end is a
 * stored endTime, or one of them ±1 ms; the ends are not forced into order, so empty ranges occur too.
 */
const rangeScenarioArb = fc
  .tuple(
    fc.uniqueArray(validTraceSpanArb(), { minLength: 1, maxLength: 12, selector: keyOf }),
    fc.uniqueArray(
      fc.oneof(fc.integer({ min: 0, max: 50 }), fc.double({ min: 0, max: 50, noNaN: true, noDefaultInfinity: true })),
      { minLength: 1, maxLength: 4 },
    ),
  )
  .chain(([bodies, pool]) =>
    fc
      .array(fc.constantFrom(...pool), { minLength: bodies.length, maxLength: bodies.length })
      .map((ends) =>
        bodies.map((s, i) => {
          const endTime = ends[i]! + 0; // + 0 turns a -0 into 0
          return { ...s, startTime: Math.min(s.startTime, endTime), endTime };
        }),
      ),
  )
  .chain((spans) => {
    const endArb = fc
      .tuple(fc.constantFrom(...spans.map((s) => s.endTime)), fc.constantFrom(-1, 0, 1))
      .map(([t, d]) => t + d);
    return fc.record({
      spans: fc.constant(spans),
      from: endArb,
      to: endArb,
      fromInclusive: fc.boolean(),
      toInclusive: fc.boolean(),
    });
  });
