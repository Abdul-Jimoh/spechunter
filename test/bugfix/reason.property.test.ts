import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { parseReason } from '../../src/bugfix/reason.js';
import type { CheckShape } from '../../src/api/types.js';
import type { TimingConstraint } from '../../src/ears/types.js';
import type { CompiledCheck, ErrorRateCheck, LatencyCheck, SequenceCheck } from '../../src/checks/types.js';
import type { EvaluationResult, TraceSpan } from '../../src/evaluator/types.js';
import {
  calculateDuration,
  evaluate,
  formatDuration,
  matchesBinding,
  toMilliseconds,
} from '../../src/evaluator/reference.js';
import {
  classifiedSpanArb,
  compiledCheckArb,
  correlationKeyOf,
  matchingSpanArb,
  nonMatchingSpanArb,
  relatedTriggerArb,
  satisfiableErrorRateCheckArb,
  satisfiableLatencyCheckArb,
  SEQUENCE_MODES,
  sequenceScenarioArb,
  shuffledTriggersWithIds,
  spanNameArb,
  TIME_UNITS,
  tracesArb,
  TRIGGER_CORRELATION_VALUE,
  unrelatedResponseArb,
  withEndTime,
  type SequenceScenario,
} from '../evaluator/arbitraries.js';

// Feature: bugfix-and-mcp, Property 17: The reason parses back to the evaluator's numbers
// **Validates: Requirements 11.2, 11.7**

const RUNS = { numRuns: 100 };
const SHAPES: readonly CheckShape[] = ['latency', 'error-rate', 'sequence'];
const UNKNOWN = { shape: 'unknown' };

// Span names come from bindings and may hold quotes and text that looks like another reason.
const ADVERSARIAL_NAMES = [
  'a" span(s) exceeded 1 ms; slowest took 9 ms "b',
  'x" spans failed (50%) in a 1 s window covering span ends 1 to 2, above the 1% ceiling',
  'y" span(s) had no "z" span within 7 ms in the same trace',
  '"',
  'q"uote',
  'line\nbreak',
] as const;
const nameArb = fc.oneof(
  { arbitrary: spanNameArb, weight: 2 },
  { arbitrary: fc.constantFrom(...ADVERSARIAL_NAMES), weight: 1 },
);

// Correlation keys outside ATTRIBUTE_KEYS, so they never collide with a binding's filters.
const AMBIGUOUS_KEY_FRAGMENT = '" span within ';
const ADVERSARIAL_KEYS = [
  'with "quotes"',
  'k" span within 7 ms sharing z',
  'k" span within 7 ms in the same trace',
  'a\nb',
] as const;

// Fractional and tiny values print through String(number), exponents included.
const fractionalTimingArb: fc.Arbitrary<TimingConstraint> = fc
  .record(
    {
      value: fc.constantFrom(0.125, 0.5, 1.5, 2.25, 1234.5678, 0.0005, 1e-7),
      unit: fc.constantFrom(...TIME_UNITS),
    },
    { noNullPrototype: true },
  )
  .map(({ value, unit }) => ({ value, unit, rawText: `${value} ${unit}` }));

function withFractionalTiming(timing: TimingConstraint): fc.Arbitrary<TimingConstraint> {
  return fc.oneof(fc.constant(timing), fractionalTimingArb);
}

const fractionArb = fc.constantFrom(0, 0.125, 0.5, 0.75);
const durationArb = fc.tuple(fc.integer({ min: 0, max: 10_000 }), fractionArb).map(([d, f]) => d + f);
const percentageArb = fc.oneof(fc.integer({ min: 0, max: 99 }), fc.constantFrom(0.5, 27.5, 33.333, 99.99, 1e-7));

function reasonOf(result: EvaluationResult): string {
  expect(result.status).toBe('violation');
  return result.evidence!.reason;
}

/**
 * formatDuration prints seconds to three decimals, so a duration of a second or more parses back
 * to the whole milliseconds it printed; below a second it prints String(ms) and parses back exactly.
 */
function expectPrintedDuration(parsed: number, raw: number): void {
  expect(formatDuration(parsed)).toBe(formatDuration(raw));
  if (Math.abs(raw) < 1000) expect(parsed).toBe(raw);
  else expect(Number.isInteger(parsed)).toBe(true);
}

function printedPercentage(errorCount: number, total: number): number {
  return Number(((errorCount / total) * 100).toFixed(2));
}

function expectUnknownForOtherShapes(reason: string, shape: CheckShape): void {
  for (const other of SHAPES) {
    if (other !== shape) expect(parseReason(reason, other)).toEqual(UNKNOWN);
  }
}

// A reason whose free text holds no quote cannot be mistaken for another shape's format.
function quoteFree(...texts: (string | undefined)[]): boolean {
  return texts.every((text) => text === undefined || !text.includes('"'));
}

const latencyScenarioArb = satisfiableLatencyCheckArb
  .chain((check) =>
    fc.tuple(nameArb, withFractionalTiming(check.threshold)).map(
      ([spanName, threshold]): LatencyCheck => ({
        ...check,
        threshold,
        spanBinding: { ...check.spanBinding, spanName },
      }),
    ),
  )
  .chain((check) => {
    const thresholdMs = toMilliseconds(check.threshold);
    const overArb = fc.tuple(fc.integer({ min: 1, max: 5_000 }), fractionArb).map(([d, f]) => thresholdMs + d + f);
    return fc
      .tuple(
        fc.array(matchingSpanArb(check.spanBinding, overArb), { minLength: 1, maxLength: 5 }),
        fc.array(matchingSpanArb(check.spanBinding, durationArb), { maxLength: 10 }),
        fc.array(nonMatchingSpanArb(check.spanBinding, durationArb), { maxLength: 10 }),
      )
      .chain((groups) => fc.shuffledSubarray(groups.flat(), { minLength: groups.flat().length }))
      .map((traces) => ({ check, traces }));
  });

const errorRateScenarioArb = satisfiableErrorRateCheckArb
  .filter(
    (check) =>
      check.errorCondition === undefined ||
      !(check.spanBinding.attributes ?? []).some((filter) => filter.key === check.errorCondition!.attribute),
  )
  .chain((check) =>
    fc.tuple(nameArb, withFractionalTiming(check.timeWindow), percentageArb).map(
      ([spanName, timeWindow, thresholdPercentage]): ErrorRateCheck => ({
        ...check,
        timeWindow,
        thresholdPercentage,
        spanBinding: { ...check.spanBinding, spanName },
      }),
    ),
  )
  .chain((check) =>
    fc.record(
      {
        check: fc.constant(check),
        // Every matching span ends at the same time, so the evaluator has exactly one window to
        // judge and the counts in the reason are known in advance.
        end: fc.integer({ min: 0, max: 600_000 }),
        errors: fc.array(classifiedSpanArb(check.spanBinding, check.errorCondition, true, durationArb), {
          minLength: 1,
          maxLength: 15,
        }),
        passes: fc.array(classifiedSpanArb(check.spanBinding, check.errorCondition, false, durationArb), {
          maxLength: 15,
        }),
        others: fc.array(nonMatchingSpanArb(check.spanBinding, durationArb), { maxLength: 10 }),
      },
      { noNullPrototype: true },
    ),
  );

/** Renames the check's span names and, in cross-trace mode, its correlation key, on the trigger span too. */
function renamed(
  s: SequenceScenario,
  triggerName: string,
  responseName: string,
  key: string | undefined,
  timeWindow: TimingConstraint,
): SequenceScenario {
  let { triggerEvent, responseEvent } = s.check;
  triggerEvent = { ...triggerEvent, spanName: triggerName };
  responseEvent = { ...responseEvent, spanName: responseName };
  let trigger: TraceSpan = { ...s.trigger, spanName: triggerName };
  if (s.correlationKey !== undefined && key !== undefined) {
    if (responseEvent.correlationAttribute !== undefined) responseEvent = { ...responseEvent, correlationAttribute: key };
    else triggerEvent = { ...triggerEvent, correlationAttribute: key };
    const { [s.correlationKey]: _old, ...attributes } = trigger.attributes;
    trigger = { ...trigger, attributes: { ...attributes, [key]: TRIGGER_CORRELATION_VALUE } };
  }
  const check: SequenceCheck = { ...s.check, triggerEvent, responseEvent, timeWindow };
  const correlationKey = correlationKeyOf(check);
  return {
    check,
    mode: s.mode,
    windowMs: toMilliseconds(timeWindow),
    ...(correlationKey === undefined ? {} : { correlationKey }),
    trigger,
  };
}

const startArb = fc.integer({ min: 0, max: 700_000 });

// Responses unrelated to the trigger are unrelated to every related trigger too, so every
// trigger is left unanswered and the count in the reason is the number of triggers.
const sequenceScenarioWithSpansArb = fc
  .constantFrom(...SEQUENCE_MODES)
  .chain((mode) => sequenceScenarioArb(mode))
  .chain((s) =>
    fc
      .tuple(
        nameArb,
        nameArb,
        fc.option(fc.constantFrom(...ADVERSARIAL_KEYS), { nil: undefined }),
        withFractionalTiming(s.check.timeWindow),
      )
      .filter(([triggerName, responseName]) => triggerName !== responseName)
      .map(([triggerName, responseName, key, window]) => renamed(s, triggerName, responseName, key, window)),
  )
  .chain((s) =>
    fc
      .tuple(
        fc.array(relatedTriggerArb(s, startArb), { maxLength: 4 }),
        fc.array(unrelatedResponseArb(s, startArb), { maxLength: 6 }),
      )
      .chain(([extraTriggers, responses]) => shuffledTriggersWithIds([s.trigger, ...extraTriggers], responses))
      .map(({ triggers, traces }) => ({ s, triggers, traces })),
  );

describe('Property 17: the reason parses back to the evaluator\'s numbers', () => {
  it('latency: the slow count and the slowest duration', () => {
    fc.assert(
      fc.property(latencyScenarioArb, ({ check, traces }) => {
        const reason = reasonOf(evaluate({ check, traces }));
        const thresholdMs = toMilliseconds(check.threshold);
        const slow = traces
          .filter((span) => matchesBinding(span, check.spanBinding))
          .map(calculateDuration)
          .filter((duration) => duration > thresholdMs);

        const parsed = parseReason(reason, 'latency');
        expect(parsed.shape).toBe('latency');
        if (parsed.shape !== 'latency') return;
        expect(parsed.slowCount).toBe(slow.length);
        expectPrintedDuration(parsed.slowestMs, Math.max(...slow));
        if (quoteFree(check.spanBinding.spanName)) expectUnknownForOtherShapes(reason, 'latency');
      }),
      RUNS,
    );
  });

  it('error-rate: the failure counts, percentage and window', () => {
    fc.assert(
      fc.property(errorRateScenarioArb, ({ check, end, errors, passes, others }) => {
        const matching = [...errors, ...passes].map((span) => withEndTime(span, end));
        const result = evaluate({ check, traces: [...matching, ...others] });
        fc.pre(result.status === 'violation');
        const reason = reasonOf(result);
        const total = matching.length;

        const parsed = parseReason(reason, 'error-rate');
        expect(parsed.shape).toBe('error-rate');
        if (parsed.shape !== 'error-rate') return;
        expect(parsed.errorCount).toBe(errors.length);
        expect(parsed.total).toBe(total);
        expect(parsed.percentage).toBe(printedPercentage(errors.length, total));
        expectPrintedDuration(parsed.windowMs, toMilliseconds(check.timeWindow));
        if (quoteFree(check.spanBinding.spanName)) expectUnknownForOtherShapes(reason, 'error-rate');
      }),
      RUNS,
    );
  });

  it('sequence: the unanswered count and the window', () => {
    fc.assert(
      fc.property(sequenceScenarioWithSpansArb, ({ s, triggers, traces }) => {
        const reason = reasonOf(evaluate({ check: s.check, traces }));
        const parsed = parseReason(reason, 'sequence');

        // A correlation key holding the reason's own window text can make the reason read two
        // ways; the parser must then say unknown rather than pick one.
        if (parsed.shape === 'unknown') {
          expect(s.correlationKey ?? '').toContain(AMBIGUOUS_KEY_FRAGMENT);
          return;
        }
        expect(parsed.shape).toBe('sequence');
        if (parsed.shape !== 'sequence') return;
        expect(parsed.unansweredCount).toBe(triggers.length);
        expectPrintedDuration(parsed.windowMs, s.windowMs);
        if (quoteFree(s.check.triggerEvent.spanName, s.check.responseEvent.spanName, s.correlationKey)) {
          expectUnknownForOtherShapes(reason, 'sequence');
        }
      }),
      RUNS,
    );
  });

  it('any generated check and span set: the same shape and the evaluator\'s counts', () => {
    fc.assert(
      fc.property(compiledCheckArb, tracesArb, (check: CompiledCheck, traces) => {
        const result = evaluate({ check, traces });
        fc.pre(result.status === 'violation');
        const reason = reasonOf(result);
        const spans = result.evidence!.violatingSpans;
        const parsed = parseReason(reason, check.type);

        switch (parsed.shape) {
          case 'latency':
            expect(parsed.slowCount).toBe(spans.length);
            expectPrintedDuration(parsed.slowestMs, Math.max(...spans.map(calculateDuration)));
            break;
          case 'error-rate': {
            expect(check.type).toBe('error-rate');
            const errorCheck = check as ErrorRateCheck;
            expect(parsed.errorCount).toBe(spans.length);
            expect(parsed.total).toBeGreaterThanOrEqual(Math.max(parsed.errorCount, errorCheck.minRequestCount, 1));
            expect(parsed.percentage).toBe(printedPercentage(parsed.errorCount, parsed.total));
            expectPrintedDuration(parsed.windowMs, toMilliseconds(errorCheck.timeWindow));
            break;
          }
          case 'sequence':
            expect(parsed.unansweredCount).toBe(spans.length);
            expectPrintedDuration(parsed.windowMs, toMilliseconds((check as SequenceCheck).timeWindow));
            break;
          default:
            expect.unreachable(`reason did not parse: ${reason}`);
        }
        expect(parsed.shape).toBe(check.type);
        expectUnknownForOtherShapes(reason, check.type);
      }),
      RUNS,
    );
  });
});
