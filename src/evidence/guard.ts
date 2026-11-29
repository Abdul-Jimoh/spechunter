import type { AttributeValue, CompiledCheck, SpanBinding } from '../checks/types.js';
import type { TraceSpan } from '../evaluator/types.js';
import type { SpanView, TelemetryString, TelemetryValue } from '../api/types.js';

/** The Value_Cap, in Unicode code points. */
export const VALUE_CAP = 256;

/** Attribute keys allowed for every check. */
export const ALWAYS_ALLOWED = ['http.route', 'http.response.status_code'] as const;

/**
 * A Telemetry_Value cut to the Value_Cap. Lengths count code points, so a cut never splits a
 * surrogate pair; a lone surrogate counts as one.
 */
export function capValue(value: string): TelemetryString {
  // Two UTF-16 units per code point at most, so a short string needs no counting.
  if (value.length <= VALUE_CAP) return value;
  const points = Array.from(value);
  if (points.length <= VALUE_CAP) return value;
  return { truncated: true, value: points.slice(0, VALUE_CAP).join(''), originalLength: points.length };
}

function bindingKeys(binding: SpanBinding, into: Set<string>): void {
  for (const filter of binding.attributes ?? []) into.add(filter.key);
  if (binding.errorCondition) into.add(binding.errorCondition.attribute);
  if (binding.correlationAttribute !== undefined) into.add(binding.correlationAttribute);
}

/** The Allowed_Attributes of one check. */
export function allowedAttributesOf(check: CompiledCheck): ReadonlySet<string> {
  const allowed = new Set<string>(ALWAYS_ALLOWED);
  if (check.type === 'sequence') {
    bindingKeys(check.triggerEvent, allowed);
    bindingKeys(check.responseEvent, allowed);
  } else {
    bindingKeys(check.spanBinding, allowed);
    if (check.type === 'error-rate' && check.errorCondition) allowed.add(check.errorCondition.attribute);
  }
  return allowed;
}

function capAttributeValue(value: AttributeValue): TelemetryValue {
  return typeof value === 'string' ? capValue(value) : value;
}

/**
 * The attributes whose keys are allowed, as a list sorted by key (code unit order), with keys and
 * string values capped. A list rather than an object, so a key such as `__proto__` stays an
 * ordinary entry.
 */
export function reduceAttributes(
  attrs: Readonly<Record<string, AttributeValue>>,
  allowed: ReadonlySet<string>,
): { key: TelemetryString; value: TelemetryValue }[] {
  const keys = Object.keys(attrs).filter((key) => allowed.has(key));
  keys.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return keys.map((key) => ({ key: capValue(key), value: capAttributeValue(attrs[key] as AttributeValue) }));
}

/** A stored span as served: Telemetry_Values capped, attributes reduced to `allowed`. */
export function guardSpan(span: TraceSpan, allowed: ReadonlySet<string>): SpanView {
  return {
    traceId: capValue(span.traceId),
    spanId: capValue(span.spanId),
    ...(span.parentSpanId !== undefined && { parentSpanId: capValue(span.parentSpanId) }),
    spanName: capValue(span.spanName),
    startTime: span.startTime,
    endTime: span.endTime,
    durationMs: span.endTime - span.startTime,
    status: capValue(span.status ?? 'UNSET'),
    attributes: reduceAttributes(span.attributes, allowed),
  };
}
