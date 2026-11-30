import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import type { BindingView, CheckDetail, CheckShape, SpanView, TelemetryValue, ViolationDetail } from '../../src/api/types.js';
import { parseReason } from '../../src/bugfix/reason.js';
import { buildViolationReport, type ViolationReport } from '../../src/bugfix/report.js';
import { SPAN_LISTING_LIMIT, TEMPLATE } from '../../src/bugfix/template.js';
import { renderBugfixSpec } from '../../src/bugfix/writer.js';
import { formatDuration } from '../../src/evaluator/reference.js';
import { ALWAYS_ALLOWED } from '../../src/evidence/guard.js';

// Feature: bugfix-and-mcp, Property 19: The evidence block carries each listed span's fields and shape extras
// **Validates: Requirements 10.11, 11.2, 11.5, 11.6, 11.8, 11.9**

const FILTER_KEY = 'shop.tier';
const ERROR_KEY = 'http.status';
const CORRELATION_KEY = 'order.id';
const DISALLOWED_KEYS = ['user.email', 'secret.token', '__proto__'];
const ATTRIBUTE_KEYS = [...ALWAYS_ALLOWED, FILTER_KEY, ERROR_KEY, CORRELATION_KEY, ...DISALLOWED_KEYS];
const LONG = 'x'.repeat(300);

const hexArb = (width: number): fc.Arbitrary<string> =>
  fc.array(fc.constantFrom(...'0123456789abcdef'), { minLength: width, maxLength: width }).map((cs) => cs.join(''));

interface Scenario {
  shape: CheckShape;
  correlated: boolean;
  spanName: string;
  thresholdMs: number;
  reasonKind: 'valid' | 'garbage' | 'long';
  counts: { a: number; b: number; pct: number };
  spans: SpanView[];
  missing: { traceId: string; spanId: string }[];
}

const attributeValueArb: fc.Arbitrary<TelemetryValue> = fc.oneof(
  fc.string({ maxLength: 12 }),
  fc.constant(LONG),
  fc.integer({ min: -5, max: 1000 }),
  fc.boolean(),
);

const attributesArb = fc
  .uniqueArray(fc.constantFrom(...ATTRIBUTE_KEYS), { maxLength: ATTRIBUTE_KEYS.length })
  .chain((keys) =>
    fc.tuple(...keys.map((key) => attributeValueArb.map((value) => ({ key, value })))).map((attrs) =>
      [...attrs].sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0)),
    ),
  );

function spanArb(tracePool: string[]): fc.Arbitrary<SpanView> {
  return fc
    .record({
      traceId: fc.oneof({ weight: 6, arbitrary: fc.constantFrom(...tracePool) }, { weight: 1, arbitrary: fc.constant('t'.repeat(300)) }),
      spanId: hexArb(16),
      parentSpanId: fc.option(hexArb(16), { nil: undefined }),
      spanName: fc.oneof(fc.constantFrom('payment.charge', 'GET /products/:id', 'order.placed'), fc.string({ maxLength: 20 }), fc.constant(LONG)),
      startTime: fc.integer({ min: 1_700_000_000_000, max: 1_700_000_100_000 }),
      durationMs: fc.integer({ min: 0, max: 10_000 }),
      status: fc.constantFrom('OK', 'ERROR', 'UNSET'),
      attributes: attributesArb,
    })
    .map(({ parentSpanId, startTime, durationMs, ...rest }) => ({
      ...rest,
      ...(parentSpanId !== undefined && { parentSpanId }),
      startTime,
      endTime: startTime + durationMs,
      durationMs,
    }));
}

function compareSpans(x: SpanView, y: SpanView): number {
  if (x.endTime !== y.endTime) return x.endTime - y.endTime;
  const [xt, yt, xs, ys] = [x.traceId, y.traceId, x.spanId, y.spanId] as string[];
  if (xt !== yt) return xt < yt ? -1 : 1;
  return xs < ys ? -1 : xs > ys ? 1 : 0;
}

function scenarioArb(shape: CheckShape): fc.Arbitrary<Scenario> {
  return fc.uniqueArray(hexArb(32), { minLength: 1, maxLength: 5 }).chain((tracePool) =>
    fc.record({
      shape: fc.constant(shape),
      correlated: fc.boolean(),
      spanName: fc.constantFrom('payment.charge', 'GET /products/:id', 'order.placed'),
      thresholdMs: fc.integer({ min: 1, max: 120_000 }),
      reasonKind: fc.constantFrom<Scenario['reasonKind']>('valid', 'valid', 'garbage', 'long'),
      counts: fc.record({ a: fc.integer({ min: 1, max: 500 }), b: fc.integer({ min: 1, max: 500 }), pct: fc.integer({ min: 0, max: 100 }) }),
      spans: fc
        .oneof(
          fc.array(spanArb(tracePool), { maxLength: SPAN_LISTING_LIMIT }),
          fc.array(spanArb(tracePool), { minLength: SPAN_LISTING_LIMIT + 1, maxLength: 45 }),
        )
        .map((spans) => [...spans].sort(compareSpans)),
      missing: fc.array(
        fc.record({ traceId: fc.oneof(fc.constantFrom(...tracePool), hexArb(32)), spanId: hexArb(16) }),
        { maxLength: 3 },
      ),
    }),
  );
}

function reasonOf(s: Scenario): string {
  const name = s.reasonKind === 'long' ? LONG : s.spanName;
  if (s.reasonKind === 'garbage') return `production did something odd with "${name}"`;
  const { a, b, pct } = s.counts;
  switch (s.shape) {
    case 'latency':
      return `${a} "${name}" span(s) exceeded ${formatDuration(s.thresholdMs)}; slowest took ${formatDuration(s.thresholdMs + b)}`;
    case 'error-rate':
      return `${a} of ${a + b} "${name}" spans failed (${pct}%) in a ${formatDuration(s.thresholdMs)} window covering span ends 1 to 2, above the 5% ceiling`;
    case 'sequence':
      return `${a} "${name}" span(s) had no "email.sent" span within ${formatDuration(s.thresholdMs)}` +
        (s.correlated ? ` sharing ${CORRELATION_KEY}` : ' in the same trace');
  }
}

function checkOf(s: Scenario): CheckDetail {
  const base = { checkId: 'req-1', specName: 'demo-shop', specPath: '.kiro/specs/demo-shop/requirements.md', criterion: '6.1', held: true, lineNumber: 10 };
  const spanBinding: BindingView = { role: 'span', spanName: s.spanName, attributes: [{ key: FILTER_KEY, value: 'gold' }] };
  switch (s.shape) {
    case 'latency':
      return {
        ...base,
        shape: 'latency',
        requirementText: 'WHEN a shopper opens the product page, THE system SHALL respond within 2 seconds',
        threshold: { shape: 'latency', maxMs: s.thresholdMs, text: 'within 2 seconds' },
        bindings: [spanBinding],
      };
    case 'error-rate':
      return {
        ...base,
        shape: 'error-rate',
        requirementText: 'THE payment gateway SHALL keep the failure rate of payment gateway calls below 5% over any 30-second window',
        threshold: { shape: 'error-rate', ceilingPercent: 5, windowMs: s.thresholdMs, minRequestCount: 20, text: 'below 5%' },
        bindings: [{ ...spanBinding, errorCondition: { attribute: ERROR_KEY, gte: 500 } }],
      };
    case 'sequence':
      return {
        ...base,
        shape: 'sequence',
        requirementText: 'WHEN an order is placed, THE system SHALL send a confirmation email within 30 seconds',
        threshold: {
          shape: 'sequence',
          windowMs: s.thresholdMs,
          ...(s.correlated && { correlationAttribute: CORRELATION_KEY }),
          text: 'within 30 seconds',
        },
        bindings: [
          { role: 'trigger', spanName: s.spanName, attributes: [], ...(s.correlated && { correlationAttribute: CORRELATION_KEY }) },
          { role: 'response', spanName: 'email.sent', attributes: [], ...(s.correlated && { correlationAttribute: CORRELATION_KEY }) },
        ],
      };
  }
}

function reportOf(s: Scenario): ViolationReport {
  const traceIds = [...new Set([...s.spans.map((x) => x.traceId as string), ...s.missing.map((k) => k.traceId)])];
  const detail: ViolationDetail = {
    violation: {
      violationId: 7,
      checkId: 'req-1',
      specName: 'demo-shop',
      criterion: '6.1',
      openedAt: 1_700_000_200_000,
      reason: reasonOf(s),
      evidenceTraceCount: traceIds.length,
      evidenceSpanCount: s.spans.length + s.missing.length,
    },
    check: checkOf(s),
    evidenceTraceIds: traceIds,
    evidenceSpans: s.spans,
    evidenceSpanTotal: s.spans.length,
    missingSpanKeys: s.missing,
  };
  return buildViolationReport(detail, [], { kind: 'no-repo-dir', terms: [s.spanName] });
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function evidenceBlock(md: string): Record<string, Json> {
  const lines = md.split('\n');
  const labelAt = lines.indexOf(TEMPLATE.evidenceLabel);
  expect(labelAt).toBeGreaterThan(-1);
  expect(lines.indexOf(TEMPLATE.evidenceLabel, labelAt + 1)).toBe(-1);
  const open = lines.indexOf(TEMPLATE.fenceOpen, labelAt);
  const close = lines.indexOf(TEMPLATE.fenceClose, open + 1);
  return JSON.parse(lines.slice(open + 1, close).join('\n')) as Record<string, Json>;
}

/** The text outside every fenced block. */
function prose(md: string): string {
  return md.split('\n```json\n').map((part, i) => (i === 0 ? part : part.slice(part.indexOf('\n```') + 4))).join('\n');
}

function check(s: Scenario): void {
  const report = reportOf(s);
  const md = renderBugfixSpec(report).files.find((f) => f.name === 'bugfix.md')!.content;
  const block = evidenceBlock(md);
  const t = report.check.threshold;

  expect(Object.keys(block)).toEqual(['threshold', 'measured', 'reason', 'traces', 'spans', 'missingSpanKeys']);
  expect(block.reason).toEqual(report.violation.reason);

  // Threshold, from the check definition.
  if (t.shape === 'latency') expect(block.threshold).toEqual({ maxMs: t.maxMs });
  if (t.shape === 'error-rate') {
    expect(block.threshold).toEqual({ ceilingPercent: t.ceilingPercent, windowMs: t.windowMs, minRequestCount: t.minRequestCount });
  }
  if (t.shape === 'sequence') {
    expect(block.threshold).toEqual({ windowMs: t.windowMs, ...(s.correlated && { correlationAttribute: CORRELATION_KEY }) });
  }

  // Measured: parseReason of an uncut reason, else null.
  const reason = report.violation.reason;
  const parsed = typeof reason === 'string' ? parseReason(reason, s.shape) : { shape: 'unknown' as const };
  if (parsed.shape === 'unknown') {
    expect(block.measured).toBeNull();
  } else {
    const { shape: _shape, ...measured } = parsed;
    expect(block.measured).toEqual(measured);
  }
  if (s.reasonKind === 'valid') expect(block.measured).not.toBeNull();
  if (s.reasonKind !== 'valid') expect(block.measured).toBeNull();

  // Trace labels: trace 1..K over distinct trace ids, spans first, then missing keys.
  const traces = block.traces as { label: string; traceId: Json }[];
  const traceIdsInOrder: string[] = [];
  for (const id of [...report.evidenceSpans.slice(0, SPAN_LISTING_LIMIT).map((x) => x.traceId), ...report.missingSpanKeys.map((k) => k.traceId)]) {
    const key = JSON.stringify(id);
    if (!traceIdsInOrder.includes(key)) traceIdsInOrder.push(key);
  }
  expect(traces.map((x) => x.label)).toEqual(traceIdsInOrder.map((_, i) => `trace ${i + 1}`));
  expect(traces.map((x) => JSON.stringify(x.traceId))).toEqual(traceIdsInOrder);
  const traceIdOfLabel = new Map(traces.map((x) => [x.label, x.traceId]));

  // Spans: at most 20, in API order, each with its fields and the shape extras, no parentSpanId.
  const listed = report.evidenceSpans.slice(0, SPAN_LISTING_LIMIT);
  const spans = block.spans as Record<string, Json>[];
  expect(spans.length).toBe(Math.min(SPAN_LISTING_LIMIT, s.spans.length));
  const allowed = new Set<string>([
    ...ALWAYS_ALLOWED,
    ...(s.shape !== 'sequence' ? [FILTER_KEY] : []),
    ...(s.shape === 'error-rate' ? [ERROR_KEY] : []),
    ...(s.correlated && s.shape === 'sequence' ? [CORRELATION_KEY] : []),
  ]);
  spans.forEach((out, i) => {
    const src = listed[i]!;
    const keys = ['label', 'trace', 'traceId', 'spanId', 'spanName', 'startTime', 'endTime', 'durationMs'];
    if (t.shape === 'latency') keys.push('thresholdMs');
    if (t.shape === 'sequence') keys.push('windowMs');
    if (t.shape === 'sequence' && s.correlated) keys.push('correlation');
    keys.push('status', 'attributes');
    expect(Object.keys(out)).toEqual(keys);
    expect(out).not.toHaveProperty('parentSpanId');
    expect(out.label).toBe(`span ${i + 1}`);
    expect(traceIdOfLabel.get(out.trace as string)).toEqual(src.traceId);
    expect(out.traceId).toEqual(src.traceId);
    expect(out.spanId).toEqual(src.spanId);
    expect(out.spanName).toEqual(src.spanName);
    expect(out.startTime).toBe(s.spans[i]!.startTime);
    expect(out.endTime).toBe(s.spans[i]!.endTime);
    expect(out.durationMs).toBe(s.spans[i]!.durationMs);
    expect(out.status).toEqual(src.status);
    expect(out.attributes).toEqual(src.attributes);
    for (const attr of out.attributes as { key: string }[]) expect(allowed.has(attr.key)).toBe(true);
    const expectedAttrs = s.spans[i]!.attributes.filter((a) => allowed.has(a.key as string)).map((a) => a.key);
    expect((out.attributes as { key: string }[]).map((a) => a.key)).toEqual(expectedAttrs);
    if (t.shape === 'latency') expect(out.thresholdMs).toBe(t.maxMs);
    if (t.shape === 'sequence') expect(out.windowMs).toBe(t.windowMs);
    if (t.shape === 'sequence' && s.correlated) {
      const attr = src.attributes.find((a) => a.key === CORRELATION_KEY);
      expect(out.correlation).toEqual({ key: CORRELATION_KEY, value: attr === undefined ? null : attr.value });
    }
  });

  // Missing span keys, each with its trace label.
  const missing = block.missingSpanKeys as Record<string, Json>[];
  expect(missing).toHaveLength(report.missingSpanKeys.length);
  missing.forEach((out, i) => {
    const src = report.missingSpanKeys[i]!;
    expect(Object.keys(out)).toEqual(['trace', 'traceId', 'spanId']);
    expect(out.traceId).toEqual(src.traceId);
    expect(out.spanId).toEqual(src.spanId);
    expect(traceIdOfLabel.get(out.trace as string)).toEqual(src.traceId);
  });

  // Prose names evidence only by labels that exist in the block, and states the total and the number left out.
  const text = prose(md);
  for (const m of text.matchAll(/\bspans? (\d+)(?: to (?:span )?(\d+))?/g)) {
    for (const n of [m[1], m[2]]) {
      if (n === undefined) continue;
      expect(Number(n)).toBeGreaterThanOrEqual(1);
      expect(Number(n)).toBeLessThanOrEqual(spans.length);
    }
  }
  for (const m of text.matchAll(/\btrace (\d+)/g)) expect(traceIdOfLabel.has(`trace ${m[1]}`)).toBe(true);
  if (s.spans.length > SPAN_LISTING_LIMIT) {
    expect(text).toContain(TEMPLATE.evidence.listingSome(SPAN_LISTING_LIMIT, s.spans.length));
    expect(text).toContain(`spans 1 to ${SPAN_LISTING_LIMIT}`);
  }
}

describe('Property 19: the evidence block carries each listed span\'s fields and shape extras', () => {
  for (const shape of ['latency', 'error-rate', 'sequence'] as const) {
    it(`holds for ${shape} reports with fewer and more than 20 evidence spans`, () => {
      fc.assert(fc.property(scenarioArb(shape), check), { numRuns: 100 });
    });
  }
});
