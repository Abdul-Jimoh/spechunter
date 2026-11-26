import * as fc from 'fast-check';
import type {
  DecodedAnyValue,
  DecodedExport,
  DecodedKeyValue,
  DecodedResourceSpans,
  DecodedScopeSpans,
  DecodedSpan,
} from '../../src/otlp/decoded.js';
import type { TraceSpan } from '../../src/evaluator/types.js';

type AttributeValue = string | number | boolean;

const TWO_53 = 2n ** 53n;
const NS_PER_MS = 1_000_000n;
// Year 2033 in Unix ms; keeps generated times in a realistic range.
const MAX_TIME_MS = 2_000_000_000_000;
const MAX_DURATION_MS = 600_000;
const MAX_UINT64 = 2n ** 64n - 1n;

// fast-check 4 may build records with a null prototype; ask for plain objects so values compare
// the same way as ones built by hand.
const plain = { noNullPrototype: true } as const;

/** Lowercase hex of the bytes. */
export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The double nearest to ns / 10^6, computed the way design.md section 2 specifies. */
export function nsToMs(ns: bigint): number {
  return Number(`${ns / NS_PER_MS}.${(ns % NS_PER_MS).toString().padStart(6, '0')}`);
}

function isAllZero(bytes: Uint8Array): boolean {
  return bytes.every((b) => b === 0);
}

const nonZeroBytesArb = (length: number): fc.Arbitrary<Uint8Array> =>
  fc.uint8Array({ minLength: length, maxLength: length }).filter((bytes) => !isAllZero(bytes));

export const traceIdBytesArb: fc.Arbitrary<Uint8Array> = nonZeroBytesArb(16);
export const spanIdBytesArb: fc.Arbitrary<Uint8Array> = nonZeroBytesArb(8);

// Keys a plain-object build would mishandle sit beside common OTel keys, and the small pool
// makes resource and span lists share keys often enough to exercise the override rule.
export const SPECIAL_KEYS = ['__proto__', 'constructor', 'toString', 'hasOwnProperty'] as const;
export const COMMON_KEYS = ['service.name', 'http.status_code', 'error', 'db.system'] as const;

export const attributeKeyArb: fc.Arbitrary<string> = fc.oneof(
  fc.constantFrom(...SPECIAL_KEYS, ...COMMON_KEYS),
  fc.string({ maxLength: 12 }),
);

// ---------------------------------------------------------------------------
// Valid TraceSpans
// ---------------------------------------------------------------------------

export interface TraceSpanArbOptions {
  /** Start and end times are whole milliseconds (Requirement 4.3). Default false: nanosecond precision. */
  wholeMs?: boolean;
  /** Every span carries a status (Requirements 3.19, 4.3). Default false: status may be absent. */
  statusSet?: boolean;
  /** Numeric attributes include integers outside the safe range. Default false: every integer is safe. */
  unsafeIntegers?: boolean;
}

const unsafeIntegerArb: fc.Arbitrary<number> = fc
  .tuple(
    fc.oneof(fc.bigInt({ min: TWO_53, max: TWO_53 + 16n }), fc.bigInt({ min: TWO_53, max: 2n ** 70n })),
    fc.boolean(),
  )
  .map(([magnitude, negative]) => Number(negative ? -magnitude : magnitude));

function attributeNumberArb(unsafeIntegers: boolean): fc.Arbitrary<number> {
  const doubles = fc
    .double({ noNaN: true, noDefaultInfinity: true })
    .filter((n) => unsafeIntegers || !Number.isInteger(n) || Number.isSafeInteger(n));
  const parts: fc.Arbitrary<number>[] = [
    fc.integer({ min: -1_000, max: 1_000 }),
    fc.maxSafeInteger(),
    fc.constantFrom(Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER),
    doubles,
  ];
  if (unsafeIntegers) parts.push(unsafeIntegerArb);
  return fc.oneof(...parts).filter((n) => !Object.is(n, -0));
}

export function attributeValueArb(options: TraceSpanArbOptions = {}): fc.Arbitrary<AttributeValue> {
  return fc.oneof(fc.string({ maxLength: 20 }), fc.boolean(), attributeNumberArb(options.unsafeIntegers ?? false));
}

/** Attributes as own properties, so a `__proto__` key is data rather than the prototype. */
export function attributesArb(options: TraceSpanArbOptions = {}): fc.Arbitrary<Record<string, AttributeValue>> {
  return fc
    .uniqueArray(fc.tuple(attributeKeyArb, attributeValueArb(options)), {
      maxLength: 6,
      selector: ([key]) => key,
    })
    .map((entries) => Object.fromEntries(entries));
}

/** Start and end in ns with end >= start >= 0, whole ms when asked. */
function timesNsArb(wholeMs: boolean): fc.Arbitrary<{ startNs: bigint; endNs: bigint }> {
  const subMs = wholeMs ? fc.constant(0) : fc.integer({ min: 0, max: 999_999 });
  return fc
    .record({
      startMs: fc.integer({ min: 0, max: MAX_TIME_MS }),
      startSub: subMs,
      durationMs: fc.integer({ min: 0, max: MAX_DURATION_MS }),
      durationSub: subMs,
    }, plain)
    .map(({ startMs, startSub, durationMs, durationSub }) => {
      const startNs = BigInt(startMs) * NS_PER_MS + BigInt(startSub);
      return { startNs, endNs: startNs + BigInt(durationMs) * NS_PER_MS + BigInt(durationSub) };
    });
}

const statusArb = fc.constantFrom('UNSET' as const, 'OK' as const, 'ERROR' as const);

/** A valid TraceSpan as defined in design.md "Correctness Properties". */
export function validTraceSpanArb(options: TraceSpanArbOptions = {}): fc.Arbitrary<TraceSpan> {
  return fc
    .record({
      traceId: traceIdBytesArb.map(toHex),
      spanId: spanIdBytesArb.map(toHex),
      parentSpanId: fc.option(spanIdBytesArb.map(toHex), { nil: undefined }),
      spanName: fc.string({ maxLength: 20 }),
      times: timesNsArb(options.wholeMs ?? false),
      attributes: attributesArb(options),
      status: options.statusSet ? statusArb : fc.option(statusArb, { nil: undefined }),
    }, plain)
    .map(({ traceId, spanId, parentSpanId, spanName, times, attributes, status }) => {
      const span: TraceSpan = {
        spanId,
        traceId,
        spanName,
        startTime: nsToMs(times.startNs),
        endTime: nsToMs(times.endNs),
        attributes,
      };
      // Absent keys, not undefined values, so spans compare equal to mapper output.
      if (parentSpanId !== undefined) span.parentSpanId = parentSpanId;
      if (status !== undefined) span.status = status;
      return span;
    });
}

export function validTraceSpansArb(options: TraceSpanArbOptions = {}): fc.Arbitrary<TraceSpan[]> {
  return fc.array(validTraceSpanArb(options), { maxLength: 10 });
}

// ---------------------------------------------------------------------------
// DecodedAnyValue
// ---------------------------------------------------------------------------

/** Ints clustered at the safe-range edges (±2^53 and ±(2^53 − 1)), plus small and full int64 values. */
export const decodedIntArb: fc.Arbitrary<bigint> = fc.oneof(
  fc.bigInt({ min: TWO_53 - 8n, max: TWO_53 + 8n }),
  fc.bigInt({ min: -TWO_53 - 8n, max: -TWO_53 + 8n }),
  fc.bigInt({ min: -1_000n, max: 1_000n }),
  fc.bigInt({ min: -(2n ** 63n), max: 2n ** 63n - 1n }),
);

/** Any double, including NaN, ±Infinity and -0. */
export const decodedDoubleArb: fc.Arbitrary<number> = fc.oneof(
  fc.double(),
  fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0, 0),
);

export interface DecodedAnyValueArbs {
  value: fc.Arbitrary<DecodedAnyValue>;
  keyValue: fc.Arbitrary<DecodedKeyValue>;
}

function decodedAnyValueArbs(maxDepth: number): DecodedAnyValueArbs {
  const tie = fc.letrec<{ value: DecodedAnyValue; keyValue: DecodedKeyValue }>((tie) => ({
    value: fc.oneof(
      { depthSize: 'small', maxDepth, withCrossShrink: true },
      fc.string({ maxLength: 20 }).map((value) => ({ kind: 'string' as const, value })),
      fc.boolean().map((value) => ({ kind: 'bool' as const, value })),
      decodedIntArb.map((value) => ({ kind: 'int' as const, value })),
      decodedDoubleArb.map((value) => ({ kind: 'double' as const, value })),
      fc.uint8Array({ maxLength: 16 }).map((value) => ({ kind: 'bytes' as const, value })),
      fc.constant({ kind: 'empty' as const }),
      fc.array(tie('value'), { maxLength: 4 }).map((values) => ({ kind: 'array' as const, values })),
      fc.array(tie('keyValue'), { maxLength: 4 }).map((values) => ({ kind: 'kvlist' as const, values })),
    ),
    keyValue: fc.record({ key: attributeKeyArb, value: tie('value') }, plain),
  }));
  return { value: tie.value, keyValue: tie.keyValue };
}

const defaultAnyValueArbs = decodedAnyValueArbs(3);

/** Every DecodedAnyValue kind, arrays and kvlists nested up to three levels. */
export const decodedAnyValueArb: fc.Arbitrary<DecodedAnyValue> = defaultAnyValueArbs.value;
export const decodedKeyValueArb: fc.Arbitrary<DecodedKeyValue> = defaultAnyValueArbs.keyValue;

/** An attribute list; keys may repeat within the list. */
export const decodedAttributesArb: fc.Arbitrary<DecodedKeyValue[]> = fc.array(decodedKeyValueArb, { maxLength: 6 });

// ---------------------------------------------------------------------------
// DecodedExport
// ---------------------------------------------------------------------------

/** Status codes: absent, the three defined ones, and unknown ones (negative or above 2). */
export const statusCodeArb: fc.Arbitrary<number | undefined> = fc.oneof(
  fc.constant(undefined),
  fc.constantFrom(0, 1, 2),
  fc.integer({ min: -5, max: 100 }),
);

const nsArb: fc.Arbitrary<bigint> = fc.oneof(
  fc.bigInt({ min: 0n, max: BigInt(MAX_TIME_MS) }).map((ms) => ms * NS_PER_MS),
  fc.bigInt({ min: 0n, max: BigInt(MAX_TIME_MS) * NS_PER_MS }),
  fc.bigInt({ min: 0n, max: MAX_UINT64 }),
);

const orderedTimesArb: fc.Arbitrary<{ startTimeUnixNano: bigint; endTimeUnixNano: bigint }> = fc
  .tuple(nsArb, nsArb)
  .map(([a, b]) => (a <= b ? { startTimeUnixNano: a, endTimeUnixNano: b } : { startTimeUnixNano: b, endTimeUnixNano: a }));

// Lengths on both sides of 8 and 16 bytes, so each id rule's boundary is hit from either side.
const BAD_ID_LENGTHS = [0, 7, 8, 9, 15, 16, 17] as const;

/** Ids of the right length and non-zero, of other lengths, or all zero at the right length. */
function anyIdBytesArb(length: 8 | 16): fc.Arbitrary<Uint8Array> {
  return fc.oneof(
    { arbitrary: nonZeroBytesArb(length), weight: 3 },
    {
      arbitrary: fc
        .constantFrom(...BAD_ID_LENGTHS)
        .chain((n) => fc.uint8Array({ minLength: n, maxLength: n })),
      weight: 2,
    },
    { arbitrary: fc.constant(new Uint8Array(length)), weight: 1 },
  );
}

/** Independent start and end times: end before, equal to, or after start. */
const anyTimesArb: fc.Arbitrary<{ startTimeUnixNano: bigint; endTimeUnixNano: bigint }> = fc.oneof(
  orderedTimesArb,
  orderedTimesArb.map(({ startTimeUnixNano, endTimeUnixNano }) => ({
    startTimeUnixNano: endTimeUnixNano,
    endTimeUnixNano: startTimeUnixNano,
  })),
  nsArb.map((t) => ({ startTimeUnixNano: t, endTimeUnixNano: t })),
  nsArb.filter((t) => t > 0n).map((t) => ({ startTimeUnixNano: t, endTimeUnixNano: t - 1n })),
);

export interface DecodedExportArbOptions {
  /**
   * Ids may have lengths 0, 7, 8, 9, 15, 16 or 17 bytes or be all zero, and end times may precede
   * start times (Property 5). Default false: every span is valid (Properties 3 and 4).
   */
  invalid?: boolean;
}

export function decodedSpanArb(options: DecodedExportArbOptions = {}): fc.Arbitrary<DecodedSpan> {
  const invalid = options.invalid ?? false;
  return fc
    .record({
      traceId: invalid ? anyIdBytesArb(16) : traceIdBytesArb,
      spanId: invalid ? anyIdBytesArb(8) : spanIdBytesArb,
      parentSpanId: fc.oneof(fc.constant(new Uint8Array(0)), spanIdBytesArb),
      name: fc.string({ maxLength: 20 }),
      times: invalid ? anyTimesArb : orderedTimesArb,
      attributes: decodedAttributesArb,
      statusCode: statusCodeArb,
    }, plain)
    .map(({ times, statusCode, ...rest }) => {
      const span: DecodedSpan = { ...rest, ...times };
      if (statusCode !== undefined) span.statusCode = statusCode;
      return span;
    });
}

export function decodedExportArb(options: DecodedExportArbOptions = {}): fc.Arbitrary<DecodedExport> {
  const scopeSpans: fc.Arbitrary<DecodedScopeSpans> = fc
    .array(decodedSpanArb(options), { maxLength: 5 })
    .map((spans) => ({ spans }));
  const resourceSpans: fc.Arbitrary<DecodedResourceSpans> = fc.record({
    resourceAttributes: decodedAttributesArb,
    scopeSpans: fc.array(scopeSpans, { maxLength: 3 }),
  }, plain);
  return fc.array(resourceSpans, { maxLength: 3 }).map((list) => ({ resourceSpans: list }));
}
