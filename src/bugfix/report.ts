import type {
  BindingView,
  CheckDetail,
  CheckItem,
  SpanView,
  TelemetryString,
  TelemetryValue,
  ViolationDetail,
  ViolationItem,
} from '../api/types.js';
import { compareChecks } from '../api/views.js';
import { ALWAYS_ALLOWED, capValue } from '../evidence/guard.js';

export interface AreaFile {
  path: string;
  matches: { line: number; term: string }[];
}

export type AreaResult =
  | { kind: 'no-repo-dir'; terms: string[] }
  | { kind: 'searched'; terms: string[]; files: AreaFile[]; stoppedAtLimit: boolean };

export interface OtherCheck {
  criterion?: string;
  checkId: string;
  requirementText: string;
}

/** Everything the Bugfix_Writer renders for one Violation, already allow-listed and capped. */
export interface ViolationReport {
  violation: ViolationItem;
  check: CheckDetail;
  /** As served, re-guarded, in API order. */
  evidenceSpans: SpanView[];
  evidenceSpanTotal: number;
  evidenceTraceIds: TelemetryString[];
  missingSpanKeys: { traceId: TelemetryString; spanId: TelemetryString }[];
  /** The other checks of the same Spec_Name, by Criterion_Number. */
  otherChecks: OtherCheck[];
  area: AreaResult;
}

/** Thrown when the violation detail names a check with no definition, so there is no requirement to write. */
export class UnknownCheckError extends Error {
  constructor(readonly checkId: string) {
    super(`check ${checkId} has no stored definition`);
    this.name = 'UnknownCheckError';
  }
}

/** The Allowed_Attributes of a check, from its binding views. */
export function allowedAttributesOfBindings(bindings: readonly BindingView[]): ReadonlySet<string> {
  const allowed = new Set<string>(ALWAYS_ALLOWED);
  for (const binding of bindings) {
    for (const filter of binding.attributes) allowed.add(filter.key);
    if (binding.errorCondition) allowed.add(binding.errorCondition.attribute);
    if (binding.correlationAttribute !== undefined) allowed.add(binding.correlationAttribute);
  }
  return allowed;
}

// The input may come from a remote API, so a value already marked truncated is cut again.
function recap(value: TelemetryString): TelemetryString {
  if (typeof value === 'string') return capValue(value);
  const cut = capValue(value.value);
  return { truncated: true, value: typeof cut === 'string' ? cut : cut.value, originalLength: value.originalLength };
}

function recapValue(value: TelemetryValue): TelemetryValue {
  return typeof value === 'string' || typeof value === 'object' ? recap(value) : value;
}

// A served key is the capped form of the real key, so it is compared with the capped allowed keys.
function sameTelemetryString(a: TelemetryString, b: TelemetryString): boolean {
  if (typeof a === 'string' || typeof b === 'string') return a === b;
  return a.value === b.value && a.originalLength === b.originalLength;
}

function guardSpanView(span: SpanView, allowed: readonly TelemetryString[]): SpanView {
  return {
    traceId: recap(span.traceId),
    spanId: recap(span.spanId),
    ...(span.parentSpanId !== undefined && { parentSpanId: recap(span.parentSpanId) }),
    spanName: recap(span.spanName),
    startTime: span.startTime,
    endTime: span.endTime,
    durationMs: span.durationMs,
    status: recap(span.status),
    attributes: span.attributes
      .filter((attr) => allowed.some((key) => sameTelemetryString(recap(attr.key), key)))
      .map((attr) => ({ key: recap(attr.key), value: recapValue(attr.value) })),
  };
}

export function buildViolationReport(
  detail: ViolationDetail,
  specChecks: readonly CheckItem[],
  area: AreaResult,
): ViolationReport {
  if (!('bindings' in detail.check)) throw new UnknownCheckError(detail.check.checkId);
  const check = detail.check;
  const allowed = [...allowedAttributesOfBindings(check.bindings)].map(capValue);
  const otherChecks = specChecks
    .filter((item) => item.checkId !== check.checkId)
    .sort(compareChecks)
    .map((item) => ({
      ...(item.criterion !== undefined && { criterion: item.criterion }),
      checkId: item.checkId,
      requirementText: item.requirementText,
    }));
  return {
    violation: { ...detail.violation, reason: recap(detail.violation.reason) },
    check,
    evidenceSpans: detail.evidenceSpans.map((span) => guardSpanView(span, allowed)),
    evidenceSpanTotal: detail.evidenceSpanTotal,
    evidenceTraceIds: detail.evidenceTraceIds.map(recap),
    missingSpanKeys: detail.missingSpanKeys.map((key) => ({ traceId: recap(key.traceId), spanId: recap(key.spanId) })),
    otherChecks,
    area,
  };
}
