import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { CompiledCheck } from '../../src/checks/types.js';
import type { EvaluationResult } from '../../src/evaluator/types.js';
import { evidenceOf, nextViolationAction, type ViolationAction } from '../../src/evaluator/violations.js';
import { compiledCheckArb, traceSpanArb } from './arbitraries.js';

interface ModelViolation {
  id: number;
  openedAt: number;
  closedAt?: number;
  reason: string;
  traceIds: Set<string>;
  spanKeys: Set<string>;
}

const resultArb = (check: CompiledCheck): fc.Arbitrary<EvaluationResult> =>
  fc.oneof(
    fc.constant<EvaluationResult>({ check, status: 'pass' }),
    fc
      .record({
        spans: fc.array(traceSpanArb, { minLength: 1, maxLength: 5 }),
        reason: fc.string({ maxLength: 20 }),
        timestamp: fc.integer({ min: 0, max: 1_000_000 }),
      })
      .map(({ spans, reason, timestamp }) => ({
        check,
        status: 'violation' as const,
        evidence: { violatingSpans: spans, reason, timestamp },
      })),
  );

// Each step carries a strictly increasing Evaluation_Time, as the runner's clock only moves forward.
const runArb = compiledCheckArb.chain((check) =>
  fc
    .array(fc.tuple(resultArb(check), fc.integer({ min: 1, max: 10_000 })), { maxLength: 30 })
    .map((steps) => {
      let t = 0;
      return steps.map(([result, gap]) => ({ result, time: (t += gap) }));
    }),
);

// Span ids from a small pool so that later results often repeat evidence the open violation already holds.
const violationRunArb = compiledCheckArb.chain((check) =>
  fc.array(
    fc
      .record({
        spans: fc.array(
          fc.tuple(traceSpanArb, fc.integer({ min: 0, max: 4 })).map(([span, n]) => ({ ...span, spanId: `s${n}` })),
          { minLength: 1, maxLength: 5 },
        ),
        reason: fc.string({ maxLength: 20 }),
        timestamp: fc.integer({ min: 0, max: 1_000_000 }),
      })
      .map(
        ({ spans, reason, timestamp }): EvaluationResult => ({
          check,
          status: 'violation',
          evidence: { violatingSpans: spans, reason, timestamp },
        }),
      ),
    { minLength: 1, maxLength: 15 },
  ),
);

function applyAction(model: ModelViolation[], action: ViolationAction, time: number, nextId: () => number): void {
  const open = model.filter((v) => v.closedAt === undefined);
  switch (action.kind) {
    case 'none':
      return;
    case 'open':
      expect(open).toHaveLength(0);
      model.push({
        id: nextId(),
        openedAt: time,
        reason: action.reason,
        traceIds: new Set(action.traceIds),
        spanKeys: new Set(action.spanKeys.map((k) => `${k.traceId}/${k.spanId}`)),
      });
      return;
    case 'extend': {
      expect(open).toHaveLength(1);
      expect(action.violationId).toBe(open[0]!.id);
      for (const id of action.traceIds) open[0]!.traceIds.add(id);
      for (const k of action.spanKeys) open[0]!.spanKeys.add(`${k.traceId}/${k.spanId}`);
      return;
    }
    case 'close':
      expect(open).toHaveLength(1);
      expect(action.violationId).toBe(open[0]!.id);
      open[0]!.closedAt = time;
      return;
  }
}

describe('violation rule properties', () => {
  // Feature: telemetry-hunt, Property 15: For any sequence of evaluation results for one check, applying
  // nextViolationAction in order to a model of the check's Violations opens exactly as many Violations as there
  // are changes from pass or no prior result to violation, never leaves more than one Open_Violation, and closes
  // each one at the Evaluation_Time of the first pass after it opened
  it('Property 15: one violation per incident', () => {
    fc.assert(
      fc.property(runArb, (steps) => {
        const model: ModelViolation[] = [];
        let ids = 0;
        const nextId = () => ++ids;

        for (const { result, time } of steps) {
          const current = model.find((v) => v.closedAt === undefined);
          const view =
            current === undefined
              ? undefined
              : { id: current.id, evidenceTraceIds: current.traceIds, evidenceSpanKeys: current.spanKeys };
          applyAction(model, nextViolationAction(view, result), time, nextId);
          expect(model.filter((v) => v.closedAt === undefined).length).toBeLessThanOrEqual(1);
        }

        let transitions = 0;
        let prior: 'pass' | 'violation' | undefined;
        const expectedOpenings: number[] = [];
        const expectedClosings: (number | undefined)[] = [];
        for (const { result, time } of steps) {
          if (result.status === 'violation' && prior !== 'violation') {
            transitions++;
            expectedOpenings.push(time);
            expectedClosings.push(undefined);
          }
          if (result.status === 'pass' && prior === 'violation') {
            expectedClosings[expectedClosings.length - 1] = time;
          }
          prior = result.status;
        }

        expect(model).toHaveLength(transitions);
        expect(model.map((v) => v.openedAt)).toEqual(expectedOpenings);
        expect(model.map((v) => v.closedAt)).toEqual(expectedClosings);
      }),
      { numRuns: 200 },
    );
  });

  // Feature: telemetry-hunt, Property 16: For any run of violation results for one check with no pass between
  // them, the Open_Violation's Evidence_Trace_IDs and evidence Span_Keys equal the union of the evidence of every
  // result in the run, its reason is the reason of the first result, and no extend action repeats a trace id or
  // span key already held
  it('Property 16: an open violation collects all its evidence', () => {
    fc.assert(
      fc.property(violationRunArb, (results) => {
        const model: ModelViolation[] = [];
        let ids = 0;
        const nextId = () => ++ids;
        const expectedTraceIds = new Set<string>();
        const expectedSpanKeys = new Set<string>();

        results.forEach((result, i) => {
          const current = model.find((v) => v.closedAt === undefined);
          const view =
            current === undefined
              ? undefined
              : { id: current.id, evidenceTraceIds: current.traceIds, evidenceSpanKeys: current.spanKeys };
          const action = nextViolationAction(view, result);

          expect(action.kind).toBe(i === 0 ? 'open' : 'extend');
          if (action.kind === 'extend') {
            const keys = action.spanKeys.map((k) => `${k.traceId}/${k.spanId}`);
            for (const id of action.traceIds) expect(current!.traceIds.has(id)).toBe(false);
            for (const k of keys) expect(current!.spanKeys.has(k)).toBe(false);
            expect(new Set(action.traceIds).size).toBe(action.traceIds.length);
            expect(new Set(keys).size).toBe(keys.length);
          }
          applyAction(model, action, i + 1, nextId);

          const evidence = evidenceOf(result);
          for (const id of evidence.traceIds) expectedTraceIds.add(id);
          for (const k of evidence.spanKeys) expectedSpanKeys.add(`${k.traceId}/${k.spanId}`);
        });

        expect(model).toHaveLength(1);
        const open = model[0]!;
        expect(open.closedAt).toBeUndefined();
        expect(open.reason).toBe(results[0]!.evidence!.reason);
        expect([...open.traceIds].sort()).toEqual([...expectedTraceIds].sort());
        expect([...open.spanKeys].sort()).toEqual([...expectedSpanKeys].sort());
      }),
      { numRuns: 200 },
    );
  });
});
