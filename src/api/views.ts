import type { CompiledCheck, SpanBinding } from '../checks/types.js';
import type { TraceSpan } from '../evaluator/types.js';
import { toMilliseconds } from '../evaluator/reference.js';
import { ALWAYS_ALLOWED, allowedAttributesOf, capValue, guardSpan } from '../evidence/guard.js';
import { displaySpecPath, specNameOf } from '../spec-name.js';
import type { HuntReader, ViolationRow } from '../store/reader.js';
import type {
  BindingView,
  CheckDetail,
  CheckItem,
  SpanView,
  ThresholdView,
  UnknownCheckDetail,
  ViolationDetail,
  ViolationItem,
} from './types.js';

/** Evidence_Spans per violation detail (8.3). */
export const EVIDENCE_SPAN_LIMIT = 100;

/** What every view needs: the store, the Held_Checks by id, and the directory Spec_Paths are shown against. */
export interface ViewContext {
  reader: HuntReader;
  held: ReadonlyMap<string, CompiledCheck>;
  cwd: string;
}

export function heldIndex(checks: readonly CompiledCheck[]): ReadonlyMap<string, CompiledCheck> {
  return new Map(checks.map((check) => [check.id, check]));
}

/** The Allowed_Attributes of a trace: the union over every Held_Check. */
export function traceAllowedAttributes(checks: readonly CompiledCheck[]): ReadonlySet<string> {
  const allowed = new Set<string>();
  for (const check of checks) for (const key of allowedAttributesOf(check)) allowed.add(key);
  return allowed;
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function absentLast<T>(a: T | undefined, b: T | undefined, compare: (a: T, b: T) => number): number {
  if (a === undefined) return b === undefined ? 0 : 1;
  if (b === undefined) return -1;
  return compare(a, b);
}

/** Criterion_Numbers compared number by number, so `6.10` follows `6.9`; a shorter prefix comes first. */
export function compareCriterionNumbers(a: string, b: string): number {
  const pa = a.split('.');
  const pb = b.split('.');
  for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
    const na = Number(pa[i]);
    const nb = Number(pb[i]);
    if (na !== nb) return na < nb ? -1 : 1;
  }
  if (pa.length !== pb.length) return pa.length - pb.length;
  // Equal numbers written differently, such as `06.1` and `6.1`, still need a fixed order.
  return compareCodeUnits(a, b);
}

export interface CheckOrderKey {
  specName?: string;
  criterion?: string;
  checkId: string;
}

/** The order of checks (6.4): Spec_Name, then Criterion_Number by number, then Check_Id; absent values last. */
export function compareChecks(a: CheckOrderKey, b: CheckOrderKey): number {
  return (
    absentLast(a.specName, b.specName, compareCodeUnits) ||
    absentLast(a.criterion, b.criterion, compareCriterionNumbers) ||
    compareCodeUnits(a.checkId, b.checkId)
  );
}

// Spec_Name, Spec_Path and criterion come from the spec files, never from telemetry.
function describedFields(check: CompiledCheck, cwd: string): Omit<CheckItem, 'status' | 'evaluatedAt' | 'openViolationId'> {
  const { filePath, criterionNumber, requirementText } = check.metadata;
  const specName = filePath === undefined ? undefined : specNameOf(filePath);
  return {
    checkId: check.id,
    shape: check.type,
    ...(specName !== undefined && { specName }),
    ...(filePath !== undefined && { specPath: displaySpecPath(filePath, cwd) }),
    ...(criterionNumber !== undefined && { criterion: criterionNumber }),
    requirementText,
  };
}

export function checkOrderKey(check: CompiledCheck): CheckOrderKey {
  const { filePath, criterionNumber } = check.metadata;
  const specName = filePath === undefined ? undefined : specNameOf(filePath);
  return {
    checkId: check.id,
    ...(specName !== undefined && { specName }),
    ...(criterionNumber !== undefined && { criterion: criterionNumber }),
  };
}

/** One item of `GET /api/v1/checks` (6.1). */
export function checkItem(check: CompiledCheck, reader: HuntReader, cwd: string): CheckItem {
  const latest = reader.latestResult(check.id);
  const openViolationId = reader.openViolationId(check.id);
  return {
    ...describedFields(check, cwd),
    status: latest?.status ?? 'none',
    ...(latest !== undefined && { evaluatedAt: latest.evaluationTime }),
    ...(openViolationId !== undefined && { openViolationId }),
  };
}

export function thresholdView(check: CompiledCheck): ThresholdView {
  switch (check.type) {
    case 'latency':
      return { shape: 'latency', maxMs: toMilliseconds(check.threshold), text: check.threshold.rawText };
    case 'error-rate':
      return {
        shape: 'error-rate',
        ceilingPercent: check.thresholdPercentage,
        windowMs: toMilliseconds(check.timeWindow),
        minRequestCount: check.minRequestCount,
        // The window's rawText keeps its own "over" or "per".
        text: `below ${check.thresholdPercentage}% ${check.timeWindow.rawText}`,
      };
    case 'sequence': {
      const correlationAttribute =
        check.triggerEvent.correlationAttribute ?? check.responseEvent.correlationAttribute;
      return {
        shape: 'sequence',
        windowMs: toMilliseconds(check.timeWindow),
        ...(correlationAttribute !== undefined && { correlationAttribute }),
        text: check.timeWindow.rawText,
      };
    }
  }
}

function bindingView(role: BindingView['role'], binding: SpanBinding, errorCondition = binding.errorCondition): BindingView {
  return {
    role,
    spanName: binding.spanName,
    attributes: (binding.attributes ?? []).map((f) => ({ key: f.key, ...(f.value !== undefined && { value: f.value }) })),
    ...(errorCondition !== undefined && { errorCondition }),
    ...(binding.correlationAttribute !== undefined && { correlationAttribute: binding.correlationAttribute }),
  };
}

function bindingViews(check: CompiledCheck): BindingView[] {
  switch (check.type) {
    case 'latency':
      return [bindingView('span', check.spanBinding)];
    case 'error-rate':
      // The check's own rule is the one the evaluator applies; it carries it into the allow-list too.
      return [bindingView('span', check.spanBinding, check.errorCondition ?? check.spanBinding.errorCondition)];
    case 'sequence':
      return [bindingView('trigger', check.triggerEvent), bindingView('response', check.responseEvent)];
  }
}

/** The check description of a violation detail; `held` is false when it came from the `checks` table (7.8). */
export function checkDetail(check: CompiledCheck, held: boolean, cwd: string): CheckDetail {
  const { lineNumber } = check.metadata;
  return {
    ...describedFields(check, cwd),
    held,
    threshold: thresholdView(check),
    bindings: bindingViews(check),
    ...(lineNumber !== undefined && { lineNumber }),
  };
}

/** The Held_Check with this id, else the stored definition (7.8), else undefined. */
export function describeCheck(checkId: string, ctx: ViewContext): { check: CompiledCheck; held: boolean } | undefined {
  const held = ctx.held.get(checkId);
  if (held !== undefined) return { check: held, held: true };
  const stored = ctx.reader.storedCheck(checkId);
  return stored === undefined ? undefined : { check: stored, held: false };
}

/**
 * One item of `GET /api/v1/violations` (7.1). `closedAt` is the current value; which page a
 * Violation lands on is decided by the reader's snapshot, not by this field.
 */
export function violationItem(row: ViolationRow, ctx: ViewContext, described = describeCheck(row.checkId, ctx)): ViolationItem {
  const key = described === undefined ? undefined : checkOrderKey(described.check);
  return {
    violationId: row.id,
    checkId: row.checkId,
    ...(key?.specName !== undefined && { specName: key.specName }),
    ...(key?.criterion !== undefined && { criterion: key.criterion }),
    openedAt: row.openedAt,
    ...(row.closedAt !== undefined && { closedAt: row.closedAt }),
    // The evaluator builds the reason from span names, so it is treated as a Telemetry_Value.
    reason: capValue(row.reason),
    evidenceTraceCount: row.traceCount,
    evidenceSpanCount: row.spanCount,
  };
}

/** A stored span as served, with attributes reduced to `allowed` and Telemetry_Values capped (8.2). */
export function spanView(span: TraceSpan, allowed: ReadonlySet<string>): SpanView {
  return guardSpan(span, allowed);
}

/** `GET /api/v1/violations/{id}` (8.1, 8.3, 8.6). */
export function violationDetail(row: ViolationRow, ctx: ViewContext): ViolationDetail {
  const described = describeCheck(row.checkId, ctx);
  const check: CheckDetail | UnknownCheckDetail =
    described === undefined
      ? { checkId: row.checkId, held: false }
      : checkDetail(described.check, described.held, ctx.cwd);
  // Without a check definition no attribute is known to be safe beyond the fixed two.
  const allowed: ReadonlySet<string> =
    described === undefined ? new Set(ALWAYS_ALLOWED) : allowedAttributesOf(described.check);
  const evidence = ctx.reader.evidenceSpans(row.id, EVIDENCE_SPAN_LIMIT);
  return {
    violation: violationItem(row, ctx, described),
    check,
    evidenceTraceIds: ctx.reader.evidenceTraceIds(row.id).map(capValue),
    evidenceSpans: evidence.spans.slice(0, EVIDENCE_SPAN_LIMIT).map((span) => spanView(span, allowed)),
    evidenceSpanTotal: evidence.total,
    missingSpanKeys: evidence.missing
      .slice(0, EVIDENCE_SPAN_LIMIT)
      .map((key) => ({ traceId: capValue(key.traceId), spanId: capValue(key.spanId) })),
  };
}
