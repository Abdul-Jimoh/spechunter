import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { evaluateSequence } from '../../src/evaluator/reference.js';
import {
  SEQUENCE_MODES,
  earlyStartArb,
  lateStartArb,
  relatedNonMatchingArb,
  relatedResponseArb,
  relatedTriggerArb,
  sequenceScenarioArb,
  shuffledTriggersWithIds,
  shuffledWithIds,
  timelyStartArb,
  unrelatedResponseArb,
} from './arbitraries.js';

// Feature: ears-compiler, Property 16: Sequence violation detection (timing)
// **Validates: Requirements 7.6, 8.5**
describe('Property 16: Sequence violation detection (timing)', () => {
  it.each(SEQUENCE_MODES)('flags a trigger whose related responses all start after the window (%s)', (mode) => {
    const caseArb = sequenceScenarioArb(mode).chain((s) =>
      fc
        .tuple(
          fc.array(relatedResponseArb(s, lateStartArb(s)), { minLength: 1, maxLength: 3 }),
          // Started before the trigger ended: related, but not an answer either.
          fc.array(relatedResponseArb(s, earlyStartArb(s)), { maxLength: 2 }),
          // Timely and related, but they don't match the response binding.
          fc.array(relatedNonMatchingArb(s, timelyStartArb(s)), { maxLength: 3 }),
          // Timely responses in another trace (same-trace) or with another correlation value (cross-trace).
          fc.array(unrelatedResponseArb(s, timelyStartArb(s)), { maxLength: 2 }),
        )
        .chain((groups) => shuffledWithIds(s.trigger, groups.flat()))
        .map(({ trigger, traces }) => ({ check: s.check, trigger, traces })),
    );

    fc.assert(
      fc.property(caseArb, ({ check, trigger, traces }) => {
        const result = evaluateSequence(check, traces);

        expect(result.status).toBe('violation');
        expect(result.evidence?.violatingSpans).toContainEqual(trigger);
        // The generators build exactly one trigger, so nothing else belongs in the evidence.
        expect(result.evidence?.violatingSpans).toHaveLength(1);
      }),
      { numRuns: 200 },
    );
  });
});

// Feature: ears-compiler, Property 17: Sequence violation detection (missing event)
// **Validates: Requirements 7.6, 8.7**
describe('Property 17: Sequence violation detection (missing event)', () => {
  it.each(SEQUENCE_MODES)('flags every trigger when no related response exists (%s)', (mode) => {
    const caseArb = sequenceScenarioArb(mode).chain((s) => {
      // Timing is irrelevant when nothing related answers, so spans land before, inside or after the window.
      const anyStartArb = fc.oneof(earlyStartArb(s), timelyStartArb(s), lateStartArb(s));
      return fc
        .tuple(
          // More triggers in the scenario trigger's trace (same-trace) or with its correlation value (cross-trace).
          fc.array(relatedTriggerArb(s, anyStartArb), { maxLength: 3 }),
          fc.array(relatedNonMatchingArb(s, anyStartArb), { maxLength: 3 }),
          fc.array(unrelatedResponseArb(s, anyStartArb), { maxLength: 3 }),
        )
        .chain(([extraTriggers, nonMatching, unrelated]) =>
          shuffledTriggersWithIds([s.trigger, ...extraTriggers], [...nonMatching, ...unrelated]),
        )
        .map(({ triggers, traces }) => ({ check: s.check, triggers, traces }));
    });

    fc.assert(
      fc.property(caseArb, ({ check, triggers, traces }) => {
        const result = evaluateSequence(check, traces);

        expect(result.status).toBe('violation');
        for (const trigger of triggers) {
          expect(result.evidence?.violatingSpans).toContainEqual(trigger);
        }
        expect(result.evidence?.violatingSpans).toHaveLength(triggers.length);
      }),
      { numRuns: 200 },
    );
  });
});

// Feature: ears-compiler, Property 18: Sequence compliance verification
// **Validates: Requirements 7.7, 8.6**
describe('Property 18: Sequence compliance verification', () => {
  it.each(SEQUENCE_MODES)('passes when every trigger has a related response within the window (%s)', (mode) => {
    const caseArb = sequenceScenarioArb(mode).chain((s) => {
      const anyStartArb = fc.oneof(earlyStartArb(s), timelyStartArb(s), lateStartArb(s));
      return fc
        .array(relatedTriggerArb(s, anyStartArb), { maxLength: 3 })
        .chain((extraTriggers) => {
          const triggers = [s.trigger, ...extraTriggers];
          // Each trigger gets its own answer: re-anchoring the scenario on a trigger keeps the
          // relation (same trace, or the shared correlation value) and moves the window to it.
          const answers = triggers.map((trigger) => {
            const anchored = { ...s, trigger };
            return relatedResponseArb(anchored, timelyStartArb(anchored));
          });
          return fc.tuple(
            fc.constant(triggers),
            fc.tuple(...answers),
            // Noise below matches the response binding or neither binding, so it adds no triggers
            // and can only add answers; none of it may turn the pass into a violation.
            fc.array(relatedResponseArb(s, lateStartArb(s)), { maxLength: 2 }),
            fc.array(relatedResponseArb(s, earlyStartArb(s)), { maxLength: 2 }),
            fc.array(unrelatedResponseArb(s, anyStartArb), { maxLength: 2 }),
            fc.array(relatedNonMatchingArb(s, anyStartArb), { maxLength: 3 }),
          );
        })
        .chain(([triggers, answers, ...noise]) => shuffledTriggersWithIds(triggers, [...answers, ...noise.flat()]))
        .map(({ traces }) => ({ check: s.check, traces }));
    });

    fc.assert(
      fc.property(caseArb, ({ check, traces }) => {
        const result = evaluateSequence(check, traces);

        expect(result.status).toBe('pass');
        expect(result.evidence).toBeUndefined();
      }),
      { numRuns: 200 },
    );
  });
});
