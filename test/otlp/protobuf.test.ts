import { describe, expect, it } from 'vitest';
import type { DecodedExport, DecodedSpan } from '../../src/otlp/decoded.js';
import {
  decodeProtobufExport,
  decodeProtobufResponse,
  decodeProtobufStatus,
  encodeProtobufExport,
  encodeProtobufResponse,
  encodeProtobufStatus,
} from '../../src/otlp/protobuf.js';

const span: DecodedSpan = {
  traceId: Uint8Array.from({ length: 16 }, (_, i) => i + 1),
  spanId: Uint8Array.from({ length: 8 }, (_, i) => 0xa0 + i),
  parentSpanId: new Uint8Array(0),
  name: 'GET /cart',
  startTimeUnixNano: 18_446_744_073_709_551_615n,
  endTimeUnixNano: 1_700_000_000_123_456_789n,
  attributes: [
    { key: 's', value: { kind: 'string', value: '' } },
    { key: 'b', value: { kind: 'bool', value: false } },
    { key: 'big', value: { kind: 'int', value: 9_007_199_254_740_993n } },
    { key: 'min', value: { kind: 'int', value: -(2n ** 63n) } },
    { key: 'zero', value: { kind: 'int', value: 0n } },
    { key: 'd', value: { kind: 'double', value: -0 } },
    { key: 'nan', value: { kind: 'double', value: Number.NaN } },
    { key: 'bytes', value: { kind: 'bytes', value: Uint8Array.of(0, 255, 7) } },
    {
      key: 'nested',
      value: {
        kind: 'array',
        values: [
          { kind: 'empty' },
          { kind: 'kvlist', values: [{ key: 'k', value: { kind: 'array', values: [] } }] },
        ],
      },
    },
    { key: 'none', value: { kind: 'empty' } },
  ],
};

const exportWith = (...spans: DecodedSpan[]): DecodedExport => ({
  resourceSpans: [
    {
      resourceAttributes: [{ key: 'service.name', value: { kind: 'string', value: 'shop' } }],
      scopeSpans: [{ spans }],
    },
  ],
});

describe('protobuf export codec', () => {
  it('round-trips every attribute kind, 64-bit values and the absent status', () => {
    const req = exportWith(span, { ...span, parentSpanId: Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8), statusCode: 2 });
    const decoded = decodeProtobufExport(encodeProtobufExport(req));
    expect(decoded).toEqual(req);
    const first = (decoded as DecodedExport).resourceSpans[0]!.scopeSpans[0]!.spans[0]!;
    expect('statusCode' in first).toBe(false);
    expect(Object.getPrototypeOf(first.traceId)).toBe(Uint8Array.prototype);
  });

  it('decodes a present status with the default code as 0', () => {
    const decoded = decodeProtobufExport(encodeProtobufExport(exportWith({ ...span, statusCode: 0 })));
    expect((decoded as DecodedExport).resourceSpans[0]!.scopeSpans[0]!.spans[0]!.statusCode).toBe(0);
  });

  it('decodes an empty body as an empty export', () => {
    expect(decodeProtobufExport(new Uint8Array(0))).toEqual({ resourceSpans: [] });
  });

  it('returns a DecodeError for malformed bytes', () => {
    const result = decodeProtobufExport(Uint8Array.of(0x0a, 0x05, 0x01));
    expect(result).toMatchObject({ type: 'decode' });
    expect((result as { message: string }).message).not.toBe('');
  });
  it('returns a DecodeError for a valid export cut short', () => {
    const bytes = encodeProtobufExport(exportWith(span));
    for (const cut of [1, Math.floor(bytes.length / 2)]) {
      expect(decodeProtobufExport(bytes.subarray(0, bytes.length - cut))).toMatchObject({ type: 'decode' });
    }
  });

  it('rejects out-of-range 64-bit values when encoding', () => {
    expect(() => encodeProtobufExport(exportWith({ ...span, startTimeUnixNano: -1n }))).toThrow(RangeError);
    expect(() =>
      encodeProtobufExport(exportWith({ ...span, attributes: [{ key: 'x', value: { kind: 'int', value: 2n ** 63n } }] })),
    ).toThrow(RangeError);
  });
});

describe('protobuf response and status', () => {
  it('encodes no rejections as an empty message', () => {
    const bytes = encodeProtobufResponse(0, '');
    expect(bytes).toHaveLength(0);
    expect(decodeProtobufResponse(bytes)).toEqual({});
  });

  it('encodes rejections as partialSuccess', () => {
    expect(decodeProtobufResponse(encodeProtobufResponse(3, 'span id must be 8 bytes'))).toEqual({
      partialSuccess: { rejectedSpans: 3n, errorMessage: 'span id must be 8 bytes' },
    });
  });

  it('round-trips google.rpc.Status', () => {
    expect(decodeProtobufStatus(encodeProtobufStatus(3, 'body is not valid protobuf'))).toEqual({
      code: 3,
      message: 'body is not valid protobuf',
    });
  });
});
