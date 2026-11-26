import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import type { CompiledCheck } from '../../src/checks/types.js';
import { evaluate } from '../../src/evaluator/reference.js';
import { createRunner } from '../../src/evaluator/runner.js';
import type { TraceSpan } from '../../src/evaluator/types.js';
import { selectWindowSpans } from '../../src/evaluator/window.js';
import { openHuntStore } from '../../src/store/store.js';
import { compiledCheckArb, traceSpanArb } from './arbitraries.js';

const silentLog = { info: () => {}, error: () => {} };

// Timers that never fire: the property drives evaluations with evaluateNow only.
const inertTimers = {
  setInterval: (() => 0) as unknown as typeof setInterval,
  clearInterval: (() => {}) as unknown as typeof clearInterval,
};

// Unique spanIds by position, so the store keeps every generated span and none is dropped as a duplicate.
const storedSpansArb: fc.Arbitrary<TraceSpan[]> = fc
  .array(traceSpanArb, { maxLength: 40 })
  .map((spans) => spans.map((span, i) => ({ ...span, spanId: `span-${i}` })));

// 1–3 checks with distinct ids, so each check's history is its own.
const checksArb: fc.Arbitrary<CompiledCheck[]> = fc
  .array(compiledCheckArb, { minLength: 1, maxLength: 3 })
  .map((checks) => checks.map((check, i) => ({ ...check, id: `check-${i}` }) as CompiledCheck));

describe('Hunt_Runner model', () => {
  // Feature: telemetry-hunt, Property 12: For any Compiled_Check, stored span set, fixed clock reading C and Settle_Delay S, evaluating the check with the runner records one Check_Result at Evaluation_Time T = C − S whose status equals evaluate({ check, traces: selectWindowSpans(check, T, L, allStoredSpans) }).status
  it('records the status a direct evaluate() call returns on the same window (Property 12)', () => {
    /** **Validates: Requirements 7.4, 7.5, 7.8, 5.5** */
    fc.assert(
      fc.property(
        checksArb,
        storedSpansArb,
        // Span end times reach about 610 s; clocks span before, inside and after them.
        fc.integer({ min: 0, max: 700_000 }),
        fc.integer({ min: 0, max: 20_000 }),
        fc.integer({ min: 1, max: 300_000 }),
        (checks, spans, clock, settleMs, lookbackMs) => {
          const store = openHuntStore(':memory:');
          try {
            store.insertSpans(spans);
            const runner = createRunner({
              store,
              now: () => clock,
              settleMs,
              lookbackMs,
              schedule: () => {},
              timers: inertTimers,
              log: silentLog,
            });
            runner.setChecks(checks);

            const t = clock - settleMs;
            const allStoredSpans = store.spansByEndTime({
              from: -1e15,
              to: 1e15,
              fromInclusive: true,
              toInclusive: true,
            });
            expect(allStoredSpans.length).toBe(spans.length);

            for (const check of checks) {
              runner.evaluateNow(check.id);
              const expected = evaluate({
                check,
                traces: selectWindowSpans(check, t, lookbackMs, allStoredSpans),
              }).status;

              const history = store.history(check.id);
              expect(history).toEqual([{ checkId: check.id, evaluationTime: t, status: expected }]);
              expect(store.latestStatus(check.id)).toBe(expected);
            }
            runner.stop();
          } finally {
            store.close();
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  // Feature: telemetry-hunt, Property 17: For any Compiled_Check, span set, clock reading C and Settle_Delay S, the runner evaluates at T = C − S, and the spans it selects equal selectWindowSpans(check, C − S, L, spans); equivalently, evaluating at clock C with Settle_Delay S selects the same spans as evaluating at clock C − S with Settle_Delay 0, so every window bound is computed from T and never from the clock
  it('evaluating at clock C with delay S matches clock C − S with delay 0 (Property 17)', () => {
    /** **Validates: Requirements 7.12, 7.13** */
    fc.assert(
      fc.property(
        checksArb,
        storedSpansArb,
        fc.integer({ min: 0, max: 700_000 }),
        fc.integer({ min: 0, max: 20_000 }),
        fc.integer({ min: 1, max: 300_000 }),
        (checks, spans, clock, settleMs, lookbackMs) => {
          const delayed = openHuntStore(':memory:');
          const shifted = openHuntStore(':memory:');
          try {
            delayed.insertSpans(spans);
            shifted.insertSpans(spans);
            const common = { lookbackMs, schedule: () => {}, timers: inertTimers, log: silentLog };
            const delayedRunner = createRunner({ ...common, store: delayed, now: () => clock, settleMs });
            const shiftedRunner = createRunner({
              ...common,
              store: shifted,
              now: () => clock - settleMs,
              settleMs: 0,
            });
            delayedRunner.setChecks(checks);
            shiftedRunner.setChecks(checks);

            const t = clock - settleMs;
            for (const check of checks) {
              delayedRunner.evaluateNow(check.id);
              shiftedRunner.evaluateNow(check.id);

              const delayedHistory = delayed.history(check.id);
              expect(delayedHistory).toEqual(shifted.history(check.id));
              expect(delayedHistory.map((r) => r.evaluationTime)).toEqual([t]);

              const strip = (records: ReturnType<typeof delayed.violations>) =>
                records.map(({ id: _id, ...rest }) => rest);
              expect(strip(delayed.violations(check.id))).toEqual(strip(shifted.violations(check.id)));
            }
            delayedRunner.stop();
            shiftedRunner.stop();
          } finally {
            delayed.close();
            shifted.close();
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
