import type { TraceSpan } from '../evaluator/types.js';
import type { DecodedAnyValue, DecodedExport, DecodedKeyValue, DecodedSpan } from './decoded.js';
import { encodeJsonExport } from './json.js';
import { encodeProtobufExport } from './protobuf.js';

export type OtlpEncoding = 'json' | 'protobuf';

export function encodeSpans(spans: TraceSpan[], encoding: OtlpEncoding): string | Uint8Array {
  const decoded = toDecodedExport(spans);
  return encoding === 'json' ? encodeJsonExport(decoded) : encodeProtobufExport(decoded);
}

const STATUS_CODES = { OK: 1, ERROR: 2 } as const;

export function toDecodedExport(spans: TraceSpan[]): DecodedExport {
  return {
    resourceSpans: [
      {
        resourceAttributes: [],
        scopeSpans: [{ spans: spans.map(toDecodedSpan) }],
      },
    ],
  };
}

function toDecodedSpan(span: TraceSpan): DecodedSpan {
  const decoded: DecodedSpan = {
    traceId: hexToBytes(span.traceId),
    spanId: hexToBytes(span.spanId),
    parentSpanId: span.parentSpanId === undefined ? new Uint8Array(0) : hexToBytes(span.parentSpanId),
    name: span.spanName,
    startTimeUnixNano: msToNanos(span.startTime),
    endTimeUnixNano: msToNanos(span.endTime),
    attributes: Object.entries(span.attributes).map(([key, value]): DecodedKeyValue => ({
      key,
      value: toAnyValue(value),
    })),
  };
  if (span.status === 'OK' || span.status === 'ERROR') {
    decoded.statusCode = STATUS_CODES[span.status];
  }
  return decoded;
}

function toAnyValue(value: string | number | boolean): DecodedAnyValue {
  if (typeof value === 'string') return { kind: 'string', value };
  if (typeof value === 'boolean') return { kind: 'bool', value };
  // Integers above 2^53 go as double: the mapper turns large ints into strings, which would break the round trip.
  if (Number.isSafeInteger(value)) return { kind: 'int', value: BigInt(value) };
  return { kind: 'double', value };
}

export function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
    throw new Error(`invalid hex id: ${JSON.stringify(hex)}`);
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

// Fractional times go through the shortest decimal string so that the mapper's decimal-string conversion back
// lands on the same double; ties round away from zero.
export function msToNanos(ms: number): bigint {
  if (!Number.isFinite(ms)) throw new Error(`time must be finite, got ${ms}`);
  if (Number.isInteger(ms)) return BigInt(ms) * 1_000_000n;

  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(ms.toString());
  if (match === null) throw new Error(`unexpected number format: ${ms}`);
  const [, sign, intPart, fracPart = '', expPart = '0'] = match;
  const digits = BigInt(intPart + fracPart);
  // Value = digits * 10^scale ms = digits * 10^(scale + 6) ns.
  const scale = Number(expPart) - fracPart.length + 6;

  let nanos: bigint;
  if (scale >= 0) {
    nanos = digits * 10n ** BigInt(scale);
  } else {
    const divisor = 10n ** BigInt(-scale);
    nanos = digits / divisor;
    if ((digits % divisor) * 2n >= divisor) nanos += 1n;
  }
  return sign === '-' ? -nanos : nanos;
}
