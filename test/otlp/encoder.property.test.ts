import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { encodeSpans, toDecodedExport, type OtlpEncoding } from '../../src/otlp/encoder.js';
import { decodeJsonExport } from '../../src/otlp/json.js';
import { decodeProtobufExport } from '../../src/otlp/protobuf.js';
import { mapExport } from '../../src/otlp/mapper.js';
import type { DecodedExport, DecodeError } from '../../src/otlp/decoded.js';
import type { TraceSpan } from '../../src/evaluator/types.js';
import { attributeValueArb, validTraceSpanArb, validTraceSpansArb } from './arbitraries.js';

const encodingArb = fc.constantFrom<OtlpEncoding>('json', 'protobuf');

function decode(body: string | Uint8Array): DecodedExport | DecodeError {
  return typeof body === 'string' ? decodeJsonExport(body) : decodeProtobufExport(body);
}

describe('OTLP encoder properties', () => {
  // Feature: telemetry-hunt, Property 1: OTLP encoding round trip
  // **Validates: Requirements 4.1, 4.2, 4.3**
  describe('Property 1: OTLP encoding round trip', () => {
    it('mapExport(decode(encodeSpans(spans, encoding))) returns the spans unchanged', () => {
      fc.assert(
        fc.property(validTraceSpansArb({ wholeMs: true, statusSet: true }), encodingArb, (spans, encoding) => {
          const body = encodeSpans(spans, encoding);
          expect(typeof body).toBe(encoding === 'json' ? 'string' : 'object');
          const decoded = decode(body);
          if ('type' in decoded) throw new Error(`decode failed: ${decoded.message}`);
          const result = mapExport(decoded);
          expect(result.rejected).toBe(0);
          expect(result.firstRejection).toBeUndefined();
          expect(result.spans).toStrictEqual(spans);
        }),
        { numRuns: 200 },
      );
    });

    it('toDecodedExport picks the value kind from the attribute type', () => {
      fc.assert(
        fc.property(
          validTraceSpanArb({ wholeMs: true, statusSet: true }),
          fc.string({ maxLength: 10 }),
          attributeValueArb({ unsafeIntegers: true }),
          (base, key, value) => {
            const span: TraceSpan = { ...base, attributes: { [key]: value } };
            const [attribute] = toDecodedExport([span]).resourceSpans[0].scopeSpans[0].spans[0].attributes;
            expect(attribute.key).toBe(key);
            const expectedKind =
              typeof value === 'string'
                ? 'string'
                : typeof value === 'boolean'
                  ? 'bool'
                  : Number.isSafeInteger(value)
                    ? 'int'
                    : 'double';
            expect(attribute.value.kind).toBe(expectedKind);
            if (attribute.value.kind === 'int') expect(attribute.value.value).toBe(BigInt(value as number));
            else expect((attribute.value as { value: unknown }).value).toBe(value);
          },
        ),
        { numRuns: 200 },
      );
    });
  });

  // Feature: telemetry-hunt, Property 2: JSON and protobuf give the same spans
  // **Validates: Requirements 3.19, 1.1, 1.2**
  describe('Property 2: JSON and protobuf give the same spans', () => {
    it('decoding and mapping both encodings gives equal MapResults', () => {
      fc.assert(
        fc.property(validTraceSpansArb({ wholeMs: false, unsafeIntegers: true }), (spans) => {
          const fromJson = decode(encodeSpans(spans, 'json'));
          const fromProtobuf = decode(encodeSpans(spans, 'protobuf'));
          if ('type' in fromJson) throw new Error(`JSON decode failed: ${fromJson.message}`);
          if ('type' in fromProtobuf) throw new Error(`protobuf decode failed: ${fromProtobuf.message}`);
          expect(mapExport(fromJson)).toStrictEqual(mapExport(fromProtobuf));
        }),
        { numRuns: 200 },
      );
    });
  });
});
