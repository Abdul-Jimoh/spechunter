import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import protobuf from 'protobufjs';
import type {
  DecodeError,
  DecodedAnyValue,
  DecodedExport,
  DecodedKeyValue,
  DecodedResourceSpans,
  DecodedScopeSpans,
  DecodedSpan,
} from './decoded.js';

// The same relative path works from src/otlp/ (Vitest) and dist/otlp/ (tsc output).
const PROTO_DIR = fileURLToPath(new URL('../../proto/', import.meta.url));

function loadRoot(): protobuf.Root {
  const root = new protobuf.Root();
  // Imports in the vendored files are relative to proto/, not to the importing file. protobufjs serves
  // google/protobuf/*.proto from its bundled copies before calling this.
  root.resolvePath = (_origin, target) => join(PROTO_DIR, target);
  return root.loadSync(
    ['opentelemetry/proto/collector/trace/v1/trace_service.proto', 'google/rpc/status.proto'],
    { keepCase: false },
  );
}

interface MessageTypes {
  request: protobuf.Type;
  response: protobuf.Type;
  status: protobuf.Type;
}

// Loaded on first use so that importing the public entry point (src/index.ts) reads no files.
let types: MessageTypes | undefined;

function messageTypes(): MessageTypes {
  if (types === undefined) {
    const root = loadRoot();
    types = {
      request: root.lookupType('opentelemetry.proto.collector.trace.v1.ExportTraceServiceRequest'),
      response: root.lookupType('opentelemetry.proto.collector.trace.v1.ExportTraceServiceResponse'),
      status: root.lookupType('google.rpc.Status'),
    };
  }
  return types;
}

const TO_OBJECT: protobuf.IConversionOptions = { longs: String, oneofs: true };

const UINT64_MAX = 2n ** 64n - 1n;
const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;

// Shapes of `toObject` output with the options above. Fields with proto3 default values are absent.
interface PlainExport {
  resourceSpans?: PlainResourceSpans[];
}
interface PlainResourceSpans {
  resource?: { attributes?: PlainKeyValue[] };
  scopeSpans?: { spans?: PlainSpan[] }[];
}
interface PlainSpan {
  traceId?: Uint8Array;
  spanId?: Uint8Array;
  parentSpanId?: Uint8Array;
  name?: string;
  startTimeUnixNano?: string;
  endTimeUnixNano?: string;
  attributes?: PlainKeyValue[];
  status?: { code?: number };
}
interface PlainKeyValue {
  key?: string;
  value?: PlainAnyValue;
}
interface PlainAnyValue {
  value?: string;
  stringValue?: string;
  boolValue?: boolean;
  intValue?: string;
  doubleValue?: number;
  bytesValue?: Uint8Array;
  arrayValue?: { values?: PlainAnyValue[] };
  kvlistValue?: { values?: PlainKeyValue[] };
}
export interface DecodedStatus {
  code: number;
  message: string;
}
export interface DecodedResponse {
  partialSuccess?: { rejectedSpans: bigint; errorMessage: string };
}

export function decodeProtobufExport(bytes: Uint8Array): DecodedExport | DecodeError {
  // Outside the try: a missing proto/ directory is a server fault, not a bad request.
  const { request } = messageTypes();
  try {
    const plain = request.toObject(request.decode(bytes), TO_OBJECT) as PlainExport;
    return { resourceSpans: (plain.resourceSpans ?? []).map(fromResourceSpans) };
  } catch (err) {
    return { type: 'decode', message: err instanceof Error ? err.message : String(err) };
  }
}

export function encodeProtobufExport(req: DecodedExport): Uint8Array {
  const { request } = messageTypes();
  const message = request.fromObject({ resourceSpans: req.resourceSpans.map(toResourceSpans) });
  return request.encode(message).finish();
}

export function encodeProtobufResponse(rejected: number, errorMessage: string): Uint8Array {
  const fields =
    rejected === 0 ? {} : { partialSuccess: { rejectedSpans: toLong(BigInt(rejected), false), errorMessage } };
  const { response } = messageTypes();
  return response.encode(response.fromObject(fields)).finish();
}

export function encodeProtobufStatus(code: number, message: string): Uint8Array {
  const { status } = messageTypes();
  return status.encode(status.fromObject({ code, message })).finish();
}

export function decodeProtobufStatus(bytes: Uint8Array): DecodedStatus {
  const { status } = messageTypes();
  const plain = status.toObject(status.decode(bytes)) as { code?: number; message?: string };
  return { code: plain.code ?? 0, message: plain.message ?? '' };
}

export function decodeProtobufResponse(bytes: Uint8Array): DecodedResponse {
  const { response } = messageTypes();
  const plain = response.toObject(response.decode(bytes), TO_OBJECT) as {
    partialSuccess?: { rejectedSpans?: string; errorMessage?: string };
  };
  if (plain.partialSuccess === undefined) return {};
  return {
    partialSuccess: {
      rejectedSpans: BigInt(plain.partialSuccess.rejectedSpans ?? '0'),
      errorMessage: plain.partialSuccess.errorMessage ?? '',
    },
  };
}

function fromResourceSpans(rs: PlainResourceSpans): DecodedResourceSpans {
  return {
    resourceAttributes: (rs.resource?.attributes ?? []).map(fromKeyValue),
    scopeSpans: (rs.scopeSpans ?? []).map((ss): DecodedScopeSpans => ({ spans: (ss.spans ?? []).map(fromSpan) })),
  };
}

function fromSpan(span: PlainSpan): DecodedSpan {
  const decoded: DecodedSpan = {
    traceId: toPlainBytes(span.traceId),
    spanId: toPlainBytes(span.spanId),
    parentSpanId: toPlainBytes(span.parentSpanId),
    name: span.name ?? '',
    startTimeUnixNano: BigInt(span.startTimeUnixNano ?? '0'),
    endTimeUnixNano: BigInt(span.endTimeUnixNano ?? '0'),
    attributes: (span.attributes ?? []).map(fromKeyValue),
  };
  if (span.status !== undefined) decoded.statusCode = span.status.code ?? 0;
  return decoded;
}

function fromKeyValue(kv: PlainKeyValue): DecodedKeyValue {
  return { key: kv.key ?? '', value: fromAnyValue(kv.value) };
}

function fromAnyValue(value: PlainAnyValue | undefined): DecodedAnyValue {
  switch (value?.value) {
    case 'stringValue':
      return { kind: 'string', value: value.stringValue ?? '' };
    case 'boolValue':
      return { kind: 'bool', value: value.boolValue ?? false };
    case 'intValue':
      return { kind: 'int', value: BigInt(value.intValue ?? '0') };
    case 'doubleValue':
      return { kind: 'double', value: value.doubleValue ?? 0 };
    case 'bytesValue':
      return { kind: 'bytes', value: toPlainBytes(value.bytesValue) };
    case 'arrayValue':
      return { kind: 'array', values: (value.arrayValue?.values ?? []).map(fromAnyValue) };
    case 'kvlistValue':
      return { kind: 'kvlist', values: (value.kvlistValue?.values ?? []).map(fromKeyValue) };
    default:
      return { kind: 'empty' };
  }
}

// protobufjs returns Buffers in Node; copy into a plain Uint8Array so results compare equal to the JSON decoder's.
function toPlainBytes(bytes: Uint8Array | undefined): Uint8Array {
  return bytes === undefined ? new Uint8Array(0) : new Uint8Array(bytes);
}

function toResourceSpans(rs: DecodedResourceSpans): Record<string, unknown> {
  return {
    resource: { attributes: rs.resourceAttributes.map(toKeyValue) },
    scopeSpans: rs.scopeSpans.map((ss) => ({ spans: ss.spans.map(toSpan) })),
  };
}

function toSpan(span: DecodedSpan): Record<string, unknown> {
  const out: Record<string, unknown> = {
    traceId: span.traceId,
    spanId: span.spanId,
    parentSpanId: span.parentSpanId,
    name: span.name,
    startTimeUnixNano: toLong(checkRange(span.startTimeUnixNano, 0n, UINT64_MAX, 'startTimeUnixNano'), true),
    endTimeUnixNano: toLong(checkRange(span.endTimeUnixNano, 0n, UINT64_MAX, 'endTimeUnixNano'), true),
    attributes: span.attributes.map(toKeyValue),
  };
  if (span.statusCode !== undefined) out.status = { code: span.statusCode };
  return out;
}

function toKeyValue(kv: DecodedKeyValue): Record<string, unknown> {
  return { key: kv.key, value: toAnyValue(kv.value) };
}

function toAnyValue(value: DecodedAnyValue): Record<string, unknown> {
  switch (value.kind) {
    case 'string':
      return { stringValue: value.value };
    case 'bool':
      return { boolValue: value.value };
    case 'int':
      return { intValue: toLong(checkRange(value.value, INT64_MIN, INT64_MAX, 'intValue'), false) };
    case 'double':
      return { doubleValue: value.value };
    case 'bytes':
      return { bytesValue: value.value };
    case 'array':
      return { arrayValue: { values: value.values.map(toAnyValue) } };
    case 'kvlist':
      return { kvlistValue: { values: value.values.map(toKeyValue) } };
    case 'empty':
      return {};
  }
}

function checkRange(value: bigint, min: bigint, max: bigint, field: string): bigint {
  if (value < min || value > max) throw new RangeError(`${field} out of range: ${value}`);
  return value;
}

// Built from the 64 bits directly, so values beyond 2^53 survive without passing through a double.
function toLong(value: bigint, unsigned: boolean): protobuf.Long {
  const bits = BigInt.asUintN(64, value);
  return { low: Number(bits & 0xffffffffn) | 0, high: Number(bits >> 32n) | 0, unsigned };
}
