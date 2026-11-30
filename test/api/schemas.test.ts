import { describe, expect, expectTypeOf, it } from 'vitest';
import type * as z from 'zod/v4';
import type { ErrorConditionRule } from '../../src/checks/types.js';
import {
  bindingViewSchema,
  checkDetailSchema,
  checkItemSchema,
  checksPageSchema,
  errorConditionRuleSchema,
  spanViewSchema,
  telemetryStringSchema,
  telemetryValueSchema,
  thresholdViewSchema,
  tracePageSchema,
  unknownCheckDetailSchema,
  violationDetailSchema,
  violationItemSchema,
  violationsPageSchema,
} from '../../src/api/schemas.js';
import type {
  BindingView,
  CheckDetail,
  CheckItem,
  Page,
  SpanView,
  TelemetryString,
  TelemetryValue,
  ThresholdView,
  TracePage,
  UnknownCheckDetail,
  ViolationDetail,
  ViolationItem,
} from '../../src/api/types.js';

// The types use intersections (`Omit<...> & {...}`) where zod infers one flat object; the strict comparison
// treats those as different, so both sides are flattened, keeping every key, optional modifier and union.
type Flat<T> = T extends object ? { [K in keyof T]: Flat<T[K]> } : T;
type Same<S extends z.ZodType> = Flat<z.infer<S>>;

describe('API response schemas', () => {
  it('infer exactly the types in src/api/types.ts (checked by tsc in npm test)', () => {
    expectTypeOf<Same<typeof telemetryStringSchema>>().toEqualTypeOf<Flat<TelemetryString>>();
    expectTypeOf<Same<typeof telemetryValueSchema>>().toEqualTypeOf<Flat<TelemetryValue>>();
    expectTypeOf<Same<typeof checkItemSchema>>().toEqualTypeOf<Flat<CheckItem>>();
    expectTypeOf<Same<typeof violationItemSchema>>().toEqualTypeOf<Flat<ViolationItem>>();
    expectTypeOf<Same<typeof errorConditionRuleSchema>>().toEqualTypeOf<Flat<ErrorConditionRule>>();
    expectTypeOf<Same<typeof bindingViewSchema>>().toEqualTypeOf<Flat<BindingView>>();
    expectTypeOf<Same<typeof thresholdViewSchema>>().toEqualTypeOf<Flat<ThresholdView>>();
    expectTypeOf<Same<typeof checkDetailSchema>>().toEqualTypeOf<Flat<CheckDetail>>();
    expectTypeOf<Same<typeof unknownCheckDetailSchema>>().toEqualTypeOf<Flat<UnknownCheckDetail>>();
    expectTypeOf<Same<typeof spanViewSchema>>().toEqualTypeOf<Flat<SpanView>>();
    expectTypeOf<Same<typeof violationDetailSchema>>().toEqualTypeOf<Flat<ViolationDetail>>();
    expectTypeOf<Same<typeof checksPageSchema>>().toEqualTypeOf<Flat<Page<CheckItem>>>();
    expectTypeOf<Same<typeof violationsPageSchema>>().toEqualTypeOf<Flat<Page<ViolationItem>>>();
    expectTypeOf<Same<typeof tracePageSchema>>().toEqualTypeOf<Flat<TracePage>>();
  });

  it('keeps a held-false check detail whole rather than reading it as an unknown check', () => {
    const check: CheckDetail = {
      checkId: 'req-1',
      shape: 'latency',
      requirementText: 'THE shop SHALL respond within 2 seconds',
      held: false,
      threshold: { shape: 'latency', maxMs: 2000, text: '2 seconds' },
      bindings: [{ role: 'span', spanName: 'GET /', attributes: [], errorCondition: { attribute: 'http.status', gte: 500 } }],
    };
    expect(checkDetailSchema.or(unknownCheckDetailSchema).parse(check)).toEqual(check);
  });

  it('rejects an error condition with two operators', () => {
    expect(errorConditionRuleSchema.safeParse({ attribute: 'a', equals: 1, gte: 2 }).success).toBe(false);
  });
});
