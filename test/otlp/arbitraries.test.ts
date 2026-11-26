import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { DecodedAnyValue, DecodedExport, DecodedSpan } from '../../src/otlp/decoded.js';
import type { TraceSpan } from '../../src/evaluator/types.js';
import {
  decodedAnyValueArb,
  decodedExportArb,
  nsToMs,
  toHex,
  validTraceSpanArb,
  type TraceSpanArbOptions,
} from './arbitraries.js';

const sample = <T>(arb: fc.Arbitrary<T>, numRuns = 500): T[] => fc.sample(arb, { seed: 42, numRuns });

function spansOf(exp: DecodedExport): DecodedSpan[] {
  return exp.resourceSpans.flatMap((r) => r.scopeSpans.flatMap((s) => s.spans));
}

function kindsOf(value: DecodedAnyValue, into: Set<string>): Set<string> {
  into.add(value.kind);
  if (value.kind === 'array') value.values.forEach((v) => kindsOf(v, into));
  if (value.kind === 'kvlist') value.values.forEach((kv) => kindsOf(kv.value, into));
  return into;
}

function assertValidSpan(span: TraceSpan, options: TraceSpanArbOptions): void {
  expect(span.traceId).toMatch(/^[0-9a-f]{32}$/);
  expect(span.traceId).not.toMatch(/^0+$/);
  expect(span.spanId).toMatch(/^[0-9a-f]{16}$/);
  expect(span.spanId).not.toMatch(/^0+$/);
  if ('parentSpanId' in span) expect(span.parentSpanId).toMatch(/^[0-9a-f]{16}$/);
  if ('status' in span) expect(['UNSET', 'OK', 'ERROR']).toContain(span.status);
  if (options.statusSet) expect(span.status).toBeDefined();
  expect(span.startTime).toBeGreaterThanOrEqual(0);
  expect(span.endTime).toBeGreaterThanOrEqual(span.startTime);
  if (options.wholeMs) {
    expect(Number.isInteger(span.startTime)).toBe(true);
    expect(Number.isInteger(span.endTime)).toBe(true);
  }
  expect(Object.getPrototypeOf(span.attributes)).toBe(Object.prototype);
  for (const value of Object.values(span.attributes)) {
    if (typeof value !== 'number') continue;
    expect(Number.isFinite(value)).toBe(true);
    expect(Object.is(value, -0)).toBe(false);
    if (!options.unsafeIntegers && Number.isInteger(value)) expect(Number.isSafeInteger(value)).toBe(true);
  }
}

describe('OTLP test arbitraries', () => {
  it('nsToMs and toHex follow the mapping formulas', () => {
    expect(nsToMs(1_544_712_660_000_000_000n)).toBe(1_544_712_660_000);
    expect(nsToMs(1_500_000n)).toBe(1.5);
    expect(nsToMs(1n)).toBe(0.000001);
    expect(toHex(new Uint8Array([0, 15, 255]))).toBe('000fff');
  });

  const optionSets: TraceSpanArbOptions[] = [
    {},
    { wholeMs: true, statusSet: true },
    { unsafeIntegers: true },
    { wholeMs: true, statusSet: true, unsafeIntegers: true },
  ];
  for (const options of optionSets) {
    it(`valid TraceSpans meet the design definition with ${JSON.stringify(options)}`, () => {
      fc.assert(fc.property(validTraceSpanArb(options), (span) => assertValidSpan(span, options)), { numRuns: 200 });
    });
  }

  it('generates __proto__ as an own attribute key, fractional times and unsafe integers', () => {
    const spans = sample(validTraceSpanArb({ unsafeIntegers: true }), 1000);
    expect(spans.some((s) => Object.prototype.hasOwnProperty.call(s.attributes, '__proto__'))).toBe(true);
    expect(spans.some((s) => !Number.isInteger(s.startTime))).toBe(true);
    expect(spans.some((s) => s.status === undefined)).toBe(true);
    expect(
      spans.some((s) =>
        Object.values(s.attributes).some((v) => typeof v === 'number' && Number.isInteger(v) && !Number.isSafeInteger(v)),
      ),
    ).toBe(true);
  });

  it('DecodedAnyValue covers every kind and ints on both sides of ±2^53', () => {
    const values = sample(decodedAnyValueArb, 1000);
    const kinds = new Set<string>();
    values.forEach((v) => kindsOf(v, kinds));
    expect([...kinds].sort()).toEqual(['array', 'bool', 'bytes', 'double', 'empty', 'int', 'kvlist', 'string']);
    const ints = values.flatMap((v) => (v.kind === 'int' ? [v.value] : []));
    const max = BigInt(Number.MAX_SAFE_INTEGER);
    expect(ints.some((n) => n > max)).toBe(true);
    expect(ints.some((n) => n < -max)).toBe(true);
    expect(ints.some((n) => n <= max && n > max - 16n)).toBe(true);
  });

  it('valid DecodedExports hold only valid spans', () => {
    fc.assert(
      fc.property(decodedExportArb(), (exp) => {
        for (const span of spansOf(exp)) {
          expect(span.traceId.length).toBe(16);
          expect(span.traceId.some((b) => b !== 0)).toBe(true);
          expect(span.spanId.length).toBe(8);
          expect(span.spanId.some((b) => b !== 0)).toBe(true);
          expect([0, 8]).toContain(span.parentSpanId.length);
          expect(span.endTimeUnixNano >= span.startTimeUnixNano).toBe(true);
          expect(span.startTimeUnixNano >= 0n).toBe(true);
        }
      }),
      { numRuns: 200 },
    );
  });

  it('the invalid DecodedExport variant produces every kind of bad span and valid ones', () => {
    const spans = sample(decodedExportArb({ invalid: true }), 500).flatMap(spansOf);
    const traceLengths = new Set(spans.map((s) => s.traceId.length));
    const spanLengths = new Set(spans.map((s) => s.spanId.length));
    for (const n of [0, 15, 16, 17]) expect(traceLengths.has(n)).toBe(true);
    for (const n of [0, 7, 8, 9]) expect(spanLengths.has(n)).toBe(true);
    expect(spans.some((s) => s.traceId.length === 16 && s.traceId.every((b) => b === 0))).toBe(true);
    expect(spans.some((s) => s.spanId.length === 8 && s.spanId.every((b) => b === 0))).toBe(true);
    expect(spans.some((s) => s.endTimeUnixNano < s.startTimeUnixNano)).toBe(true);
    expect(spans.some((s) => s.endTimeUnixNano === s.startTimeUnixNano)).toBe(true);
    expect(
      spans.some(
        (s) =>
          s.traceId.length === 16 &&
          s.traceId.some((b) => b !== 0) &&
          s.spanId.length === 8 &&
          s.spanId.some((b) => b !== 0) &&
          s.endTimeUnixNano >= s.startTimeUnixNano,
      ),
    ).toBe(true);
  });
});
