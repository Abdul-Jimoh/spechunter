import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import type {
  BindingView,
  CheckDetail,
  CheckItem,
  SpanView,
  TelemetryString,
  TelemetryValue,
  ThresholdView,
  ViolationDetail,
} from '../../src/api/types.js';
import { buildViolationReport, type AreaResult } from '../../src/bugfix/report.js';
import { renderBugfixSpec } from '../../src/bugfix/writer.js';
import { errorConditionRuleArb } from '../evaluator/arbitraries.js';

// Feature: bugfix-and-mcp, Property 15: Rendering is deterministic
// **Validates: Requirements 10.7**

const textArb = fc.oneof(fc.string({ maxLength: 30 }), fc.string({ unit: 'grapheme', maxLength: 30 }));

// Long strings cross the Value_Cap, so both forms of TelemetryString reach the writer.
const telemetryStringArb: fc.Arbitrary<TelemetryString> = fc.oneof(
  textArb,
  fc.string({ minLength: 1000, maxLength: 1200 }),
  fc.record({ truncated: fc.constant(true as const), value: textArb, originalLength: fc.nat({ max: 5000 }) }),
);
const telemetryValueArb: fc.Arbitrary<TelemetryValue> = fc.oneof(
  telemetryStringArb,
  fc.integer(),
  // The span mapper turns NaN and ±Infinity into strings (src/otlp/mapper.ts), so a stored span never holds them.
  fc.double({ noNaN: true, noDefaultInfinity: true }),
  fc.boolean(),
);

const timeArb = fc.integer({ min: 0, max: Date.UTC(2100, 0, 1) });
const attrKeyArb = fc.constantFrom('error', 'status_code', 'order.id', 'db.system', 'shop.region', '__proto__');

const spanArb: fc.Arbitrary<SpanView> = fc
  .record(
    {
      traceId: telemetryStringArb,
      spanId: telemetryStringArb,
      parentSpanId: telemetryStringArb,
      spanName: telemetryStringArb,
      startTime: timeArb,
      durationMs: fc.nat({ max: 600_000 }),
      status: fc.constantFrom<TelemetryString>('OK', 'ERROR', 'UNSET'),
      attributes: fc.array(fc.record({ key: fc.oneof(attrKeyArb, telemetryStringArb), value: telemetryValueArb }), {
        maxLength: 4,
      }),
    },
    { requiredKeys: ['traceId', 'spanId', 'spanName', 'startTime', 'durationMs', 'status', 'attributes'] },
  )
  .map(({ durationMs, ...rest }) => ({ ...rest, endTime: rest.startTime + durationMs, durationMs }));

const bindingArb: fc.Arbitrary<BindingView> = fc.record(
  {
    role: fc.constantFrom<BindingView['role']>('span', 'trigger', 'response'),
    spanName: textArb,
    attributes: fc.array(
      fc.record({ key: attrKeyArb, value: fc.oneof(textArb, fc.integer()) }, { requiredKeys: ['key'] }),
      { maxLength: 2 },
    ),
    errorCondition: errorConditionRuleArb,
    correlationAttribute: attrKeyArb,
  },
  { requiredKeys: ['role', 'spanName', 'attributes'] },
);

const shapeArb = fc.constantFrom<CheckDetail['shape']>('latency', 'error-rate', 'sequence');

function thresholdArb(shape: CheckDetail['shape']): fc.Arbitrary<ThresholdView> {
  switch (shape) {
    case 'latency':
      return fc.record({ shape: fc.constant('latency' as const), maxMs: fc.integer({ min: 1, max: 600_000 }), text: textArb });
    case 'error-rate':
      return fc.record({
        shape: fc.constant('error-rate' as const),
        ceilingPercent: fc.double({ min: 0.01, max: 100, noNaN: true }),
        windowMs: fc.integer({ min: 1, max: 3_600_000 }),
        minRequestCount: fc.nat({ max: 100 }),
        text: textArb,
      });
    case 'sequence':
      return fc.record(
        {
          shape: fc.constant('sequence' as const),
          windowMs: fc.integer({ min: 1, max: 3_600_000 }),
          correlationAttribute: attrKeyArb,
          text: textArb,
        },
        { requiredKeys: ['shape', 'windowMs', 'text'] },
      );
  }
}

// Real EARS statements make the writer take the parsed path; arbitrary text takes the unparsed one.
const requirementTextArb = fc.oneof(
  fc.constantFrom(
    'WHEN a shopper opens the product page, THE system SHALL respond within 2 seconds',
    'THE payment gateway SHALL keep the failure rate of payment gateway calls below 5% over any 30-second window',
    'WHEN an order is placed, THE system SHALL send a confirmation email within 30 seconds',
    'IF the cart is empty, THE system SHALL respond within 500 ms',
    'THE system SHALL respond within 1 second',
  ),
  textArb,
);

const reasonArb: fc.Arbitrary<TelemetryString> = fc.oneof(
  fc.constantFrom(
    'span took 900 ms',
    '7 of 20 failed (35%)',
    'no response within 30 seconds for 3 triggers',
  ),
  telemetryStringArb,
);

const criterionArb = fc.stringMatching(/^[1-9]\.[1-9]$/);
const specNameArb = fc.oneof(fc.stringMatching(/^[a-z][a-z-]{0,12}$/), textArb);

const checkArb: fc.Arbitrary<CheckDetail> = shapeArb.chain((shape) =>
  fc.record(
    {
      checkId: fc.stringMatching(/^req-[0-9]{1,3}$/),
      shape: fc.constant(shape),
      specName: specNameArb,
      specPath: textArb,
      criterion: criterionArb,
      requirementText: requirementTextArb,
      held: fc.boolean(),
      threshold: thresholdArb(shape),
      bindings: fc.array(bindingArb, { minLength: 1, maxLength: 3 }),
      lineNumber: fc.integer({ min: 1, max: 500 }),
    },
    { requiredKeys: ['checkId', 'shape', 'requirementText', 'held', 'threshold', 'bindings'] },
  ),
);

const areaArb: fc.Arbitrary<AreaResult> = fc.oneof(
  fc.record({ kind: fc.constant('no-repo-dir' as const), terms: fc.array(textArb, { maxLength: 4 }) }),
  fc.record({
    kind: fc.constant('searched' as const),
    terms: fc.array(textArb, { maxLength: 4 }),
    files: fc.array(
      fc.record({
        path: textArb,
        matches: fc.array(fc.record({ line: fc.integer({ min: 1, max: 9999 }), term: textArb }), { maxLength: 3 }),
      }),
      { maxLength: 4 },
    ),
    stoppedAtLimit: fc.boolean(),
  }),
);

const scenarioArb = fc
  .record({
    check: checkArb,
    violationId: fc.integer({ min: 1, max: 1_000_000 }),
    openedAt: timeArb,
    closedAt: fc.option(timeArb, { nil: undefined }),
    reason: reasonArb,
    spans: fc.array(spanArb, { maxLength: 30 }),
    extraSpanTotal: fc.nat({ max: 200 }),
    evidenceTraceIds: fc.array(telemetryStringArb, { maxLength: 5 }),
    missingSpanKeys: fc.array(fc.record({ traceId: telemetryStringArb, spanId: telemetryStringArb }), { maxLength: 4 }),
    others: fc.uniqueArray(
      fc.record(
        {
          checkId: fc.stringMatching(/^req-[0-9]{1,3}$/),
          shape: shapeArb,
          criterion: criterionArb,
          requirementText: requirementTextArb,
          status: fc.constantFrom<CheckItem['status']>('pass', 'violation', 'none'),
        },
        { requiredKeys: ['checkId', 'shape', 'requirementText', 'status'] },
      ),
      { selector: (item) => item.checkId, maxLength: 5 },
    ),
    area: areaArb,
  })
  .map((s) => {
    const detail: ViolationDetail = {
      violation: {
        violationId: s.violationId,
        checkId: s.check.checkId,
        ...(s.check.specName !== undefined && { specName: s.check.specName }),
        ...(s.check.criterion !== undefined && { criterion: s.check.criterion }),
        openedAt: s.openedAt,
        ...(s.closedAt !== undefined && { closedAt: s.closedAt }),
        reason: s.reason,
        evidenceTraceCount: s.evidenceTraceIds.length,
        evidenceSpanCount: s.spans.length + s.missingSpanKeys.length,
      },
      check: s.check,
      evidenceTraceIds: s.evidenceTraceIds,
      evidenceSpans: s.spans,
      evidenceSpanTotal: s.spans.length + s.extraSpanTotal,
      missingSpanKeys: s.missingSpanKeys,
    };
    const specChecks: CheckItem[] = s.others.map((o) => ({
      ...o,
      ...(s.check.specName !== undefined && { specName: s.check.specName }),
    }));
    return { detail, specChecks, area: s.area };
  });

/** A deep copy with every object's keys inserted in reverse order; array order is meaning, so it is kept. */
function reordered<T>(value: T): T {
  if (Array.isArray(value)) return value.map(reordered) as T;
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value).reverse()) {
      Object.defineProperty(out, key, { value: reordered(v), enumerable: true, writable: true, configurable: true });
    }
    return out as T;
  }
  return value;
}

// This property failed twice in full runs without a recorded counterexample, so a failure is written to the
// git-ignored var/pbt-failures/ for replay with `{ seed, path }`.
const FAILURE_DIR = fileURLToPath(new URL('../../var/pbt-failures/', import.meta.url));

/** Keeps values JSON cannot hold (undefined, -0, NaN, infinities, bigint, functions, symbols) visible. */
function safeReplacer(this: unknown, _key: string, value: unknown): unknown {
  if (value === undefined) return { $undefined: true };
  if (typeof value === 'number' && (!Number.isFinite(value) || Object.is(value, -0))) {
    return { $number: Object.is(value, -0) ? '-0' : String(value) };
  }
  if (typeof value === 'bigint') return { $bigint: value.toString() };
  if (typeof value === 'function' || typeof value === 'symbol') return { $type: typeof value, text: String(value) };
  return value;
}

function recordFailure<Ts>(name: string, details: fc.RunDetails<Ts>): string {
  mkdirSync(FAILURE_DIR, { recursive: true });
  const file = `${FAILURE_DIR}determinism-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  const error = details.errorInstance;
  const record = {
    test: name,
    seed: details.seed,
    path: details.counterexamplePath,
    numRuns: details.numRuns,
    error: error instanceof Error ? { message: error.message, stack: error.stack } : String(error),
    counterexample: details.counterexample,
  };
  writeFileSync(file, `${JSON.stringify(record, safeReplacer, 2)}\n`);
  return file;
}

describe('Property 15: Rendering is deterministic', () => {
  it('renders byte-identical files and folder twice, and from a key-reordered deep copy', () => {
    const details = fc.check(
      fc.property(scenarioArb, ({ detail, specChecks, area }) => {
        const report = buildViolationReport(detail, specChecks, area);
        const first = renderBugfixSpec(report);
        const second = renderBugfixSpec(report);
        const copy = reordered(report);
        expect(Object.keys(copy)).toEqual(Object.keys(report).reverse());
        const fromCopy = renderBugfixSpec(copy);
        const fromRebuilt = renderBugfixSpec(
          buildViolationReport(reordered(detail), reordered(specChecks), reordered(area)),
        );

        expect(first.files.map((f) => f.name)).toEqual(['bugfix.md', '.config.kiro']);
        for (const other of [second, fromCopy, fromRebuilt]) {
          expect(other.folder).toBe(first.folder);
          expect(other.files.length).toBe(first.files.length);
          other.files.forEach((file, i) => {
            const expected = first.files[i]!;
            expect(file.name).toBe(expected.name);
            expect(Buffer.from(file.content, 'utf8').equals(Buffer.from(expected.content, 'utf8'))).toBe(true);
          });
        }
      }),
      { numRuns: 200 },
    );
    if (details.failed) {
      const file = recordFailure('Property 15: Rendering is deterministic', details);
      expect.fail(
        `Property 15 failed: seed ${details.seed}, path ${JSON.stringify(details.counterexamplePath)}, ` +
          `counterexample written to ${file}\n${fc.defaultReportMessage(details) ?? ''}`,
      );
    }
  });

  // Regression: the shrunk counterexample of seed 626679149 had a span attribute holding the number Infinity, which
  // the generator made but the span mapper never stores. Rendered with the values a stored span can hold instead.
  it('renders the recorded counterexample deterministically with the values the span mapper stores', () => {
    for (const value of ['Infinity', '-Infinity', 'NaN', Number.MAX_VALUE, -Number.MAX_VALUE, -0]) {
      const detail: ViolationDetail = {
        violation: {
          violationId: 1,
          checkId: 'req-0',
          openedAt: 0,
          reason: ' '.repeat(1000),
          evidenceTraceCount: 0,
          evidenceSpanCount: 1,
        },
        check: {
          checkId: 'req-0',
          shape: 'latency',
          requirementText: 'WHEN a shopper opens the product page, THE system SHALL respond within 2 seconds',
          held: false,
          threshold: { shape: 'latency', maxMs: 1, text: '' },
          bindings: [{ role: 'span', spanName: '', attributes: [], errorCondition: { attribute: 'status_code', gte: 0 } }],
        },
        evidenceTraceIds: [],
        evidenceSpans: [
          {
            traceId: '',
            spanId: { truncated: true, value: '', originalLength: 0 },
            spanName: '',
            startTime: 0,
            endTime: 0,
            durationMs: 0,
            status: 'OK',
            attributes: [{ key: 'status_code', value }],
          },
        ],
        evidenceSpanTotal: 1,
        missingSpanKeys: [],
      };
      const area: AreaResult = { kind: 'no-repo-dir', terms: [] };
      const first = renderBugfixSpec(buildViolationReport(detail, [], area));
      const again = renderBugfixSpec(buildViolationReport(reordered(detail), [], reordered(area)));
      expect(again).toEqual(first);
    }
  });
});
