import type { SpanKey } from '../store/store.js';
import type { EvaluationResult } from './types.js';

export type ViolationAction =
  | { kind: 'none' }
  | { kind: 'open'; reason: string; traceIds: string[]; spanKeys: SpanKey[] }
  /** `reason` is this evaluation's, the Violation's latest window; the opening reason is kept as it was. */
  | { kind: 'extend'; violationId: number; reason: string; traceIds: string[]; spanKeys: SpanKey[] }
  | { kind: 'close'; violationId: number };

export interface OpenViolationView {
  evidenceTraceIds: ReadonlySet<string>;
  // Each entry is "traceId/spanId".
  evidenceSpanKeys: ReadonlySet<string>;
}

// Code-unit order, so the result does not depend on the host locale.
function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function spanKeyString(key: SpanKey): string {
  return `${key.traceId}/${key.spanId}`;
}

export function evidenceOf(result: EvaluationResult): { traceIds: string[]; spanKeys: SpanKey[] } {
  const spans = result.evidence?.violatingSpans ?? [];
  const traceIds = new Set<string>();
  const spanKeys = new Map<string, SpanKey>();
  for (const span of spans) {
    traceIds.add(span.traceId);
    const key = { traceId: span.traceId, spanId: span.spanId };
    spanKeys.set(spanKeyString(key), key);
  }
  return {
    traceIds: [...traceIds].sort(compareStrings),
    spanKeys: [...spanKeys.values()].sort(
      (a, b) => compareStrings(a.traceId, b.traceId) || compareStrings(a.spanId, b.spanId),
    ),
  };
}

export function nextViolationAction(
  open: (OpenViolationView & { id: number }) | undefined,
  result: EvaluationResult,
): ViolationAction {
  if (result.status === 'pass') {
    return open === undefined ? { kind: 'none' } : { kind: 'close', violationId: open.id };
  }
  const { traceIds, spanKeys } = evidenceOf(result);
  const reason = result.evidence?.reason ?? 'violation';
  if (open === undefined) {
    return { kind: 'open', reason, traceIds, spanKeys };
  }
  return {
    kind: 'extend',
    violationId: open.id,
    reason,
    traceIds: traceIds.filter((id) => !open.evidenceTraceIds.has(id)),
    spanKeys: spanKeys.filter((key) => !open.evidenceSpanKeys.has(spanKeyString(key))),
  };
}
