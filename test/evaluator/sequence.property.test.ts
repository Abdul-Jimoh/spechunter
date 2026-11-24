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
  type SequenceScenario,
} from './arbitraries.js';
import type { TraceSpan } from '../../src/evaluator/types.js';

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
// Every trigger gets its own response, so the check passes even though a response may answer only one trigger.
// **Validates: Requirements 7.7, 7.9, 7.10, 8.6**
describe('Property 18: Sequence compliance verification', () => {
  it.each(SEQUENCE_MODES)('passes when every trigger has its own related response within the window (%s)', (mode) => {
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

type Role = 'trigger' | 'response' | 'other';

/** Shuffles spans, gives each a unique spanId by position, and keeps each span's role. */
function shuffledByRole(tagged: { span: TraceSpan; role: Role }[]): fc.Arbitrary<{ span: TraceSpan; role: Role }[]> {
  return fc
    .shuffledSubarray(tagged, { minLength: tagged.length, maxLength: tagged.length })
    .map((order) => order.map((entry, i) => ({ ...entry, span: { ...entry.span, spanId: `span-${i}` } })));
}

/** The test's own reading of "valid answer", written from design.md rather than taken from the evaluator. */
function isValidAnswerForTest(s: SequenceScenario, trigger: TraceSpan, response: TraceSpan): boolean {
  if (trigger.traceId === response.traceId && trigger.spanId === response.spanId) return false;
  const key = s.correlationKey;
  const related =
    key === undefined
      ? trigger.traceId === response.traceId
      : Object.hasOwn(trigger.attributes, key) &&
        Object.hasOwn(response.attributes, key) &&
        trigger.attributes[key] === response.attributes[key];
  return related && response.startTime >= trigger.endTime && response.startTime <= trigger.endTime + s.windowMs;
}

/** Size of a maximum one-to-one matching, by trying every assignment of distinct responses to triggers. */
function bruteForceMaxMatching(valid: boolean[][], responseCount: number): number {
  const used = new Array<boolean>(responseCount).fill(false);
  const best = (t: number): number => {
    if (t === valid.length) return 0;
    let size = best(t + 1);
    for (let r = 0; r < responseCount; r++) {
      if (used[r] || !valid[t]![r]) continue;
      used[r] = true;
      size = Math.max(size, 1 + best(t + 1));
      used[r] = false;
    }
    return size;
  };
  return best(0);
}

// Feature: ears-compiler, Property 25: One response per trigger
// **Validates: Requirements 7.6, 7.9, 7.10**
describe('Property 25: One response per trigger', () => {
  it.each(SEQUENCE_MODES)('leaves exactly as many triggers unanswered as a maximum matching does (%s)', (mode) => {
    const caseArb = sequenceScenarioArb(mode).chain((s) => {
      const anyStartArb = fc.oneof(earlyStartArb(s), timelyStartArb(s), lateStartArb(s));
      return fc
        .array(relatedTriggerArb(s, anyStartArb), { maxLength: 4 })
        .chain((extraTriggers) => {
          const triggers = [s.trigger, ...extraTriggers];
          // Each response is placed before, inside or after the window of a randomly chosen trigger.
          const anchoredResponseArb = fc.constantFrom(...triggers).chain((trigger) => {
            const anchored = { ...s, trigger };
            return relatedResponseArb(
              anchored,
              fc.oneof(
                { arbitrary: timelyStartArb(anchored), weight: 3 },
                { arbitrary: earlyStartArb(anchored), weight: 1 },
                { arbitrary: lateStartArb(anchored), weight: 1 },
              ),
            );
          });
          return fc.tuple(
            fc.constant(triggers),
            fc.array(anchoredResponseArb, { maxLength: 5 }),
            fc.array(unrelatedResponseArb(s, anyStartArb), { maxLength: 2 }),
            fc.array(relatedNonMatchingArb(s, anyStartArb), { maxLength: 2 }),
          );
        })
        .chain(([triggers, responses, unrelated, nonMatching]) =>
          shuffledByRole([
            ...triggers.map((span) => ({ span, role: 'trigger' as const })),
            ...[...responses, ...unrelated].map((span) => ({ span, role: 'response' as const })),
            ...nonMatching.map((span) => ({ span, role: 'other' as const })),
          ]),
        )
        .map((placed) => ({
          s,
          traces: placed.map((entry) => entry.span),
          triggers: placed.filter((entry) => entry.role === 'trigger').map((entry) => entry.span),
          responses: placed.filter((entry) => entry.role === 'response').map((entry) => entry.span),
        }));
    });

    fc.assert(
      fc.property(caseArb, ({ s, traces, triggers, responses }) => {
        const valid = triggers.map((trigger) => responses.map((response) => isValidAnswerForTest(s, trigger, response)));
        const unmatched = triggers.length - bruteForceMaxMatching(valid, responses.length);

        const result = evaluateSequence(s.check, traces);
        const evidence = result.evidence?.violatingSpans ?? [];

        expect(evidence).toHaveLength(unmatched);
        expect(result.status).toBe(unmatched === 0 ? 'pass' : 'violation');
        const triggerIds = new Set(triggers.map((trigger) => trigger.spanId));
        for (const span of evidence) expect(triggerIds.has(span.spanId)).toBe(true);
        expect(new Set(evidence.map((span) => span.spanId)).size).toBe(evidence.length);
      }),
      { numRuns: 200 },
    );
  });
});
