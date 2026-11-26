import type {
  DecodeError,
  DecodedAnyValue,
  DecodedExport,
  DecodedKeyValue,
  DecodedResourceSpans,
  DecodedScopeSpans,
  DecodedSpan,
} from './decoded.js';

type JsonObject = { [key: string]: unknown };

class JsonDecodeFailure extends Error {}

const STATUS_CODE_NAMES: Record<string, number> = {
  STATUS_CODE_UNSET: 0,
  STATUS_CODE_OK: 1,
  STATUS_CODE_ERROR: 2,
};

const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;
const UINT64_MAX = 2n ** 64n - 1n;
const INT32_MIN = -(2 ** 31);
const INT32_MAX = 2 ** 31 - 1;

const ANY_VALUE_FIELDS = [
  'stringValue',
  'boolValue',
  'intValue',
  'doubleValue',
  'bytesValue',
  'arrayValue',
  'kvlistValue',
] as const;

export function decodeJsonExport(text: string): DecodedExport | DecodeError {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return { type: 'decode', message: `invalid JSON: ${(err as Error).message}` };
  }
  try {
    return decodeExport(parsed);
  } catch (err) {
    if (err instanceof JsonDecodeFailure) return { type: 'decode', message: err.message };
    throw err;
  }
}

function fail(path: string, problem: string): never {
  throw new JsonDecodeFailure(path === '' ? problem : `${path}: ${problem}`);
}

function join(path: string, field: string): string {
  return path === '' ? field : `${path}.${field}`;
}

function asObject(value: unknown, path: string): JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(path, 'expected object');
  return value as JsonObject;
}

// proto3 JSON treats null as the field's default, so absent and null are read the same way.
function field(obj: JsonObject, name: string): unknown {
  return Object.hasOwn(obj, name) ? obj[name] : undefined;
}

function list<T>(obj: JsonObject, name: string, path: string, item: (value: unknown, path: string) => T): T[] {
  const value = field(obj, name);
  const fieldPath = join(path, name);
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail(fieldPath, 'expected array');
  return value.map((entry, i) => item(entry, `${fieldPath}[${i}]`));
}

function optionalObject(obj: JsonObject, name: string, path: string): JsonObject | undefined {
  const value = field(obj, name);
  if (value === undefined || value === null) return undefined;
  return asObject(value, join(path, name));
}

function stringField(obj: JsonObject, name: string, path: string): string {
  const value = field(obj, name);
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') fail(join(path, name), 'expected string');
  return value;
}

function decodeExport(value: unknown): DecodedExport {
  const obj = asObject(value, '');
  return { resourceSpans: list(obj, 'resourceSpans', '', decodeResourceSpans) };
}

function decodeResourceSpans(value: unknown, path: string): DecodedResourceSpans {
  const obj = asObject(value, path);
  const resource = optionalObject(obj, 'resource', path);
  return {
    resourceAttributes:
      resource === undefined ? [] : list(resource, 'attributes', join(path, 'resource'), decodeKeyValue),
    scopeSpans: list(obj, 'scopeSpans', path, decodeScopeSpans),
  };
}

function decodeScopeSpans(value: unknown, path: string): DecodedScopeSpans {
  const obj = asObject(value, path);
  return { spans: list(obj, 'spans', path, decodeSpan) };
}

function decodeSpan(value: unknown, path: string): DecodedSpan {
  const obj = asObject(value, path);
  const span: DecodedSpan = {
    traceId: hexField(obj, 'traceId', path),
    spanId: hexField(obj, 'spanId', path),
    parentSpanId: hexField(obj, 'parentSpanId', path),
    name: stringField(obj, 'name', path),
    startTimeUnixNano: integerField(obj, 'startTimeUnixNano', path, 0n, UINT64_MAX),
    endTimeUnixNano: integerField(obj, 'endTimeUnixNano', path, 0n, UINT64_MAX),
    attributes: list(obj, 'attributes', path, decodeKeyValue),
  };
  // A present status message carries a code even when it is the default 0, as on the protobuf wire.
  const status = optionalObject(obj, 'status', path);
  if (status !== undefined) span.statusCode = decodeStatusCode(field(status, 'code'), join(join(path, 'status'), 'code'));
  return span;
}

function decodeStatusCode(value: unknown, path: string): number {
  if (value === undefined || value === null) return 0;
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < INT32_MIN || value > INT32_MAX) fail(path, 'expected 32-bit integer');
    return value;
  }
  if (typeof value === 'string') {
    if (!Object.hasOwn(STATUS_CODE_NAMES, value)) fail(path, `unknown status code ${JSON.stringify(value)}`);
    return STATUS_CODE_NAMES[value] as number;
  }
  return fail(path, 'expected integer or status code name');
}

function hexField(obj: JsonObject, name: string, path: string): Uint8Array {
  const hex = stringField(obj, name, path);
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) fail(join(path, name), 'expected even-length hex string');
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function integerField(obj: JsonObject, name: string, path: string, min: bigint, max: bigint): bigint {
  return decodeInteger(field(obj, name), join(path, name), min, max);
}

// JSON integers above 2^53 have already lost precision in JSON.parse; exporters send strings to avoid that.
function decodeInteger(value: unknown, path: string, min: bigint, max: bigint): bigint {
  let result: bigint;
  if (value === undefined || value === null) return 0n;
  if (typeof value === 'string') {
    if (!/^-?\d+$/.test(value)) fail(path, 'expected decimal integer string');
    result = BigInt(value);
  } else if (typeof value === 'number') {
    if (!Number.isInteger(value)) fail(path, 'expected integer');
    result = BigInt(value);
  } else {
    return fail(path, 'expected integer or decimal string');
  }
  if (result < min || result > max) fail(path, 'integer out of range');
  return result;
}

function decodeKeyValue(value: unknown, path: string): DecodedKeyValue {
  const obj = asObject(value, path);
  const anyValue = field(obj, 'value');
  return {
    key: stringField(obj, 'key', path),
    value: anyValue === undefined || anyValue === null ? { kind: 'empty' } : decodeAnyValue(anyValue, join(path, 'value')),
  };
}

function decodeAnyValue(value: unknown, path: string): DecodedAnyValue {
  const obj = asObject(value, path);
  const present = ANY_VALUE_FIELDS.filter((name) => field(obj, name) !== undefined && field(obj, name) !== null);
  if (present.length > 1) fail(path, `expected at most one value field, got ${present.join(', ')}`);
  const name = present[0];
  if (name === undefined) return { kind: 'empty' };
  const raw = field(obj, name);
  const fieldPath = join(path, name);
  switch (name) {
    case 'stringValue':
      if (typeof raw !== 'string') fail(fieldPath, 'expected string');
      return { kind: 'string', value: raw };
    case 'boolValue':
      if (typeof raw !== 'boolean') fail(fieldPath, 'expected boolean');
      return { kind: 'bool', value: raw };
    case 'intValue':
      return { kind: 'int', value: decodeInteger(raw, fieldPath, INT64_MIN, INT64_MAX) };
    case 'doubleValue':
      return { kind: 'double', value: decodeDouble(raw, fieldPath) };
    case 'bytesValue':
      return { kind: 'bytes', value: decodeBase64(raw, fieldPath) };
    case 'arrayValue':
      return { kind: 'array', values: list(asObject(raw, fieldPath), 'values', fieldPath, decodeAnyValue) };
    case 'kvlistValue':
      return { kind: 'kvlist', values: list(asObject(raw, fieldPath), 'values', fieldPath, decodeKeyValue) };
  }
}

// proto3 JSON also allows a double as a numeric string; the encoder relies on that to keep -0.
function decodeDouble(value: unknown, path: string): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    if (value === 'NaN') return Number.NaN;
    if (value === 'Infinity') return Number.POSITIVE_INFINITY;
    if (value === '-Infinity') return Number.NEGATIVE_INFINITY;
    if (/^-?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(value)) return Number(value);
  }
  return fail(path, 'expected number or "NaN", "Infinity", "-Infinity"');
}

function decodeBase64(value: unknown, path: string): Uint8Array {
  if (typeof value !== 'string') fail(path, 'expected base64 string');
  // proto3 JSON accepts standard and URL-safe alphabets, padded or not.
  const unpadded = value.replace(/={1,2}$/, '');
  if (!/^[A-Za-z0-9+/_-]*$/.test(unpadded) || unpadded.length % 4 === 1) fail(path, 'expected base64 string');
  return new Uint8Array(Buffer.from(unpadded, 'base64'));
}

export function encodeJsonExport(req: DecodedExport): string {
  return JSON.stringify({
    resourceSpans: req.resourceSpans.map((resourceSpans) => ({
      resource: { attributes: resourceSpans.resourceAttributes.map(encodeKeyValue) },
      scopeSpans: resourceSpans.scopeSpans.map((scopeSpans) => ({ spans: scopeSpans.spans.map(encodeSpan) })),
    })),
  });
}

function encodeSpan(span: DecodedSpan): JsonObject {
  const encoded: JsonObject = {
    traceId: toHex(span.traceId),
    spanId: toHex(span.spanId),
    parentSpanId: toHex(span.parentSpanId),
    name: span.name,
    startTimeUnixNano: span.startTimeUnixNano.toString(),
    endTimeUnixNano: span.endTimeUnixNano.toString(),
    attributes: span.attributes.map(encodeKeyValue),
  };
  if (span.statusCode !== undefined) encoded.status = { code: span.statusCode };
  return encoded;
}

function encodeKeyValue(kv: DecodedKeyValue): JsonObject {
  return { key: kv.key, value: encodeAnyValue(kv.value) };
}

function encodeAnyValue(value: DecodedAnyValue): JsonObject {
  switch (value.kind) {
    case 'string':
      return { stringValue: value.value };
    case 'bool':
      return { boolValue: value.value };
    case 'int':
      return { intValue: value.value.toString() };
    case 'double':
      return { doubleValue: encodeDouble(value.value) };
    case 'bytes':
      return { bytesValue: Buffer.from(value.value).toString('base64') };
    case 'array':
      return { arrayValue: { values: value.values.map(encodeAnyValue) } };
    case 'kvlist':
      return { kvlistValue: { values: value.values.map(encodeKeyValue) } };
    case 'empty':
      return {};
  }
}

function encodeDouble(value: number): number | string {
  if (Number.isNaN(value)) return 'NaN';
  if (value === Number.POSITIVE_INFINITY) return 'Infinity';
  if (value === Number.NEGATIVE_INFINITY) return '-Infinity';
  // JSON.stringify writes -0 as 0.
  if (Object.is(value, -0)) return '-0';
  return value;
}

function toHex(bytes: Uint8Array): string {
  let hex = '';
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

export function encodeJsonResponse(rejected: number, errorMessage: string): string {
  if (rejected === 0) return '{}';
  const partialSuccess: JsonObject = { rejectedSpans: String(rejected) };
  if (errorMessage !== '') partialSuccess.errorMessage = errorMessage;
  return JSON.stringify({ partialSuccess });
}

export function encodeJsonStatus(code: number, message: string): string {
  return JSON.stringify({ code, message });
}
