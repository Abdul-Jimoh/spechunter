import * as fc from 'fast-check';
import type { TimeUnit, TimingConstraint } from '../../src/ears/types.js';
import type {
  AttributeFilter,
  CheckMetadata,
  CompiledCheck,
  ErrorConditionRule,
  ErrorRateCheck,
  LatencyCheck,
  SequenceCheck,
  SpanBinding,
} from '../../src/checks/types.js';
import type { TraceSpan } from '../../src/evaluator/types.js';
import { matchesBinding, toMilliseconds } from '../../src/evaluator/reference.js';

// Small pools so generated spans actually match generated bindings; with free-form strings
// almost every span would be filtered out and the evaluators' interesting paths never run.
export const SPAN_NAMES = ['auth.login', 'db.query', 'order.place', 'notification.email'] as const;
export const ATTRIBUTE_KEYS = ['error', 'status_code', 'order.id', 'db.system'] as const;
export const TRACE_IDS = ['trace-a', 'trace-b', 'trace-c'] as const;
export const TIME_UNITS: readonly TimeUnit[] = ['ms', 'milliseconds', 's', 'seconds', 'm', 'minutes'];

// fast-check 4 may build records with a null prototype; every record here asks for plain
// objects so results compare the same way as values built by hand or by structuredClone.
const plain = { noNullPrototype: true } as const;

export const spanNameArb: fc.Arbitrary<string> = fc.constantFrom(...SPAN_NAMES);
export const attributeKeyArb: fc.Arbitrary<string> = fc.constantFrom(...ATTRIBUTE_KEYS);

export const attributeValueArb: fc.Arbitrary<string | number | boolean> = fc.oneof(
  fc.constantFrom('', 'true', 'false', 'postgresql', 'order-1', 'order-2'),
  fc.integer({ min: 0, max: 3 }),
  fc.boolean(),
);

export const attributesArb: fc.Arbitrary<Record<string, string | number | boolean>> = fc.dictionary(
  attributeKeyArb,
  attributeValueArb,
  { maxKeys: ATTRIBUTE_KEYS.length, noNullPrototype: true },
);

/** A rule with one attribute and exactly one operator; operands come from the same pools as span values. */
export const errorConditionRuleArb: fc.Arbitrary<ErrorConditionRule> = fc.oneof(
  fc.record({ attribute: attributeKeyArb, equals: attributeValueArb }, plain),
  fc.record({ attribute: attributeKeyArb, notEquals: attributeValueArb }, plain),
  fc.record({ attribute: attributeKeyArb, gte: fc.integer({ min: 0, max: 3 }) }, plain),
  fc.record({ attribute: attributeKeyArb, lte: fc.integer({ min: 0, max: 3 }) }, plain),
);

export const spanStatusArb: fc.Arbitrary<'UNSET' | 'OK' | 'ERROR'> = fc.constantFrom('UNSET', 'OK', 'ERROR');

/** Filter values are only string | number, matching AttributeFilter. */
export const attributeFilterArb: fc.Arbitrary<AttributeFilter> = fc.record(
  {
    key: attributeKeyArb,
    value: fc.oneof(
      fc.constantFrom('true', 'false', 'postgresql', 'order-1', 'order-2'),
      fc.integer({ min: 0, max: 3 }),
    ),
  },
  { requiredKeys: ['key'], ...plain },
);

export const spanBindingArb: fc.Arbitrary<SpanBinding> = fc.record(
  {
    spanName: spanNameArb,
    attributes: fc.array(attributeFilterArb, { maxLength: 2 }),
    errorCondition: errorConditionRuleArb,
    correlationAttribute: attributeKeyArb,
  },
  { requiredKeys: ['spanName'], ...plain },
);

export const timingConstraintArb: fc.Arbitrary<TimingConstraint> = fc
  .record({ value: fc.integer({ min: 0, max: 5_000 }), unit: fc.constantFrom(...TIME_UNITS) }, plain)
  .map(({ value, unit }) => ({ value, unit, rawText: `within ${value} ${unit}` }));

export const checkMetadataArb: fc.Arbitrary<CheckMetadata> = fc.record(
  {
    requirementId: fc.string({ minLength: 1, maxLength: 12 }),
    requirementText: fc.string({ maxLength: 40 }),
    filePath: fc.constant('.kiro/specs/demo/requirements.md'),
    lineNumber: fc.integer({ min: 1, max: 10_000 }),
    requirementNumber: fc.integer({ min: 1, max: 20 }).map(String),
    criterionNumber: fc.integer({ min: 1, max: 20 }).map(String),
  },
  { requiredKeys: ['requirementId', 'requirementText'], ...plain },
);

const checkIdArb = fc.integer({ min: 1, max: 9_999 }).map((n) => `check-${n}`);

export const latencyCheckArb: fc.Arbitrary<LatencyCheck> = fc.record(
  {
    type: fc.constant('latency' as const),
    id: checkIdArb,
    threshold: timingConstraintArb,
    spanBinding: spanBindingArb,
    metadata: checkMetadataArb,
  },
  plain,
);

export const errorRateCheckArb: fc.Arbitrary<ErrorRateCheck> = fc.record(
  {
    type: fc.constant('error-rate' as const),
    id: checkIdArb,
    thresholdPercentage: fc.integer({ min: 0, max: 100 }),
    timeWindow: timingConstraintArb,
    minRequestCount: fc.integer({ min: 0, max: 10 }),
    spanBinding: spanBindingArb,
    errorCondition: errorConditionRuleArb,
    metadata: checkMetadataArb,
  },
  { requiredKeys: ['type', 'id', 'thresholdPercentage', 'timeWindow', 'minRequestCount', 'spanBinding', 'metadata'], ...plain },
);

export const sequenceCheckArb: fc.Arbitrary<SequenceCheck> = fc.record(
  {
    type: fc.constant('sequence' as const),
    id: checkIdArb,
    triggerEvent: spanBindingArb,
    responseEvent: spanBindingArb,
    timeWindow: timingConstraintArb,
    metadata: checkMetadataArb,
  },
  plain,
);

export const compiledCheckArb: fc.Arbitrary<CompiledCheck> = fc.oneof(
  latencyCheckArb,
  errorRateCheckArb,
  sequenceCheckArb,
);

/** A span with endTime >= startTime; durations reach past every generated threshold in ms. */
export const traceSpanArb: fc.Arbitrary<TraceSpan> = fc
  .record(
    {
      spanId: fc.integer({ min: 0, max: 1_000_000 }).map((n) => `span-${n}`),
      traceId: fc.constantFrom(...TRACE_IDS),
      spanName: spanNameArb,
      startTime: fc.integer({ min: 0, max: 600_000 }),
      duration: fc.integer({ min: 0, max: 10_000 }),
      attributes: attributesArb,
      parentSpanId: fc.integer({ min: 0, max: 1_000_000 }).map((n) => `span-${n}`),
      status: spanStatusArb,
    },
    { requiredKeys: ['spanId', 'traceId', 'spanName', 'startTime', 'duration', 'attributes'], ...plain },
  )
  .map(({ duration, ...span }) => ({ ...span, endTime: span.startTime + duration }));

export const tracesArb: fc.Arbitrary<TraceSpan[]> = fc.array(traceSpanArb, { maxLength: 40 });

/**
 * Attributes a span must carry to satisfy every filter in the binding, or undefined when two
 * filters on the same key ask for different values (no span can match such a binding).
 */
export function requiredAttributes(
  binding: SpanBinding,
): Record<string, string | number | boolean> | undefined {
  const fixed = new Map<string, string | number>();
  const present = new Set<string>();
  for (const filter of binding.attributes ?? []) {
    if (filter.value === undefined) {
      present.add(filter.key);
      continue;
    }
    if (fixed.has(filter.key) && fixed.get(filter.key) !== filter.value) return undefined;
    fixed.set(filter.key, filter.value);
  }
  const required: Record<string, string | number | boolean> = {};
  for (const key of present) required[key] = 'present';
  for (const [key, value] of fixed) required[key] = value;
  return required;
}

/** Latency checks whose binding some span can actually match. */
export const satisfiableLatencyCheckArb: fc.Arbitrary<LatencyCheck> = latencyCheckArb.filter(
  (check) => requiredAttributes(check.spanBinding) !== undefined,
);

function spanArb(
  spanNameArb: fc.Arbitrary<string>,
  durationArb: fc.Arbitrary<number>,
  shapeAttributes: (base: Record<string, string | number | boolean>) => Record<string, string | number | boolean>,
): fc.Arbitrary<TraceSpan> {
  return fc
    .record(
      {
        spanId: fc.integer({ min: 0, max: 1_000_000 }).map((n) => `span-${n}`),
        traceId: fc.constantFrom(...TRACE_IDS),
        spanName: spanNameArb,
        startTime: fc.integer({ min: 0, max: 600_000 }),
        duration: durationArb,
        attributes: attributesArb,
        status: spanStatusArb,
      },
      { requiredKeys: ['spanId', 'traceId', 'spanName', 'startTime', 'duration', 'attributes'], ...plain },
    )
    .map(({ duration, attributes, ...span }) => ({
      ...span,
      attributes: shapeAttributes(attributes),
      endTime: span.startTime + duration,
    }));
}

/** Spans that satisfy `binding`; throws if the binding is unsatisfiable (see requiredAttributes). */
export function matchingSpanArb(binding: SpanBinding, durationArb: fc.Arbitrary<number>): fc.Arbitrary<TraceSpan> {
  const required = requiredAttributes(binding);
  if (required === undefined) throw new Error(`Binding for "${binding.spanName}" cannot be satisfied`);
  return spanArb(fc.constant(binding.spanName), durationArb, (base) => ({ ...base, ...required }));
}

/**
 * Spans that fail `binding`: either a different span name, or (when the binding filters on
 * attributes) the right name with one filtered key removed.
 */
export function nonMatchingSpanArb(binding: SpanBinding, durationArb: fc.Arbitrary<number>): fc.Arbitrary<TraceSpan> {
  const otherName = spanArb(
    fc.constantFrom(...SPAN_NAMES.filter((name) => name !== binding.spanName)),
    durationArb,
    (base) => base,
  );
  const filters = binding.attributes ?? [];
  const required = requiredAttributes(binding);
  if (filters.length === 0 || required === undefined) return otherName;
  const missingKey = spanArb(fc.constant(binding.spanName), durationArb, (base) => {
    const attributes = { ...base, ...required };
    delete attributes[filters[0]!.key];
    return attributes;
  });
  return fc.oneof(otherName, missingKey);
}

/** Error-rate checks whose binding some span can actually match. */
export const satisfiableErrorRateCheckArb: fc.Arbitrary<ErrorRateCheck> = errorRateCheckArb.filter(
  (check) => requiredAttributes(check.spanBinding) !== undefined,
);

/** Moves a span so it ends at `endTime`, keeping its duration. */
export function withEndTime(span: TraceSpan, endTime: number): TraceSpan {
  return { ...span, startTime: endTime - (span.endTime - span.startTime), endTime };
}

/**
 * Spans that satisfy `binding` and are (or are not) errors under `rule`, as isErrorSpan
 * decides. Without a rule the status carries the outcome; with one the status is random,
 * since the rule replaces the status test. The rule's attribute must lie outside the
 * binding's filters, or setting it could break the match.
 */
export function classifiedSpanArb(
  binding: SpanBinding,
  rule: ErrorConditionRule | undefined,
  isError: boolean,
  durationArb: fc.Arbitrary<number>,
): fc.Arbitrary<TraceSpan> {
  const base = matchingSpanArb(binding, durationArb);
  if (rule === undefined) {
    const status = isError ? fc.constant('ERROR' as const) : fc.constantFrom('OK' as const, 'UNSET' as const, undefined);
    return fc.tuple(base, status).map(([span, s]) => {
      const { status: _ignored, ...rest } = span;
      return s === undefined ? rest : { ...rest, status: s };
    });
  }
  if ((binding.attributes ?? []).some((filter) => filter.key === rule.attribute)) {
    throw new Error(`Rule attribute "${rule.attribute}" overlaps the binding's filters`);
  }
  return fc
    .tuple(base, ruleValueArb(rule, isError))
    .map(([span, value]) => ({ ...span, attributes: { ...span.attributes, [rule.attribute]: value } }));
}

function ruleValueArb(rule: ErrorConditionRule, isError: boolean): fc.Arbitrary<string | number | boolean> {
  const step = fc.integer({ min: 0, max: 300 });
  // A string prefixed with "not-" differs from every number and from the operand itself.
  if (rule.equals !== undefined) return fc.constant(isError ? rule.equals : `not-${String(rule.equals)}`);
  if (rule.notEquals !== undefined) return fc.constant(isError ? `not-${String(rule.notEquals)}` : rule.notEquals);
  if (rule.gte !== undefined) return step.map((d) => (isError ? rule.gte + d : rule.gte - 1 - d));
  return step.map((d) => (isError ? rule.lte - d : rule.lte + 1 + d));
}

// ---------------------------------------------------------------------------
// Sequence scenarios: one trigger span plus responses placed relative to it.
// ---------------------------------------------------------------------------

/** same-trace: no correlation attribute, answers must share the traceId. cross-trace: answers share a correlation value. */
export type SequenceMode = 'same-trace' | 'cross-trace';
export const SEQUENCE_MODES: readonly SequenceMode[] = ['same-trace', 'cross-trace'];

// Outside the attribute value pools, so random attributes never collide with these.
export const TRIGGER_CORRELATION_VALUE = 'corr-trigger';
export const OTHER_CORRELATION_VALUE = 'corr-other';

/** The attribute the evaluator correlates on: the response binding's, else the trigger's. */
export function correlationKeyOf(check: SequenceCheck): string | undefined {
  return check.responseEvent.correlationAttribute ?? check.triggerEvent.correlationAttribute;
}

function withoutCorrelation(binding: SpanBinding): SpanBinding {
  const { correlationAttribute: _ignored, ...rest } = binding;
  return rest;
}

// Setting or deleting a key a binding filters on could break the match, so correlation keys avoid them.
function freeCorrelationKeys(check: SequenceCheck): string[] {
  const used = new Set(
    [...(check.triggerEvent.attributes ?? []), ...(check.responseEvent.attributes ?? [])].map((f) => f.key),
  );
  return ATTRIBUTE_KEYS.filter((key) => !used.has(key));
}

/**
 * Sequence checks where both bindings are satisfiable and no span can match both (the
 * span names differ). In cross-trace mode the effective correlation key sits on the
 * response, on the trigger only (the fallback), or on both, where the response's wins.
 */
export function sequenceCheckInModeArb(mode: SequenceMode): fc.Arbitrary<SequenceCheck> {
  const base = sequenceCheckArb
    .chain((check) =>
      fc
        .constantFrom(...SPAN_NAMES.filter((name) => name !== check.triggerEvent.spanName))
        .map((spanName) => ({ ...check, responseEvent: { ...check.responseEvent, spanName } })),
    )
    .filter(
      (check) =>
        requiredAttributes(check.triggerEvent) !== undefined && requiredAttributes(check.responseEvent) !== undefined,
    );

  if (mode === 'same-trace') {
    return base.map((check) => ({
      ...check,
      triggerEvent: withoutCorrelation(check.triggerEvent),
      responseEvent: withoutCorrelation(check.responseEvent),
    }));
  }

  return base
    .filter((check) => freeCorrelationKeys(check).length > 0)
    .chain((check) =>
      fc
        .tuple(
          fc.constantFrom(...freeCorrelationKeys(check)),
          fc.constantFrom('response' as const, 'trigger' as const, 'both' as const),
          attributeKeyArb,
        )
        .map(([key, placement, ignoredTriggerKey]) => {
          const trigger = withoutCorrelation(check.triggerEvent);
          const response = withoutCorrelation(check.responseEvent);
          if (placement === 'trigger') {
            return { ...check, triggerEvent: { ...trigger, correlationAttribute: key }, responseEvent: response };
          }
          return {
            ...check,
            triggerEvent: placement === 'both' ? { ...trigger, correlationAttribute: ignoredTriggerKey } : trigger,
            responseEvent: { ...response, correlationAttribute: key },
          };
        }),
    );
}

export interface SequenceScenario {
  check: SequenceCheck;
  mode: SequenceMode;
  windowMs: number;
  /** Defined exactly in cross-trace mode. */
  correlationKey?: string;
  trigger: TraceSpan;
}

const sequenceDurationArb = fc.integer({ min: 0, max: 10_000 });

/** A check plus one trigger span; the trigger carries TRIGGER_CORRELATION_VALUE in cross-trace mode. */
export function sequenceScenarioArb(mode: SequenceMode): fc.Arbitrary<SequenceScenario> {
  return sequenceCheckInModeArb(mode).chain((check) => {
    const correlationKey = correlationKeyOf(check);
    // Starting at 20 s keeps early responses (up to 10 s before the trigger ends) at positive times.
    return fc
      .tuple(matchingSpanArb(check.triggerEvent, sequenceDurationArb), fc.integer({ min: 20_000, max: 600_000 }))
      .map(([span, start]) => {
        const placed = withStartTime(span, start);
        return {
          check,
          mode,
          windowMs: toMilliseconds(check.timeWindow),
          ...(correlationKey === undefined ? {} : { correlationKey }),
          trigger:
            correlationKey === undefined ? placed : withAttribute(placed, correlationKey, TRIGGER_CORRELATION_VALUE),
        };
      });
  });
}

/** Moves a span so it starts at `startTime`, keeping its duration. */
export function withStartTime(span: TraceSpan, startTime: number): TraceSpan {
  return { ...span, startTime, endTime: startTime + (span.endTime - span.startTime) };
}

function withAttribute(span: TraceSpan, key: string, value: string | number | boolean): TraceSpan {
  return { ...span, attributes: { ...span.attributes, [key]: value } };
}

function withoutAttribute(span: TraceSpan, key: string): TraceSpan {
  const { [key]: _ignored, ...attributes } = span.attributes;
  return { ...span, attributes };
}

function otherTraceIdArb(traceId: string): fc.Arbitrary<string> {
  return fc.constantFrom(...TRACE_IDS.filter((id) => id !== traceId));
}

/** Start times strictly after the window closes (trigger end + T). */
export function lateStartArb(s: SequenceScenario): fc.Arbitrary<number> {
  const first = s.trigger.endTime + s.windowMs + 1;
  return fc.oneof(
    { arbitrary: fc.constant(first), weight: 1 },
    { arbitrary: fc.integer({ min: first, max: first + 10_000 }), weight: 3 },
  );
}

/** Start times strictly before the trigger ends. */
export function earlyStartArb(s: SequenceScenario): fc.Arbitrary<number> {
  const last = s.trigger.endTime - 1;
  return fc.oneof(
    { arbitrary: fc.constant(last), weight: 1 },
    { arbitrary: fc.integer({ min: last - 10_000, max: last }), weight: 3 },
  );
}

/** Start times inside the inclusive window [trigger end, trigger end + T], weighted towards both edges. */
export function timelyStartArb(s: SequenceScenario): fc.Arbitrary<number> {
  const open = s.trigger.endTime;
  const close = open + s.windowMs;
  return fc.oneof(
    { arbitrary: fc.constant(open), weight: 1 },
    { arbitrary: fc.constant(close), weight: 1 },
    { arbitrary: fc.integer({ min: open, max: close }), weight: 3 },
  );
}

/**
 * Places a span so the evaluator relates it to the trigger: the trigger's trace in
 * same-trace mode; a different trace with the trigger's correlation value in cross-trace mode.
 */
function relatedArb(
  s: SequenceScenario,
  spanArb: fc.Arbitrary<TraceSpan>,
  startArb: fc.Arbitrary<number>,
): fc.Arbitrary<TraceSpan> {
  const key = s.correlationKey;
  if (key === undefined) {
    return fc
      .tuple(spanArb, startArb)
      .map(([span, start]) => ({ ...withStartTime(span, start), traceId: s.trigger.traceId }));
  }
  return fc
    .tuple(spanArb, startArb, otherTraceIdArb(s.trigger.traceId))
    .map(([span, start, traceId]) =>
      withAttribute({ ...withStartTime(span, start), traceId }, key, TRIGGER_CORRELATION_VALUE),
    );
}

/** Response spans related to the trigger, starting at times from `startArb`. */
export function relatedResponseArb(s: SequenceScenario, startArb: fc.Arbitrary<number>): fc.Arbitrary<TraceSpan> {
  return relatedArb(s, matchingSpanArb(s.check.responseEvent, sequenceDurationArb), startArb);
}

/** Spans related to the trigger that match neither binding, so they neither answer it nor add triggers. */
export function relatedNonMatchingArb(s: SequenceScenario, startArb: fc.Arbitrary<number>): fc.Arbitrary<TraceSpan> {
  return relatedArb(s, nonMatchingSpanArb(s.check.responseEvent, sequenceDurationArb), startArb).filter(
    (span) => !matchesBinding(span, s.check.triggerEvent) && !matchesBinding(span, s.check.responseEvent),
  );
}

/**
 * Response spans the evaluator must not relate to the trigger: another trace in same-trace
 * mode; in cross-trace mode a different correlation value or none, in any trace (the
 * trigger's included, since correlation replaces the trace test).
 */
export function unrelatedResponseArb(s: SequenceScenario, startArb: fc.Arbitrary<number>): fc.Arbitrary<TraceSpan> {
  const spanArb = matchingSpanArb(s.check.responseEvent, sequenceDurationArb);
  const key = s.correlationKey;
  if (key === undefined) {
    return fc
      .tuple(spanArb, startArb, otherTraceIdArb(s.trigger.traceId))
      .map(([span, start, traceId]) => ({ ...withStartTime(span, start), traceId }));
  }
  return fc
    .tuple(spanArb, startArb, fc.constantFrom(...TRACE_IDS), fc.boolean())
    .map(([span, start, traceId, dropKey]) => {
      const placed = { ...withStartTime(span, start), traceId };
      return dropKey ? withoutAttribute(placed, key) : withAttribute(placed, key, OTHER_CORRELATION_VALUE);
    });
}

/**
 * Shuffles the trigger in with the other spans and gives every span a unique spanId by
 * position, returning the trigger as it appears in `traces`.
 */
export function shuffledWithIds(
  trigger: TraceSpan,
  others: TraceSpan[],
): fc.Arbitrary<{ trigger: TraceSpan; traces: TraceSpan[] }> {
  const tagged = [{ span: trigger, isTrigger: true }, ...others.map((span) => ({ span, isTrigger: false }))];
  return fc.shuffledSubarray(tagged, { minLength: tagged.length, maxLength: tagged.length }).map((order) => {
    const placed = order.map((entry, i) => ({ ...entry, span: { ...entry.span, spanId: `span-${i}` } }));
    return {
      trigger: placed.find((entry) => entry.isTrigger)!.span,
      traces: placed.map((entry) => entry.span),
    };
  });
}

/** Extra trigger spans related to the scenario's trigger, so a response unrelated to it is unrelated to them too. */
export function relatedTriggerArb(s: SequenceScenario, startArb: fc.Arbitrary<number>): fc.Arbitrary<TraceSpan> {
  return relatedArb(s, matchingSpanArb(s.check.triggerEvent, sequenceDurationArb), startArb);
}

/** shuffledWithIds for several triggers: returns every trigger as it appears in `traces`. */
export function shuffledTriggersWithIds(
  triggers: TraceSpan[],
  others: TraceSpan[],
): fc.Arbitrary<{ triggers: TraceSpan[]; traces: TraceSpan[] }> {
  const tagged = [
    ...triggers.map((span) => ({ span, isTrigger: true })),
    ...others.map((span) => ({ span, isTrigger: false })),
  ];
  return fc.shuffledSubarray(tagged, { minLength: tagged.length, maxLength: tagged.length }).map((order) => {
    const placed = order.map((entry, i) => ({ ...entry, span: { ...entry.span, spanId: `span-${i}` } }));
    return {
      triggers: placed.filter((entry) => entry.isTrigger).map((entry) => entry.span),
      traces: placed.map((entry) => entry.span),
    };
  });
}
