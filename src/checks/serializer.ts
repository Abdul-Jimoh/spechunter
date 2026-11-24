import type { TimeUnit, TimingConstraint } from '../ears/types.js';
import { parseErrorConditionRule } from './error-condition.js';
import type {
  AttributeFilter,
  CheckMetadata,
  CompiledCheck,
  ErrorConditionRule,
  ErrorRateCheck,
  LatencyCheck,
  SequenceCheck,
  SpanBinding,
} from './types.js';

export const SERIALIZED_CHECK_VERSION = '2.0';

export interface SerializedCheck {
  version: string;
  check: CompiledCheck;
}

const SUPPORTED_VERSIONS: readonly string[] = [SERIALIZED_CHECK_VERSION];
const TIME_UNITS: readonly TimeUnit[] = ['ms', 'milliseconds', 's', 'seconds', 'm', 'minutes'];

// Every object is rebuilt with a fixed key order so the output does not depend on
// how the caller constructed the check, and unknown fields are dropped.
export function serializeCheck(check: CompiledCheck): string {
  const envelope: SerializedCheck = { version: SERIALIZED_CHECK_VERSION, check: normalizeCheck(check) };
  return JSON.stringify(envelope);
}

export function deserializeCheck(json: string): CompiledCheck | Error {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    return new Error(`Invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (!isRecord(parsed)) return new Error('Serialized check must be a JSON object');

  if (typeof parsed.version !== 'string') return new Error('Missing or invalid version field');
  if (!SUPPORTED_VERSIONS.includes(parsed.version)) {
    return new Error(`Unsupported serialized check version "${parsed.version}"`);
  }

  try {
    return readCheck(parsed.check);
  } catch (error) {
    if (error instanceof ValidationError) return new Error(error.message);
    throw error;
  }
}

function normalizeCheck(check: CompiledCheck): CompiledCheck {
  switch (check.type) {
    case 'latency':
      return {
        type: 'latency',
        id: check.id,
        threshold: normalizeTiming(check.threshold),
        spanBinding: normalizeBinding(check.spanBinding),
        metadata: normalizeMetadata(check.metadata),
      };
    case 'error-rate':
      return {
        type: 'error-rate',
        id: check.id,
        thresholdPercentage: check.thresholdPercentage,
        timeWindow: normalizeTiming(check.timeWindow),
        minRequestCount: check.minRequestCount,
        spanBinding: normalizeBinding(check.spanBinding),
        ...(check.errorCondition !== undefined && { errorCondition: normalizeRule(check.errorCondition) }),
        metadata: normalizeMetadata(check.metadata),
      };
    case 'sequence':
      return {
        type: 'sequence',
        id: check.id,
        triggerEvent: normalizeBinding(check.triggerEvent),
        responseEvent: normalizeBinding(check.responseEvent),
        timeWindow: normalizeTiming(check.timeWindow),
        metadata: normalizeMetadata(check.metadata),
      };
  }
}

function normalizeTiming(timing: TimingConstraint): TimingConstraint {
  return { value: timing.value, unit: timing.unit, rawText: timing.rawText };
}

function normalizeBinding(binding: SpanBinding): SpanBinding {
  const out: SpanBinding = { spanName: binding.spanName };
  if (binding.attributes !== undefined) {
    out.attributes = binding.attributes.map((attr) => {
      const filter: AttributeFilter = { key: attr.key };
      if (attr.value !== undefined) filter.value = attr.value;
      return filter;
    });
  }
  if (binding.errorCondition !== undefined) out.errorCondition = normalizeRule(binding.errorCondition);
  if (binding.correlationAttribute !== undefined) out.correlationAttribute = binding.correlationAttribute;
  return out;
}

function normalizeRule(rule: ErrorConditionRule): ErrorConditionRule {
  if (rule.equals !== undefined) return { attribute: rule.attribute, equals: rule.equals };
  if (rule.notEquals !== undefined) return { attribute: rule.attribute, notEquals: rule.notEquals };
  if (rule.gte !== undefined) return { attribute: rule.attribute, gte: rule.gte };
  return { attribute: rule.attribute, lte: rule.lte };
}

function normalizeMetadata(metadata: CheckMetadata): CheckMetadata {
  const out: CheckMetadata = {
    requirementId: metadata.requirementId,
    requirementText: metadata.requirementText,
  };
  if (metadata.filePath !== undefined) out.filePath = metadata.filePath;
  if (metadata.lineNumber !== undefined) out.lineNumber = metadata.lineNumber;
  if (metadata.requirementNumber !== undefined) out.requirementNumber = metadata.requirementNumber;
  if (metadata.criterionNumber !== undefined) out.criterionNumber = metadata.criterionNumber;
  return out;
}

// Thrown only inside this module and converted to a returned Error at the boundary;
// it keeps the nested readers free of result-checking at every step.
class ValidationError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readRecord(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) throw new ValidationError(`Missing or invalid ${path}: expected an object`);
  return value;
}

function readString(obj: Record<string, unknown>, key: string, path: string): string {
  const value = obj[key];
  if (typeof value !== 'string') throw new ValidationError(`Missing or invalid ${path}.${key}: expected a string`);
  return value;
}

function readNonEmptyString(obj: Record<string, unknown>, key: string, path: string): string {
  const value = readString(obj, key, path);
  if (value.length === 0) throw new ValidationError(`Invalid ${path}.${key}: must not be empty`);
  return value;
}

function readOptionalString(obj: Record<string, unknown>, key: string, path: string): string | undefined {
  if (obj[key] === undefined) return undefined;
  return readString(obj, key, path);
}

function readFiniteNumber(obj: Record<string, unknown>, key: string, path: string): number {
  const value = obj[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ValidationError(`Missing or invalid ${path}.${key}: expected a finite number`);
  }
  return value;
}

function readTiming(value: unknown, path: string): TimingConstraint {
  const obj = readRecord(value, path);
  const amount = readFiniteNumber(obj, 'value', path);
  if (amount < 0) throw new ValidationError(`Invalid ${path}.value: must not be negative`);
  const unit = obj.unit;
  if (typeof unit !== 'string' || !isTimeUnit(unit)) {
    throw new ValidationError(`Missing or invalid ${path}.unit: expected one of ${TIME_UNITS.join(', ')}`);
  }
  return { value: amount, unit, rawText: readString(obj, 'rawText', path) };
}

function isTimeUnit(unit: string): unit is TimeUnit {
  return (TIME_UNITS as readonly string[]).includes(unit);
}

function readAttributes(value: unknown, path: string): AttributeFilter[] {
  if (!Array.isArray(value)) throw new ValidationError(`Invalid ${path}: expected an array`);
  return value.map((item: unknown, index) => {
    const itemPath = `${path}[${index}]`;
    const obj = readRecord(item, itemPath);
    const filter: AttributeFilter = { key: readNonEmptyString(obj, 'key', itemPath) };
    const attrValue = obj.value;
    if (attrValue !== undefined) {
      if (typeof attrValue === 'string' || (typeof attrValue === 'number' && Number.isFinite(attrValue))) {
        filter.value = attrValue;
      } else {
        throw new ValidationError(`Invalid ${itemPath}.value: expected a string or finite number`);
      }
    }
    return filter;
  });
}

function readBinding(value: unknown, path: string): SpanBinding {
  const obj = readRecord(value, path);
  const binding: SpanBinding = { spanName: readNonEmptyString(obj, 'spanName', path) };
  if (obj.attributes !== undefined) binding.attributes = readAttributes(obj.attributes, `${path}.attributes`);
  const errorCondition = readOptionalRule(obj, 'errorCondition', path);
  if (errorCondition !== undefined) binding.errorCondition = errorCondition;
  const correlationAttribute = readOptionalString(obj, 'correlationAttribute', path);
  if (correlationAttribute !== undefined) binding.correlationAttribute = correlationAttribute;
  return binding;
}

function readOptionalRule(
  obj: Record<string, unknown>,
  key: string,
  path: string,
): ErrorConditionRule | undefined {
  if (obj[key] === undefined) return undefined;
  const parsed = parseErrorConditionRule(obj[key]);
  if (!parsed.ok) throw new ValidationError(`Invalid ${path}.${key}: ${parsed.problem}`);
  return parsed.rule;
}

function readMetadata(value: unknown, path: string): CheckMetadata {
  const obj = readRecord(value, path);
  const metadata: CheckMetadata = {
    requirementId: readNonEmptyString(obj, 'requirementId', path),
    requirementText: readString(obj, 'requirementText', path),
  };
  const filePath = readOptionalString(obj, 'filePath', path);
  if (filePath !== undefined) metadata.filePath = filePath;
  if (obj.lineNumber !== undefined) {
    const lineNumber = readFiniteNumber(obj, 'lineNumber', path);
    if (!Number.isInteger(lineNumber) || lineNumber < 1) {
      throw new ValidationError(`Invalid ${path}.lineNumber: expected a positive integer`);
    }
    metadata.lineNumber = lineNumber;
  }
  const requirementNumber = readOptionalString(obj, 'requirementNumber', path);
  if (requirementNumber !== undefined) metadata.requirementNumber = requirementNumber;
  const criterionNumber = readOptionalString(obj, 'criterionNumber', path);
  if (criterionNumber !== undefined) metadata.criterionNumber = criterionNumber;
  return metadata;
}

function readCheck(value: unknown): CompiledCheck {
  const obj = readRecord(value, 'check');
  const type = obj.type;
  switch (type) {
    case 'latency':
      return readLatency(obj);
    case 'error-rate':
      return readErrorRate(obj);
    case 'sequence':
      return readSequence(obj);
    default:
      throw new ValidationError(
        typeof type === 'string' ? `Unknown check type "${type}"` : 'Missing or invalid check.type',
      );
  }
}

function readLatency(obj: Record<string, unknown>): LatencyCheck {
  return {
    type: 'latency',
    id: readNonEmptyString(obj, 'id', 'check'),
    threshold: readTiming(obj.threshold, 'check.threshold'),
    spanBinding: readBinding(obj.spanBinding, 'check.spanBinding'),
    metadata: readMetadata(obj.metadata, 'check.metadata'),
  };
}

function readErrorRate(obj: Record<string, unknown>): ErrorRateCheck {
  const thresholdPercentage = readFiniteNumber(obj, 'thresholdPercentage', 'check');
  if (thresholdPercentage < 0 || thresholdPercentage > 100) {
    throw new ValidationError('Invalid check.thresholdPercentage: must be between 0 and 100');
  }
  const minRequestCount = readFiniteNumber(obj, 'minRequestCount', 'check');
  if (!Number.isInteger(minRequestCount) || minRequestCount < 0) {
    throw new ValidationError('Invalid check.minRequestCount: expected a non-negative integer');
  }
  const check: ErrorRateCheck = {
    type: 'error-rate',
    id: readNonEmptyString(obj, 'id', 'check'),
    thresholdPercentage,
    timeWindow: readTiming(obj.timeWindow, 'check.timeWindow'),
    minRequestCount,
    spanBinding: readBinding(obj.spanBinding, 'check.spanBinding'),
    metadata: readMetadata(obj.metadata, 'check.metadata'),
  };
  const errorCondition = readOptionalRule(obj, 'errorCondition', 'check');
  if (errorCondition !== undefined) check.errorCondition = errorCondition;
  return check;
}

function readSequence(obj: Record<string, unknown>): SequenceCheck {
  return {
    type: 'sequence',
    id: readNonEmptyString(obj, 'id', 'check'),
    triggerEvent: readBinding(obj.triggerEvent, 'check.triggerEvent'),
    responseEvent: readBinding(obj.responseEvent, 'check.responseEvent'),
    timeWindow: readTiming(obj.timeWindow, 'check.timeWindow'),
    metadata: readMetadata(obj.metadata, 'check.metadata'),
  };
}
