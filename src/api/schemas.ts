import * as z from 'zod/v4';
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
} from './types.js';
import type { ErrorConditionRule } from '../checks/types.js';

// The client's trust boundary: every Hunt_API body is checked against these before use. Each schema's inferred
// type is pinned to its type in types.ts by test/api/schemas.test.ts. Unknown keys are stripped.

export const telemetryStringSchema = z.union([
  z.string(),
  z.object({ truncated: z.literal(true), value: z.string(), originalLength: z.number() }),
]) satisfies z.ZodType<TelemetryString>;

export const telemetryValueSchema = z.union([
  telemetryStringSchema,
  z.number(),
  z.boolean(),
]) satisfies z.ZodType<TelemetryValue>;

const checkShapeSchema = z.enum(['latency', 'error-rate', 'sequence']);

export const checkItemSchema = z.object({
  checkId: z.string(),
  shape: checkShapeSchema,
  specName: z.string().optional(),
  specPath: z.string().optional(),
  criterion: z.string().optional(),
  requirementText: z.string(),
  status: z.enum(['pass', 'violation', 'none']),
  evaluatedAt: z.number().optional(),
  openViolationId: z.number().optional(),
}) satisfies z.ZodType<CheckItem>;

export const violationItemSchema = z.object({
  violationId: z.number(),
  checkId: z.string(),
  specName: z.string().optional(),
  criterion: z.string().optional(),
  openedAt: z.number(),
  closedAt: z.number().optional(),
  reason: telemetryStringSchema,
  evidenceTraceCount: z.number(),
  evidenceSpanCount: z.number(),
}) satisfies z.ZodType<ViolationItem>;

const attributeValueSchema = z.union([z.string(), z.number(), z.boolean()]);
const noOperator = z.never().optional();

export const errorConditionRuleSchema = z.union([
  z.object({ attribute: z.string(), equals: attributeValueSchema, notEquals: noOperator, gte: noOperator, lte: noOperator }),
  z.object({ attribute: z.string(), notEquals: attributeValueSchema, equals: noOperator, gte: noOperator, lte: noOperator }),
  z.object({ attribute: z.string(), gte: z.number(), equals: noOperator, notEquals: noOperator, lte: noOperator }),
  z.object({ attribute: z.string(), lte: z.number(), equals: noOperator, notEquals: noOperator, gte: noOperator }),
]) satisfies z.ZodType<ErrorConditionRule>;

export const bindingViewSchema = z.object({
  role: z.enum(['span', 'trigger', 'response']),
  spanName: z.string(),
  attributes: z.array(z.object({ key: z.string(), value: z.union([z.string(), z.number()]).optional() })),
  errorCondition: errorConditionRuleSchema.optional(),
  correlationAttribute: z.string().optional(),
}) satisfies z.ZodType<BindingView>;

export const thresholdViewSchema = z.discriminatedUnion('shape', [
  z.object({ shape: z.literal('latency'), maxMs: z.number(), text: z.string() }),
  z.object({
    shape: z.literal('error-rate'),
    ceilingPercent: z.number(),
    windowMs: z.number(),
    minRequestCount: z.number(),
    text: z.string(),
  }),
  z.object({
    shape: z.literal('sequence'),
    windowMs: z.number(),
    correlationAttribute: z.string().optional(),
    text: z.string(),
  }),
]) satisfies z.ZodType<ThresholdView>;

export const checkDetailSchema = z.object({
  checkId: z.string(),
  shape: checkShapeSchema,
  specName: z.string().optional(),
  specPath: z.string().optional(),
  criterion: z.string().optional(),
  requirementText: z.string(),
  held: z.boolean(),
  threshold: thresholdViewSchema,
  bindings: z.array(bindingViewSchema),
  lineNumber: z.number().optional(),
}) satisfies z.ZodType<CheckDetail>;

export const unknownCheckDetailSchema = z.object({
  checkId: z.string(),
  held: z.literal(false),
}) satisfies z.ZodType<UnknownCheckDetail>;

export const spanViewSchema = z.object({
  traceId: telemetryStringSchema,
  spanId: telemetryStringSchema,
  parentSpanId: telemetryStringSchema.optional(),
  spanName: telemetryStringSchema,
  startTime: z.number(),
  endTime: z.number(),
  durationMs: z.number(),
  status: telemetryStringSchema,
  attributes: z.array(z.object({ key: telemetryStringSchema, value: telemetryValueSchema })),
}) satisfies z.ZodType<SpanView>;

export const violationDetailSchema = z.object({
  violation: violationItemSchema,
  // A full detail first: a held-false CheckDetail would also pass the unknown shape, stripped of its fields.
  check: z.union([checkDetailSchema, unknownCheckDetailSchema]),
  evidenceTraceIds: z.array(telemetryStringSchema),
  evidenceSpans: z.array(spanViewSchema),
  evidenceSpanTotal: z.number(),
  missingSpanKeys: z.array(z.object({ traceId: telemetryStringSchema, spanId: telemetryStringSchema })),
}) satisfies z.ZodType<ViolationDetail>;

export function pageSchema<T extends z.ZodType>(item: T) {
  return z.object({ items: z.array(item), nextCursor: z.string().optional() });
}

export const checksPageSchema = pageSchema(checkItemSchema) satisfies z.ZodType<Page<CheckItem>>;
export const violationsPageSchema = pageSchema(violationItemSchema) satisfies z.ZodType<Page<ViolationItem>>;
export const tracePageSchema = z.object({
  traceId: z.string(),
  items: z.array(spanViewSchema),
  nextCursor: z.string().optional(),
}) satisfies z.ZodType<TracePage>;

/** The error body every non-2xx Hunt_API answer carries. */
export const errorBodySchema = z.object({
  error: z.object({ message: z.string(), parameter: z.string().optional() }),
});
