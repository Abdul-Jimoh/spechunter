import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { serializeCheck, deserializeCheck, SERIALIZED_CHECK_VERSION } from '../../src/checks/serializer.js';
import type { TimeUnit, TimingConstraint } from '../../src/ears/types.js';
import type {
  AttributeFilter,
  CheckMetadata,
  CompiledCheck,
  ErrorRateCheck,
  LatencyCheck,
  SequenceCheck,
  SpanBinding,
} from '../../src/checks/types.js';
import { errorConditionRuleArb } from '../evaluator/arbitraries.js';

// Feature: ears-compiler, Property 9: Check serialization round-trip
// **Validates: Requirements 6.7**

describe('Check Serializer Property Tests', () => {
  // JSON turns -0 into 0, and toEqual tells them apart; adding 0 normalises -0 to 0.
  const finiteDouble = (min: number, max: number) =>
    fc.double({ min, max, noNaN: true, noDefaultInfinity: true }).map((n) => n + 0);

  // fast-check 4 may build records with a null prototype; the deserializer returns plain
  // objects, so every record sets noNullPrototype to keep toStrictEqual meaningful.
  const nonEmptyString = fc.string({ minLength: 1 });

  const timeUnitArb = fc.constantFrom<TimeUnit>('ms', 'milliseconds', 's', 'seconds', 'm', 'minutes');

  const timingArb: fc.Arbitrary<TimingConstraint> = fc.record({
    value: fc.oneof(fc.integer({ min: 0, max: 100_000 }), finiteDouble(0, 1e6)),
    unit: timeUnitArb,
    rawText: fc.string(),
  }, { noNullPrototype: true });

  const attributeArb: fc.Arbitrary<AttributeFilter> = fc.record(
    {
      key: nonEmptyString,
      value: fc.oneof(fc.string(), fc.integer(), finiteDouble(-1e9, 1e9)),
    },
    { requiredKeys: ['key'], noNullPrototype: true },
  );

  const bindingArb: fc.Arbitrary<SpanBinding> = fc.record(
    {
      spanName: nonEmptyString,
      attributes: fc.array(attributeArb, { maxLength: 4 }),
      errorCondition: errorConditionRuleArb,
      correlationAttribute: fc.string(),
    },
    { requiredKeys: ['spanName'], noNullPrototype: true },
  );

  const metadataArb: fc.Arbitrary<CheckMetadata> = fc.record(
    {
      requirementId: nonEmptyString,
      requirementText: fc.string(),
      filePath: fc.string(),
      lineNumber: fc.integer({ min: 1, max: 1_000_000 }),
      requirementNumber: fc.string(),
      criterionNumber: fc.string(),
    },
    { requiredKeys: ['requirementId', 'requirementText'], noNullPrototype: true },
  );

  const latencyArb: fc.Arbitrary<LatencyCheck> = fc.record({
    type: fc.constant('latency' as const),
    id: nonEmptyString,
    threshold: timingArb,
    spanBinding: bindingArb,
    metadata: metadataArb,
  }, { noNullPrototype: true });

  const errorRateArb: fc.Arbitrary<ErrorRateCheck> = fc.record({
    type: fc.constant('error-rate' as const),
    id: nonEmptyString,
    thresholdPercentage: fc.oneof(fc.integer({ min: 0, max: 100 }), finiteDouble(0, 100)),
    timeWindow: timingArb,
    minRequestCount: fc.nat({ max: 1_000_000 }),
    spanBinding: bindingArb,
    errorCondition: errorConditionRuleArb,
    metadata: metadataArb,
  }, {
    requiredKeys: ['type', 'id', 'thresholdPercentage', 'timeWindow', 'minRequestCount', 'spanBinding', 'metadata'],
    noNullPrototype: true,
  });

  const sequenceArb: fc.Arbitrary<SequenceCheck> = fc.record({
    type: fc.constant('sequence' as const),
    id: nonEmptyString,
    triggerEvent: bindingArb,
    responseEvent: bindingArb,
    timeWindow: timingArb,
    metadata: metadataArb,
  }, { noNullPrototype: true });

  const checkArb: fc.Arbitrary<CompiledCheck> = fc.oneof(latencyArb, errorRateArb, sequenceArb);

  it('Property 9: deserialize(serialize(check)) is equivalent to check', () => {
    fc.assert(
      fc.property(checkArb, (check) => {
        const restored = deserializeCheck(serializeCheck(check));
        expect(restored).not.toBeInstanceOf(Error);
        expect(restored).toStrictEqual(check);
      }),
      { numRuns: 200 },
    );
  });

  it('Property 9: serialization is deterministic and tagged with version 2.0', () => {
    fc.assert(
      fc.property(checkArb, (check) => {
        const first = serializeCheck(check);
        expect(serializeCheck(check)).toBe(first);
        const envelope = JSON.parse(first) as { version: unknown };
        expect(envelope.version).toBe(SERIALIZED_CHECK_VERSION);
        expect(SERIALIZED_CHECK_VERSION).toBe('2.0');
      }),
      { numRuns: 200 },
    );
  });

  it('Property 9: re-serializing a deserialized check gives the same JSON', () => {
    fc.assert(
      fc.property(checkArb, (check) => {
        const json = serializeCheck(check);
        const restored = deserializeCheck(json);
        if (restored instanceof Error) throw restored;
        expect(serializeCheck(restored)).toBe(json);
      }),
      { numRuns: 200 },
    );
  });
});
