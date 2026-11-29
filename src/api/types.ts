import type { ErrorConditionRule } from '../checks/types.js';

// Type aliases rather than interfaces: only aliases get an implicit index signature, which lets
// these shapes pass straight to evidenceJson.

/** A Telemetry_Value string after the Value_Cap: as is, or cut with a record of the cut. */
export type TelemetryString = string | { truncated: true; value: string; originalLength: number };
export type TelemetryValue = TelemetryString | number | boolean;

export type CheckShape = 'latency' | 'error-rate' | 'sequence';
export type CheckStatus = 'pass' | 'violation' | 'none';

export type CheckItem = {
  checkId: string;
  shape: CheckShape;
  specName?: string;
  specPath?: string;
  criterion?: string;
  requirementText: string;
  status: CheckStatus;
  /** Latest Evaluation_Time. */
  evaluatedAt?: number;
  openViolationId?: number;
};

export type ViolationItem = {
  violationId: number;
  checkId: string;
  specName?: string;
  criterion?: string;
  openedAt: number;
  closedAt?: number;
  reason: TelemetryString;
  evidenceTraceCount: number;
  evidenceSpanCount: number;
};

export type BindingView = {
  role: 'span' | 'trigger' | 'response';
  spanName: string;
  attributes: { key: string; value?: string | number }[];
  errorCondition?: ErrorConditionRule;
  correlationAttribute?: string;
};

export type ThresholdView =
  | { shape: 'latency'; maxMs: number; text: string }
  | { shape: 'error-rate'; ceilingPercent: number; windowMs: number; minRequestCount: number; text: string }
  | { shape: 'sequence'; windowMs: number; correlationAttribute?: string; text: string };

export type CheckDetail = Omit<CheckItem, 'status' | 'evaluatedAt' | 'openViolationId'> & {
  /** False when the check is described from the `checks` table rather than a Held_Check. */
  held: boolean;
  threshold: ThresholdView;
  bindings: BindingView[];
  lineNumber?: number;
};

export type SpanView = {
  traceId: TelemetryString;
  spanId: TelemetryString;
  parentSpanId?: TelemetryString;
  spanName: TelemetryString;
  startTime: number;
  endTime: number;
  durationMs: number;
  /** `UNSET` when the stored span has no status. */
  status: TelemetryString;
  /** A list rather than an object, so a key such as `__proto__` stays an ordinary entry. Sorted by key. */
  attributes: { key: TelemetryString; value: TelemetryValue }[];
};

/** A check that is neither held nor readable from the `checks` table: only its id is known. */
export type UnknownCheckDetail = {
  checkId: string;
  held: false;
};

export type ViolationDetail = {
  violation: ViolationItem;
  check: CheckDetail | UnknownCheckDetail;
  evidenceTraceIds: TelemetryString[];
  /** The first 100 by endTime, traceId, spanId. */
  evidenceSpans: SpanView[];
  evidenceSpanTotal: number;
  /** Evidence Span_Keys with no stored span, sorted by traceId then spanId. */
  missingSpanKeys: { traceId: TelemetryString; spanId: TelemetryString }[];
};

export type Page<T> = {
  items: T[];
  nextCursor?: string;
};

export type TracePage = Page<SpanView> & {
  traceId: string;
};
