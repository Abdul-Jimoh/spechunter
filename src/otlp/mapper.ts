import type { TraceSpan } from '../evaluator/types.js';
import type {
  DecodedAnyValue,
  DecodedExport,
  DecodedKeyValue,
  DecodedSpan,
} from './decoded.js';

export interface MapResult {
  spans: TraceSpan[];
  rejected: number;
  firstRejection?: string;
}

type AttributeValue = string | number | boolean;
type PlainValue = null | string | number | boolean | PlainValue[] | { [key: string]: PlainValue };

export function mapExport(req: DecodedExport): MapResult {
  const spans: TraceSpan[] = [];
  let rejected = 0;
  let firstRejection: string | undefined;

  req.resourceSpans.forEach((resourceSpans, i) => {
    const resourceEntries = attributeEntries(resourceSpans.resourceAttributes);
    resourceSpans.scopeSpans.forEach((scopeSpans, j) => {
      scopeSpans.spans.forEach((span, k) => {
        const problem = rejectionReason(span);
        if (problem !== undefined) {
          rejected++;
          firstRejection ??= `resourceSpans[${i}].scopeSpans[${j}].spans[${k}]: ${problem}`;
          return;
        }
        spans.push(mapSpan(span, resourceEntries));
      });
    });
  });

  const result: MapResult = { spans, rejected };
  if (firstRejection !== undefined) result.firstRejection = firstRejection;
  return result;
}

function rejectionReason(span: DecodedSpan): string | undefined {
  if (span.traceId.length !== 16) return `trace id must be 16 bytes, got ${span.traceId.length}`;
  if (isAllZero(span.traceId)) return 'trace id must not be all zeros';
  if (span.spanId.length !== 8) return `span id must be 8 bytes, got ${span.spanId.length}`;
  if (isAllZero(span.spanId)) return 'span id must not be all zeros';
  if (span.endTimeUnixNano < span.startTimeUnixNano) return 'end time must not be before start time';
  return undefined;
}

function mapSpan(span: DecodedSpan, resourceEntries: [string, AttributeValue][]): TraceSpan {
  const mapped: TraceSpan = {
    spanId: toHex(span.spanId),
    traceId: toHex(span.traceId),
    spanName: span.name,
    startTime: nanosToMillis(span.startTimeUnixNano),
    endTime: nanosToMillis(span.endTimeUnixNano),
    attributes: Object.fromEntries([...resourceEntries, ...attributeEntries(span.attributes)]),
    status: mapStatus(span.statusCode),
  };
  if (span.parentSpanId.length > 0) mapped.parentSpanId = toHex(span.parentSpanId);
  return mapped;
}

function mapStatus(code: number | undefined): 'UNSET' | 'OK' | 'ERROR' {
  if (code === 1) return 'OK';
  if (code === 2) return 'ERROR';
  return 'UNSET';
}

// Going through the exact decimal string lets Number() round once, to the double nearest ns / 10^6.
function nanosToMillis(ns: bigint): number {
  const negative = ns < 0n;
  const abs = negative ? -ns : ns;
  const fraction = (abs % 1_000_000n).toString().padStart(6, '0');
  return Number(`${negative ? '-' : ''}${abs / 1_000_000n}.${fraction}`);
}

function attributeEntries(keyValues: DecodedKeyValue[]): [string, AttributeValue][] {
  const entries: [string, AttributeValue][] = [];
  for (const { key, value } of keyValues) {
    const mapped = mapAttributeValue(value);
    if (mapped !== undefined) entries.push([key, mapped]);
  }
  return entries;
}

function mapAttributeValue(value: DecodedAnyValue): AttributeValue | undefined {
  switch (value.kind) {
    case 'string':
    case 'bool':
      return value.value;
    case 'double':
      return Object.is(value.value, -0) ? 0 : value.value;
    case 'int':
      return mapInt(value.value);
    case 'bytes':
      return toBase64(value.value);
    case 'array':
    case 'kvlist':
      return JSON.stringify(toPlain(value));
    case 'empty':
      return undefined;
  }
}

function mapInt(v: bigint): number | string {
  return v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER)
    ? Number(v)
    : v.toString();
}

function toPlain(value: DecodedAnyValue): PlainValue {
  switch (value.kind) {
    case 'string':
    case 'bool':
      return value.value;
    case 'double':
      // JSON has no NaN or Infinity; JSON.stringify would turn them into null.
      return Number.isFinite(value.value) ? value.value : String(value.value);
    case 'int':
      return mapInt(value.value);
    case 'bytes':
      return toBase64(value.value);
    case 'array':
      return value.values.map(toPlain);
    case 'kvlist':
      return Object.fromEntries(value.values.map(({ key, value: v }) => [key, toPlain(v)]));
    case 'empty':
      return null;
  }
}

function isAllZero(bytes: Uint8Array): boolean {
  return bytes.every((b) => b === 0);
}

function toHex(bytes: Uint8Array): string {
  let hex = '';
  for (const b of bytes) hex += b.toString(16).padStart(2, '0');
  return hex;
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function toBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    out += BASE64_ALPHABET[b0 >> 2];
    out += BASE64_ALPHABET[((b0 & 0x03) << 4) | ((b1 ?? 0) >> 4)];
    out += b1 === undefined ? '=' : BASE64_ALPHABET[((b1 & 0x0f) << 2) | ((b2 ?? 0) >> 6)];
    out += b2 === undefined ? '=' : BASE64_ALPHABET[b2 & 0x3f];
  }
  return out;
}
