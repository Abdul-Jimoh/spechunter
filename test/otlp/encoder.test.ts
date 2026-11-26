import { describe, expect, it } from 'vitest';
import { encodeSpans, hexToBytes, msToNanos, toDecodedExport } from '../../src/otlp/encoder.js';
import { decodeJsonExport } from '../../src/otlp/json.js';
import { decodeProtobufExport } from '../../src/otlp/protobuf.js';
import { mapExport } from '../../src/otlp/mapper.js';
import type { TraceSpan } from '../../src/evaluator/types.js';

const base: TraceSpan = {
  traceId: '0102030405060708090a0b0c0d0e0f10',
  spanId: 'A1B2C3D4E5F60718',
  spanName: 'GET /cart',
  startTime: 1000,
  endTime: 1250,
  attributes: {},
};

describe('toDecodedExport', () => {
  it('puts all spans in one resource with no attributes and one scope', () => {
    const out = toDecodedExport([base, { ...base, spanId: '0000000000000001' }]);
    expect(out.resourceSpans).toHaveLength(1);
    expect(out.resourceSpans[0]!.resourceAttributes).toEqual([]);
    expect(out.resourceSpans[0]!.scopeSpans).toHaveLength(1);
    expect(out.resourceSpans[0]!.scopeSpans[0]!.spans).toHaveLength(2);
  });

  it('parses ids from hex and leaves parentSpanId empty when absent', () => {
    const span = toDecodedExport([base]).resourceSpans[0]!.scopeSpans[0]!.spans[0]!;
    expect(Array.from(span.traceId)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    expect(Array.from(span.spanId)).toEqual([0xa1, 0xb2, 0xc3, 0xd4, 0xe5, 0xf6, 0x07, 0x18]);
    expect(span.parentSpanId).toEqual(new Uint8Array(0));

    const child = toDecodedExport([{ ...base, parentSpanId: 'ffffffffffffffff' }]).resourceSpans[0]!.scopeSpans[0]!
      .spans[0]!;
    expect(Array.from(child.parentSpanId)).toEqual(new Array(8).fill(255));
  });

  it('converts times to nanoseconds', () => {
    const span = toDecodedExport([{ ...base, startTime: 1_700_000_000_123, endTime: 1.5 }]).resourceSpans[0]!
      .scopeSpans[0]!.spans[0]!;
    expect(span.startTimeUnixNano).toBe(1_700_000_000_123_000_000n);
    expect(span.endTimeUnixNano).toBe(1_500_000n);
  });

  it('maps attributes per kind', () => {
    const span = toDecodedExport([
      { ...base, attributes: { s: 'x', b: true, i: 42, neg: -7, d: 0.25, big: 2 ** 60 } },
    ]).resourceSpans[0]!.scopeSpans[0]!.spans[0]!;
    expect(span.attributes).toEqual([
      { key: 's', value: { kind: 'string', value: 'x' } },
      { key: 'b', value: { kind: 'bool', value: true } },
      { key: 'i', value: { kind: 'int', value: 42n } },
      { key: 'neg', value: { kind: 'int', value: -7n } },
      { key: 'd', value: { kind: 'double', value: 0.25 } },
      { key: 'big', value: { kind: 'double', value: 2 ** 60 } },
    ]);
  });

  it('maps status: UNSET/absent to no code, OK to 1, ERROR to 2', () => {
    const spans = toDecodedExport([
      base,
      { ...base, status: 'UNSET' },
      { ...base, status: 'OK' },
      { ...base, status: 'ERROR' },
    ]).resourceSpans[0]!.scopeSpans[0]!.spans;
    expect(spans.map((s) => s.statusCode)).toEqual([undefined, undefined, 1, 2]);
    expect('statusCode' in spans[0]!).toBe(false);
  });
});

describe('msToNanos', () => {
  it('rounds fractional ms to the nearest ns, including exponent notation', () => {
    expect(msToNanos(0.1)).toBe(100_000n);
    expect(msToNanos(-2.75)).toBe(-2_750_000n);
    expect(msToNanos(1e-7)).toBe(0n);
    expect(msToNanos(5e-7)).toBe(1n);
    expect(msToNanos(1.0000004)).toBe(1_000_000n);
    expect(msToNanos(1.0000006)).toBe(1_000_001n);
  });

  it('gives the ns value whose decimal-string conversion back is the same double', () => {
    for (const ms of [1_700_000_000_123.456, 0.000001, 123.4567891]) {
      const ns = msToNanos(ms);
      const back = Number(`${ns / 1_000_000n}.${(ns % 1_000_000n).toString().padStart(6, '0')}`);
      expect(back).toBeCloseTo(ms, 6);
    }
  });
});

describe('hexToBytes', () => {
  it('rejects odd-length and non-hex strings', () => {
    expect(() => hexToBytes('abc')).toThrow();
    expect(() => hexToBytes('zz')).toThrow();
    expect(hexToBytes('')).toEqual(new Uint8Array(0));
  });
});
describe('encodeSpans', () => {
  const span: TraceSpan = {
    traceId: '0102030405060708090a0b0c0d0e0f10',
    spanId: 'a1b2c3d4e5f60718',
    parentSpanId: '1111111111111111',
    spanName: 'POST /checkout',
    startTime: 1_700_000_000_000,
    endTime: 1_700_000_000_250.5,
    status: 'ERROR',
    attributes: { 'http.route': '/checkout', retried: false, count: 3, ratio: 0.5 },
  };

  it('encodes JSON that decodes and maps back to the input', () => {
    const encoded = encodeSpans([span], 'json');
    expect(typeof encoded).toBe('string');
    const decoded = decodeJsonExport(encoded as string);
    if ('type' in decoded) throw new Error(decoded.message);
    expect(mapExport(decoded)).toEqual({ spans: [span], rejected: 0 });
  });

  it('encodes protobuf that decodes and maps back to the input', () => {
    const encoded = encodeSpans([span], 'protobuf');
    expect(encoded).toBeInstanceOf(Uint8Array);
    const decoded = decodeProtobufExport(encoded as Uint8Array);
    if ('type' in decoded) throw new Error(decoded.message);
    expect(mapExport(decoded)).toEqual({ spans: [span], rejected: 0 });
  });
});
