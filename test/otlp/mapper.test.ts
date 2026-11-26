import { describe, expect, it } from 'vitest';
import { mapExport } from '../../src/otlp/mapper.js';
import type { DecodedKeyValue, DecodedSpan } from '../../src/otlp/decoded.js';

const traceId = Uint8Array.from({ length: 16 }, (_, i) => i + 0xa0);
const spanId = Uint8Array.from({ length: 8 }, (_, i) => i + 0xb0);

function span(overrides: Partial<DecodedSpan> = {}): DecodedSpan {
  return {
    traceId,
    spanId,
    parentSpanId: new Uint8Array(),
    name: 'checkout',
    startTimeUnixNano: 1_700_000_000_000_000_000n,
    endTimeUnixNano: 1_700_000_000_250_000_000n,
    attributes: [],
    ...overrides,
  };
}

function exportOf(spans: DecodedSpan[], resourceAttributes: DecodedKeyValue[] = []) {
  return { resourceSpans: [{ resourceAttributes, scopeSpans: [{ spans }] }] };
}

describe('mapExport', () => {
  it('maps ids, name, times, parent and status', () => {
    const result = mapExport(
      exportOf([span({ parentSpanId: Uint8Array.from([0xff, 1, 2, 3, 4, 5, 6, 7]), statusCode: 2 })]),
    );
    expect(result).toEqual({
      rejected: 0,
      spans: [
        {
          traceId: 'a0a1a2a3a4a5a6a7a8a9aaabacadaeaf',
          spanId: 'b0b1b2b3b4b5b6b7',
          parentSpanId: 'ff01020304050607',
          spanName: 'checkout',
          startTime: 1_700_000_000_000,
          endTime: 1_700_000_000_250,
          attributes: {},
          status: 'ERROR',
        },
      ],
    });
  });

  it('leaves parentSpanId out when empty and maps unknown or absent status to UNSET', () => {
    const [a, b, c] = mapExport(exportOf([span(), span({ statusCode: 1 }), span({ statusCode: 7 })])).spans;
    expect(a).not.toHaveProperty('parentSpanId');
    expect([a?.status, b?.status, c?.status]).toEqual(['UNSET', 'OK', 'UNSET']);
  });

  it('converts fractional nanoseconds through the decimal string', () => {
    const [s] = mapExport(exportOf([span({ startTimeUnixNano: 1_500_001n, endTimeUnixNano: 1_500_001n })])).spans;
    expect(s?.startTime).toBe(1.500001);
  });

  it('maps every attribute kind and lets span attributes win over resource attributes', () => {
    const resource: DecodedKeyValue[] = [
      { key: 'service.name', value: { kind: 'string', value: 'shop' } },
      { key: 'shared', value: { kind: 'string', value: 'resource' } },
    ];
    const attrs: DecodedKeyValue[] = [
      { key: 'shared', value: { kind: 'string', value: 'span' } },
      { key: 'ok', value: { kind: 'bool', value: true } },
      { key: 'neg0', value: { kind: 'double', value: -0 } },
      { key: 'safe', value: { kind: 'int', value: 9_007_199_254_740_991n } },
      { key: 'unsafe', value: { kind: 'int', value: -9_007_199_254_740_992n } },
      { key: 'bytes', value: { kind: 'bytes', value: Uint8Array.from([0xde, 0xad, 0xbe, 0xef]) } },
      { key: 'empty', value: { kind: 'empty' } },
      { key: '__proto__', value: { kind: 'string', value: 'own' } },
      {
        key: 'list',
        value: {
          kind: 'array',
          values: [
            { kind: 'int', value: 2n ** 60n },
            { kind: 'double', value: Number.NaN },
            { kind: 'empty' },
            {
              kind: 'kvlist',
              values: [
                { key: 'k', value: { kind: 'string', value: 'first' } },
                { key: 'k', value: { kind: 'bytes', value: Uint8Array.from([1]) } },
              ],
            },
          ],
        },
      },
    ];
    const [s] = mapExport(exportOf([span({ attributes: attrs })], resource)).spans;
    const a = s!.attributes;
    expect(a['service.name']).toBe('shop');
    expect(a['shared']).toBe('span');
    expect(a['ok']).toBe(true);
    expect(Object.is(a['neg0'], 0)).toBe(true);
    expect(a['safe']).toBe(Number.MAX_SAFE_INTEGER);
    expect(a['unsafe']).toBe('-9007199254740992');
    expect(a['bytes']).toBe(Buffer.from([0xde, 0xad, 0xbe, 0xef]).toString('base64'));
    expect(a).not.toHaveProperty('empty');
    expect(Object.hasOwn(a, '__proto__')).toBe(true);
    expect(a['list']).toBe(JSON.stringify([String(2n ** 60n), 'NaN', null, { k: 'AQ==' }]));
  });

  it('matches Buffer base64 for every padding length', () => {
    for (const bytes of [[], [0], [0, 255], [1, 2, 3], [250, 251, 252, 253, 254]]) {
      const [s] = mapExport(
        exportOf([span({ attributes: [{ key: 'b', value: { kind: 'bytes', value: Uint8Array.from(bytes) } }] })]),
      ).spans;
      expect(s?.attributes['b']).toBe(Buffer.from(bytes).toString('base64'));
    }
  });

  it('rejects invalid spans in rule order and reports the first with its path', () => {
    const result = mapExport({
      resourceSpans: [
        {
          resourceAttributes: [],
          scopeSpans: [
            { spans: [span()] },
            {
              spans: [
                span({ spanId: new Uint8Array(), endTimeUnixNano: 0n }),
                span({ traceId: new Uint8Array(16) }),
                span({ endTimeUnixNano: 0n }),
                span({ spanId: new Uint8Array(8) }),
                span({ traceId: new Uint8Array(15), spanId: new Uint8Array() }),
              ],
            },
          ],
        },
      ],
    });
    expect(result.spans).toHaveLength(1);
    expect(result.rejected).toBe(5);
    expect(result.firstRejection).toBe('resourceSpans[0].scopeSpans[1].spans[0]: span id must be 8 bytes, got 0');
  });

  it('omits firstRejection when nothing is rejected', () => {
    expect(mapExport(exportOf([span()]))).not.toHaveProperty('firstRejection');
  });
});
