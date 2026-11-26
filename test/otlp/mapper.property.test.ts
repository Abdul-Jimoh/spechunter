import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { mapExport } from '../../src/otlp/mapper.js';
import type { DecodedAnyValue, DecodedExport, DecodedKeyValue, DecodedSpan } from '../../src/otlp/decoded.js';
import { decodedAttributesArb, decodedExportArb, decodedSpanArb } from './arbitraries.js';

function flattenSpans(req: DecodedExport): DecodedSpan[] {
  return req.resourceSpans.flatMap((rs) => rs.scopeSpans.flatMap((ss) => ss.spans));
}

// Independent of the mapper's helpers: Node's hex codec, and a decimal-exponent literal that
// Number() rounds correctly (uint64 nanoseconds have at most 20 significant digits).
const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');
const expectedMs = (ns: bigint): number => Number(`${ns}e-6`);
const expectedStatus = (code: number | undefined): 'UNSET' | 'OK' | 'ERROR' =>
  code === 1 ? 'OK' : code === 2 ? 'ERROR' : 'UNSET';

type Expected =
  | { kind: 'exact'; value: string | number | boolean }
  | { kind: 'json'; plain: unknown }
  | { kind: 'bytes'; bytes: Uint8Array };

const isSafe = (v: bigint): boolean =>
  v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER);

// The plain form as JSON.parse would return it: JSON text has no -0, and kvlist keys such as
// __proto__ are own properties.
function plainForm(value: DecodedAnyValue): unknown {
  switch (value.kind) {
    case 'string':
    case 'bool':
      return value.value;
    case 'double':
      if (Number.isNaN(value.value)) return 'NaN';
      if (value.value === Infinity) return 'Infinity';
      if (value.value === -Infinity) return '-Infinity';
      return value.value === 0 ? 0 : value.value;
    case 'int':
      return isSafe(value.value) ? Number(value.value) : value.value.toString();
    case 'bytes':
      return Buffer.from(value.value).toString('base64');
    case 'empty':
      return null;
    case 'array':
      return value.values.map(plainForm);
    case 'kvlist': {
      const obj: Record<string, unknown> = {};
      for (const { key, value: v } of value.values) {
        Object.defineProperty(obj, key, { value: plainForm(v), enumerable: true, writable: true, configurable: true });
      }
      return obj;
    }
  }
}

function expectedFor(value: DecodedAnyValue): Expected | undefined {
  switch (value.kind) {
    case 'string':
    case 'bool':
      return { kind: 'exact', value: value.value };
    case 'double':
      return { kind: 'exact', value: Object.is(value.value, -0) ? 0 : value.value };
    case 'int':
      return { kind: 'exact', value: isSafe(value.value) ? Number(value.value) : value.value.toString() };
    case 'bytes':
      return { kind: 'bytes', bytes: value.value };
    case 'array':
    case 'kvlist':
      return { kind: 'json', plain: plainForm(value) };
    case 'empty':
      return undefined;
  }
}

// Resource list first, then span list; later entries replace earlier ones and empty values add nothing.
function expectedAttributes(resource: DecodedKeyValue[], span: DecodedKeyValue[]): Map<string, Expected> {
  const out = new Map<string, Expected>();
  for (const { key, value } of [...resource, ...span]) {
    const e = expectedFor(value);
    if (e !== undefined) out.set(key, e);
  }
  return out;
}

describe('Span_Mapper properties', () => {
  // Feature: telemetry-hunt, Property 3: Span fields follow the mapping rules
  // **Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.18**
  it('Property 3: Span fields follow the mapping rules', () => {
    fc.assert(
      fc.property(decodedExportArb(), (req) => {
        const input = flattenSpans(req);
        const result = mapExport(req);

        expect(result.rejected).toBe(0);
        expect(result.spans).toHaveLength(input.length);

        result.spans.forEach((out, i) => {
          const span = input[i]!;
          expect(out.traceId).toBe(hex(span.traceId));
          expect(out.spanId).toBe(hex(span.spanId));
          expect(out.spanName).toBe(span.name);
          expect(out.startTime).toBe(expectedMs(span.startTimeUnixNano));
          expect(out.endTime).toBe(expectedMs(span.endTimeUnixNano));
          if (span.parentSpanId.length > 0) {
            expect(out.parentSpanId).toBe(hex(span.parentSpanId));
          } else {
            expect('parentSpanId' in out).toBe(false);
          }
          expect(out.status).toBe(expectedStatus(span.statusCode));
        });

        expect(mapExport(req)).toEqual(result);
      }),
      { numRuns: 200 },
    );
  });

  // Feature: telemetry-hunt, Property 4: Attributes follow the mapping rules
  // **Validates: Requirements 3.9, 3.10, 3.11, 3.12, 3.13, 3.14**
  it('Property 4: Attributes follow the mapping rules', () => {
    fc.assert(
      fc.property(decodedAttributesArb, decodedSpanArb(), (resourceAttributes, span) => {
        const req: DecodedExport = { resourceSpans: [{ resourceAttributes, scopeSpans: [{ spans: [span] }] }] };
        const result = mapExport(req);
        expect(result.spans).toHaveLength(1);
        const attrs = result.spans[0]!.attributes;
        const expected = expectedAttributes(resourceAttributes, span.attributes);

        expect(Object.keys(attrs).sort()).toEqual([...expected.keys()].sort());
        for (const [key, e] of expected) {
          expect(Object.hasOwn(attrs, key)).toBe(true);
          const actual = attrs[key];
          if (e.kind === 'exact') {
            expect(Object.is(actual, e.value), `key ${JSON.stringify(key)}: ${String(actual)} vs ${String(e.value)}`).toBe(true);
          } else if (e.kind === 'json') {
            expect(typeof actual).toBe('string');
            expect(JSON.parse(actual as string)).toEqual(e.plain);
          } else {
            expect(typeof actual).toBe('string');
            expect(new Uint8Array(Buffer.from(actual as string, 'base64'))).toEqual(e.bytes);
            expect(actual).toBe(Buffer.from(e.bytes).toString('base64'));
          }
        }
      }),
      { numRuns: 200 },
    );
  });

  // Feature: telemetry-hunt, Property 5: Rejected spans are exactly the invalid ones
  // **Validates: Requirements 3.15, 3.16, 3.17, 1.4**
  it('Property 5: Rejected spans are exactly the invalid ones', () => {
    const validId = (bytes: Uint8Array, length: number): boolean =>
      bytes.length === length && bytes.some((b) => b !== 0);
    const isValid = (span: DecodedSpan): boolean =>
      validId(span.traceId, 16) && validId(span.spanId, 8) && span.endTimeUnixNano >= span.startTimeUnixNano;
    fc.assert(
      fc.property(decodedExportArb({ invalid: true }), (req) => {
        const located = req.resourceSpans.flatMap((rs, i) =>
          rs.scopeSpans.flatMap((ss, j) => ss.spans.map((span, k) => ({ span, path: `resourceSpans[${i}].scopeSpans[${j}].spans[${k}]` }))),
        );
        const kept = located.filter(({ span }) => isValid(span)).map(({ span }) => span);
        const invalid = located.filter(({ span }) => !isValid(span));
        const result = mapExport(req);
        expect(result.rejected).toBe(invalid.length);
        expect(result.spans).toHaveLength(kept.length);
        result.spans.forEach((out, n) => {
          const span = kept[n]!;
          expect(out.traceId).toBe(hex(span.traceId));
          expect(out.spanId).toBe(hex(span.spanId));
          expect(out.spanName).toBe(span.name);
          expect(out.startTime).toBe(expectedMs(span.startTimeUnixNano));
          expect(out.endTime).toBe(expectedMs(span.endTimeUnixNano));
        });
        if (invalid.length > 0) {
          expect(result.firstRejection?.startsWith(`${invalid[0]!.path}: `)).toBe(true);
        } else {
          expect('firstRejection' in result).toBe(false);
        }
      }),
      { numRuns: 200 },
    );
  });
});
