import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { DecodedExport, DecodedSpan } from '../../src/otlp/decoded.js';
import { decodeJsonExport, encodeJsonExport, encodeJsonResponse, encodeJsonStatus } from '../../src/otlp/json.js';
import { mapExport } from '../../src/otlp/mapper.js';

function spanJson(fields: Record<string, unknown>): string {
  return JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [fields] }] }] });
}

function firstSpan(result: ReturnType<typeof decodeJsonExport>): DecodedSpan {
  if ('type' in result) throw new Error(result.message);
  const span = result.resourceSpans[0]?.scopeSpans[0]?.spans[0];
  if (span === undefined) throw new Error('no span');
  return span;
}

describe('decodeJsonExport', () => {
  it('decodes the official OTLP trace example', () => {
    const text = readFileSync(new URL('../../proto/examples/trace.json', import.meta.url), 'utf8');
    const result = decodeJsonExport(text);
    expect(result).toEqual({
      resourceSpans: [
        {
          resourceAttributes: [{ key: 'service.name', value: { kind: 'string', value: 'my.service' } }],
          scopeSpans: [
            {
              spans: [
                {
                  traceId: Uint8Array.from([
                    0x5b, 0x8e, 0xff, 0xf7, 0x98, 0x03, 0x81, 0x03, 0xd2, 0x69, 0xb6, 0x33, 0x81, 0x3f, 0xc6, 0x0c,
                  ]),
                  spanId: Uint8Array.from([0xee, 0xe1, 0x9b, 0x7e, 0xc3, 0xc1, 0xb1, 0x74]),
                  parentSpanId: Uint8Array.from([0xee, 0xe1, 0x9b, 0x7e, 0xc3, 0xc1, 0xb1, 0x73]),
                  name: "I'm a server span",
                  startTimeUnixNano: 1544712660000000000n,
                  endTimeUnixNano: 1544712661000000000n,
                  attributes: [{ key: 'my.span.attr', value: { kind: 'string', value: 'some value' } }],
                },
              ],
            },
          ],
        },
      ],
    });
  });

  it('maps the official OTLP trace example to one TraceSpan', () => {
    const text = readFileSync(new URL('../../proto/examples/trace.json', import.meta.url), 'utf8');
    const decoded = decodeJsonExport(text);
    if ('type' in decoded) throw new Error(decoded.message);
    expect(mapExport(decoded)).toEqual({
      spans: [
        {
          traceId: '5b8efff798038103d269b633813fc60c',
          spanId: 'eee19b7ec3c1b174',
          parentSpanId: 'eee19b7ec3c1b173',
          spanName: "I'm a server span",
          startTime: 1544712660000,
          endTime: 1544712661000,
          status: 'UNSET',
          attributes: { 'service.name': 'my.service', 'my.span.attr': 'some value' },
        },
      ],
      rejected: 0,
    });
  });
  it('applies proto3 defaults to missing fields', () => {
    const span = firstSpan(decodeJsonExport(spanJson({})));
    expect(span).toEqual({
      traceId: new Uint8Array(0),
      spanId: new Uint8Array(0),
      parentSpanId: new Uint8Array(0),
      name: '',
      startTimeUnixNano: 0n,
      endTimeUnixNano: 0n,
      attributes: [],
    });
    expect(decodeJsonExport('{}')).toEqual({ resourceSpans: [] });
  });

  it('reads int64 from strings and JSON integers, status from integers and enum names', () => {
    const span = firstSpan(
      decodeJsonExport(
        spanJson({
          startTimeUnixNano: 5,
          endTimeUnixNano: '18446744073709551615',
          status: { code: 'STATUS_CODE_ERROR' },
          attributes: [
            { key: 'i', value: { intValue: '-9223372036854775808' } },
            { key: 'd', value: { doubleValue: '-Infinity' } },
            { key: 'b', value: { bytesValue: 'AQL/' } },
          ],
        }),
      ),
    );
    expect(span.startTimeUnixNano).toBe(5n);
    expect(span.endTimeUnixNano).toBe(2n ** 64n - 1n);
    expect(span.statusCode).toBe(2);
    expect(span.attributes.map((a) => a.value)).toEqual([
      { kind: 'int', value: -(2n ** 63n) },
      { kind: 'double', value: Number.NEGATIVE_INFINITY },
      { kind: 'bytes', value: Uint8Array.from([1, 2, 255]) },
    ]);
    expect(firstSpan(decodeJsonExport(spanJson({ status: {} }))).statusCode).toBe(0);
    expect(firstSpan(decodeJsonExport(spanJson({ status: { code: 1 } }))).statusCode).toBe(1);
  });
  it('reads every status code enum name', () => {
    const code = (name: string) => firstSpan(decodeJsonExport(spanJson({ status: { code: name } }))).statusCode;
    expect([code('STATUS_CODE_UNSET'), code('STATUS_CODE_OK'), code('STATUS_CODE_ERROR')]).toEqual([0, 1, 2]);
  });
  it('reads an int64 attribute sent as a JSON number and "NaN" / "Infinity" doubles', () => {
    const span = firstSpan(
      decodeJsonExport(
        spanJson({
          attributes: [
            { key: 'n', value: { intValue: -42 } },
            { key: 'nan', value: { doubleValue: 'NaN' } },
            { key: 'inf', value: { doubleValue: 'Infinity' } },
          ],
        }),
      ),
    );
    expect(span.attributes.map((a) => a.value)).toEqual([
      { kind: 'int', value: -42n },
      { kind: 'double', value: Number.NaN },
      { kind: 'double', value: Number.POSITIVE_INFINITY },
    ]);
  });

  it('ignores unknown fields', () => {
    const span = firstSpan(decodeJsonExport(spanJson({ name: 'x', kind: 2, events: [{ bogus: true }], extra: {} })));
    expect(span.name).toBe('x');
  });

  it.each([
    ['not JSON', '{', /invalid JSON/],
    ['resourceSpans not an array', '{"resourceSpans":{}}', /^resourceSpans: expected array$/],
    ['name a number', spanJson({ name: 1 }), /^resourceSpans\[0\]\.scopeSpans\[0\]\.spans\[0\]\.name: expected string$/],
    ['odd-length hex', spanJson({ spanId: 'abc' }), /spans\[0\]\.spanId: expected even-length hex/],
    ['non-hex id', spanJson({ traceId: 'zz' }), /spans\[0\]\.traceId: expected even-length hex/],
    ['fractional time', spanJson({ startTimeUnixNano: 1.5 }), /startTimeUnixNano: expected integer/],
    ['unknown status name', spanJson({ status: { code: 'NOPE' } }), /status\.code: unknown status code/],
    [
      'bool attribute as string',
      spanJson({ attributes: [{ key: 'k', value: { boolValue: 'true' } }] }),
      /attributes\[0\]\.value\.boolValue: expected boolean/,
    ],
  ])('returns a DecodeError naming the path: %s', (_label, text, message) => {
    const result = decodeJsonExport(text);
    expect(result).toMatchObject({ type: 'decode' });
    expect((result as { message: string }).message).toMatch(message);
  });
});

describe('encodeJsonExport', () => {
  it('round-trips every value kind through decodeJsonExport', () => {
    const exported: DecodedExport = {
      resourceSpans: [
        {
          resourceAttributes: [{ key: 'service.name', value: { kind: 'string', value: 'shop' } }],
          scopeSpans: [
            {
              spans: [
                {
                  traceId: Uint8Array.from({ length: 16 }, (_, i) => i + 1),
                  spanId: Uint8Array.from({ length: 8 }, (_, i) => 0xf0 + i),
                  parentSpanId: new Uint8Array(0),
                  name: 'checkout',
                  startTimeUnixNano: 2n ** 64n - 2n,
                  endTimeUnixNano: 2n ** 64n - 1n,
                  statusCode: 0,
                  attributes: [
                    { key: 'b', value: { kind: 'bool', value: false } },
                    { key: 'i', value: { kind: 'int', value: 2n ** 63n - 1n } },
                    { key: 'nan', value: { kind: 'double', value: Number.NaN } },
                    { key: 'inf', value: { kind: 'double', value: Number.POSITIVE_INFINITY } },
                    { key: 'negzero', value: { kind: 'double', value: -0 } },
                    { key: 'bytes', value: { kind: 'bytes', value: Uint8Array.from([0, 251, 255]) } },
                    { key: 'empty', value: { kind: 'empty' } },
                    {
                      key: 'nested',
                      value: {
                        kind: 'array',
                        values: [
                          { kind: 'kvlist', values: [{ key: 'x', value: { kind: 'double', value: 1.5 } }] },
                          { kind: 'array', values: [] },
                        ],
                      },
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    const text = encodeJsonExport(exported);
    expect(text).toContain('"startTimeUnixNano":"18446744073709551614"');
    expect(text).toContain('"intValue":"9223372036854775807"');
    expect(decodeJsonExport(text)).toEqual(exported);
  });
});

describe('response bodies', () => {
  it('writes an empty object when nothing was rejected', () => {
    expect(encodeJsonResponse(0, '')).toBe('{}');
  });

  it('writes rejectedSpans as a decimal string', () => {
    expect(JSON.parse(encodeJsonResponse(3, 'bad span'))).toEqual({
      partialSuccess: { rejectedSpans: '3', errorMessage: 'bad span' },
    });
  });

  it('writes a google.rpc.Status', () => {
    expect(JSON.parse(encodeJsonStatus(3, 'bad body'))).toEqual({ code: 3, message: 'bad body' });
  });
});
