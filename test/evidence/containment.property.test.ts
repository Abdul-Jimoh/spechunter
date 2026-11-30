import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type {
  BindingView,
  CheckDetail,
  CheckItem,
  CheckShape,
  SpanView,
  TelemetryValue,
  ThresholdView,
  ViolationDetail,
} from '../../src/api/types.js';
import { allowedAttributesOfBindings, buildViolationReport, type AreaResult } from '../../src/bugfix/report.js';
import { TEMPLATE } from '../../src/bugfix/template.js';
import { renderBugfixSpec, type RenderedBugfixSpec } from '../../src/bugfix/writer.js';
import { capValue } from '../../src/evidence/guard.js';
import { adversarialTextArb, MarkerCounter, REQUIREMENT_TEXT_POOL } from '../api/arbitraries.js';

// Feature: bugfix-and-mcp, Property 12: Telemetry does not change the structure or prose of a Bugfix_Spec
// **Validates: Requirements 9.3, 9.6, 9.7, 10.10, 10.12**

// ---------------------------------------------------------------------------
// Generators (local to this file)
// ---------------------------------------------------------------------------

/**
 * A report skeleton: everything trusted is fixed here, and every Telemetry_Value slot holds an
 * adversarial body. The same skeleton is built twice, once with a marker on every body and once
 * with every Telemetry_Value replaced by a plain value.
 */
interface AttrSkel {
  key: { allowed: string } | { injected: string };
  value: { text: string } | { other: number | boolean };
}
interface SpanSkel {
  traceId: string;
  spanId: string;
  parentSpanId: string | undefined;
  spanName: string;
  status: string;
  startTime: number;
  durationMs: number;
  attributes: AttrSkel[];
}
interface Skeleton {
  shape: CheckShape;
  threshold: ThresholdView;
  violationId: number;
  checkNumber: number;
  specName: string | undefined;
  criterion: string | undefined;
  lineNumber: number | undefined;
  openedAt: number;
  closedAfter: number | undefined;
  reason: string;
  spans: SpanSkel[];
  extraTotal: number;
  missing: { traceId: string; spanId: string }[];
  others: { criterion: string | undefined; text: string }[];
  area: AreaResult;
}

const REQUIREMENT_BY_SHAPE: Record<CheckShape, string> = {
  latency: REQUIREMENT_TEXT_POOL[0],
  'error-rate': REQUIREMENT_TEXT_POOL[1],
  sequence: REQUIREMENT_TEXT_POOL[2],
};

const ALLOWED_KEYS = ['http.route', 'http.response.status_code', 'payment.method', 'order.id'] as const;
const CRITERIA = ['1.1', '6.1', '6.2', '6.3', '6.10'] as const;

function thresholdArb(shape: CheckShape): fc.Arbitrary<ThresholdView> {
  switch (shape) {
    case 'latency':
      return fc.integer({ min: 1, max: 60_000 }).map((maxMs) => ({ shape, maxMs, text: `within ${maxMs} ms` }));
    case 'error-rate':
      return fc
        .record({
          ceilingPercent: fc.integer({ min: 1, max: 99 }),
          windowMs: fc.integer({ min: 1, max: 600 }).map((s) => s * 1000),
          minRequestCount: fc.integer({ min: 1, max: 100 }),
        })
        .map((t) => ({ shape, ...t, text: `below ${t.ceilingPercent}%` }));
    case 'sequence':
      return fc
        .record({ windowMs: fc.integer({ min: 1, max: 600_000 }), correlated: fc.boolean() })
        .map((t) => ({
          shape,
          windowMs: t.windowMs,
          ...(t.correlated && { correlationAttribute: 'order.id' }),
          text: 'within the window',
        }));
  }
}

function bindingsFor(threshold: ThresholdView): BindingView[] {
  if (threshold.shape !== 'sequence') {
    return [{ role: 'span', spanName: 'payment.charge', attributes: [{ key: 'payment.method', value: 'card' }] }];
  }
  const corr = threshold.correlationAttribute !== undefined && { correlationAttribute: threshold.correlationAttribute };
  return [
    { role: 'trigger', spanName: 'order.place', attributes: [], ...corr },
    { role: 'response', spanName: 'email.send', attributes: [], ...corr },
  ];
}

const attrSkelArb: fc.Arbitrary<AttrSkel> = fc.record({
  key: fc.oneof(
    { arbitrary: fc.constantFrom(...ALLOWED_KEYS).map((allowed) => ({ allowed })), weight: 3 },
    { arbitrary: adversarialTextArb.map((injected) => ({ injected })), weight: 1 },
  ),
  value: fc.oneof(
    { arbitrary: adversarialTextArb.map((text) => ({ text })), weight: 4 },
    { arbitrary: fc.oneof(fc.integer({ min: -1000, max: 1000 }), fc.boolean()).map((other) => ({ other })), weight: 1 },
  ),
});

const spanSkelArb: fc.Arbitrary<SpanSkel> = fc.record({
  traceId: adversarialTextArb,
  spanId: adversarialTextArb,
  parentSpanId: fc.option(adversarialTextArb, { nil: undefined }),
  spanName: adversarialTextArb,
  status: adversarialTextArb,
  startTime: fc.integer({ min: 1_700_000_000_000, max: 1_800_000_000_000 }),
  durationMs: fc.integer({ min: 0, max: 200_000 }),
  attributes: fc.array(attrSkelArb, { maxLength: 4 }),
});

// Area data is not telemetry; it is the same in both reports, and adversarial so its block is tested too.
const areaArb: fc.Arbitrary<AreaResult> = fc.oneof(
  fc.record({ kind: fc.constant('no-repo-dir' as const), terms: fc.array(adversarialTextArb, { maxLength: 3 }) }),
  fc.record({
    kind: fc.constant('searched' as const),
    terms: fc.array(adversarialTextArb, { maxLength: 3 }),
    files: fc.array(
      fc.record({
        path: adversarialTextArb,
        matches: fc.array(fc.record({ line: fc.integer({ min: 1, max: 5000 }), term: adversarialTextArb }), {
          minLength: 1,
          maxLength: 2,
        }),
      }),
      { maxLength: 3 },
    ),
    stoppedAtLimit: fc.boolean(),
  }),
);

const skeletonArb: fc.Arbitrary<Skeleton> = fc
  .constantFrom<CheckShape>('latency', 'error-rate', 'sequence')
  .chain((shape) =>
    fc.record({
      shape: fc.constant(shape),
      threshold: thresholdArb(shape),
      violationId: fc.integer({ min: 1, max: 1_000_000 }),
      checkNumber: fc.integer({ min: 1, max: 999 }),
      specName: fc.option(fc.constantFrom('demo-shop', 'billing'), { nil: undefined }),
      criterion: fc.option(fc.constantFrom(...CRITERIA), { nil: undefined }),
      lineNumber: fc.option(fc.integer({ min: 1, max: 900 }), { nil: undefined }),
      openedAt: fc.integer({ min: 1_700_000_000_000, max: 1_800_000_000_000 }),
      closedAfter: fc.option(fc.integer({ min: 0, max: 86_400_000 }), { nil: undefined }),
      reason: adversarialTextArb,
      // Past the 20-span listing limit now and then.
      spans: fc.array(spanSkelArb, { maxLength: 24 }),
      extraTotal: fc.nat(50),
      missing: fc.array(fc.record({ traceId: adversarialTextArb, spanId: adversarialTextArb }), { maxLength: 3 }),
      others: fc.array(
        fc.record({
          criterion: fc.option(fc.constantFrom(...CRITERIA), { nil: undefined }),
          text: fc.constantFrom(...REQUIREMENT_TEXT_POOL),
        }),
        { maxLength: 3 },
      ),
      area: areaArb,
    }),
  );

/** Builds the API inputs of a skeleton, passing every Telemetry_Value body through `tv` in a fixed order. */
function buildCase(
  s: Skeleton,
  tv: (body: string) => string,
): { detail: ViolationDetail; specChecks: CheckItem[]; area: AreaResult } {
  const checkId = `req-${s.checkNumber}`;
  const requirementText = REQUIREMENT_BY_SHAPE[s.shape];
  const check: CheckDetail = {
    checkId,
    shape: s.shape,
    ...(s.specName !== undefined && { specName: s.specName, specPath: `.kiro/specs/${s.specName}/requirements.md` }),
    ...(s.criterion !== undefined && { criterion: s.criterion }),
    requirementText,
    held: true,
    threshold: s.threshold,
    bindings: bindingsFor(s.threshold),
    ...(s.lineNumber !== undefined && { lineNumber: s.lineNumber }),
  };
  const reason = tv(s.reason);
  const spans = s.spans.map(
    (span): SpanView => ({
      traceId: tv(span.traceId),
      spanId: tv(span.spanId),
      ...(span.parentSpanId !== undefined && { parentSpanId: tv(span.parentSpanId) }),
      spanName: tv(span.spanName),
      startTime: span.startTime,
      endTime: span.startTime + span.durationMs,
      durationMs: span.durationMs,
      status: tv(span.status),
      attributes: span.attributes.map((a) => ({
        key: 'allowed' in a.key ? a.key.allowed : tv(a.key.injected),
        value: 'text' in a.value ? tv(a.value.text) : a.value.other,
      })),
    }),
  );
  const missing = s.missing.map((k) => ({ traceId: tv(k.traceId), spanId: tv(k.spanId) }));
  const traceIds = [...new Set(spans.map((span) => span.traceId as string))];
  const specChecks: CheckItem[] = [
    { checkId, shape: s.shape, requirementText, status: 'violation' },
    ...s.others.map(
      (o, i): CheckItem => ({
        checkId: `req-${1000 + i}`,
        shape: 'latency',
        ...(o.criterion !== undefined && { criterion: o.criterion }),
        requirementText: o.text,
        status: 'pass',
      }),
    ),
  ];
  return {
    detail: {
      violation: {
        violationId: s.violationId,
        checkId,
        ...(s.specName !== undefined && { specName: s.specName }),
        ...(s.criterion !== undefined && { criterion: s.criterion }),
        openedAt: s.openedAt,
        ...(s.closedAfter !== undefined && { closedAt: s.openedAt + s.closedAfter }),
        reason,
        evidenceTraceCount: traceIds.length,
        evidenceSpanCount: spans.length + missing.length,
      },
      check,
      evidenceTraceIds: traceIds,
      evidenceSpans: spans,
      evidenceSpanTotal: spans.length + s.extraTotal,
      missingSpanKeys: missing,
    },
    specChecks,
    area: s.area,
  };
}

// ---------------------------------------------------------------------------
// Reading a rendered bugfix.md
// ---------------------------------------------------------------------------

interface Split {
  /** Every line outside the fenced blocks, fence lines included. */
  outside: string[];
  /** The fence lines, in order. */
  fences: string[];
  /** The label line and the inner lines of each fenced block. */
  blocks: { label: string; inner: string[] }[];
}

/** Splits on the writer's own fence lines; the containment checks below make that split sound. */
function split(md: string): Split {
  const lines = md.split('\n');
  const out: Split = { outside: [], fences: [], blocks: [] };
  let inner: string[] | undefined;
  lines.forEach((line, i) => {
    if (inner === undefined) {
      out.outside.push(line);
      if (line === TEMPLATE.fenceOpen) {
        out.fences.push(line);
        inner = [];
        // The label line, then a blank line, then the opening fence.
        out.blocks.push({ label: lines[i - 2] ?? '', inner });
      }
    } else if (line === TEMPLATE.fenceClose) {
      out.fences.push(line);
      out.outside.push(line);
      inner = undefined;
    } else {
      inner.push(line);
    }
  });
  expect(inner).toBeUndefined();
  return out;
}

// Every line written by evidenceJson(value, 2) starts, after spaces, with one of these.
const JSON_LINE = /^ *(?:["{}[\]\-0-9]|true|false|null)/;
// A CommonMark closing fence: up to three spaces, then three or more backticks or tildes.
const CLOSING_FENCE = /^ {0,3}(?:`{3,}|~{3,})/;

function assertInert(blockLines: readonly string[]): void {
  for (const line of blockLines) {
    expect(line).toMatch(JSON_LINE);
    expect(line).not.toMatch(CLOSING_FENCE);
    expect(line).not.toContain('`');
    expect(line).not.toMatch(/[<>&]/);
    // Printable ASCII only: no control character, line separator or direction mark.
    expect(line).toMatch(/^[\x20-\x7e]*$/);
  }
}

function markdownOf(rendered: RenderedBugfixSpec): string {
  return rendered.files.find((f) => f.name === 'bugfix.md')!.content;
}

// ---------------------------------------------------------------------------

const HEADINGS = Object.values(TEMPLATE.headings);
const MARKER = /INJ-/;

describe('Property 12: telemetry does not change the structure or prose of a Bugfix_Spec', () => {
  it('adversarial telemetry and plain values give the same headings, fences and prose', () => {
    fc.assert(
      fc.property(skeletonArb, (skeleton) => {
        const counter = new MarkerCounter();
        const adv = buildCase(skeleton, (body) => counter.mark(body));
        const plain = buildCase(skeleton, () => 'plain');

        const advReport = buildViolationReport(adv.detail, adv.specChecks, adv.area);
        const advSpec = renderBugfixSpec(advReport);
        const plainSpec = renderBugfixSpec(buildViolationReport(plain.detail, plain.specChecks, plain.area));

        // 9.6: file names, folder and .config.kiro carry no telemetry.
        expect(advSpec.folder).toBe(plainSpec.folder);
        expect(advSpec.files.map((f) => f.name)).toEqual(plainSpec.files.map((f) => f.name));
        const advConfig = advSpec.files.find((f) => f.name === '.config.kiro')!.content;
        expect(advConfig).toBe(plainSpec.files.find((f) => f.name === '.config.kiro')!.content);
        expect(advSpec.folder).not.toMatch(MARKER);
        expect(advConfig).not.toMatch(MARKER);

        const advMd = markdownOf(advSpec);
        const plainMd = markdownOf(plainSpec);
        // No raw line break that a viewer could honour inside a value.
        expect(advMd).not.toMatch(/[\r\u2028\u2029\u0085]/);

        const a = split(advMd);
        const p = split(plainMd);

        // The fences cannot be closed or added to by telemetry: exactly the writer's two blocks.
        expect(a.fences).toEqual([TEMPLATE.fenceOpen, TEMPLATE.fenceClose, TEMPLATE.fenceOpen, TEMPLATE.fenceClose]);
        expect(a.fences).toEqual(p.fences);
        expect(a.blocks.map((b) => b.label)).toEqual([TEMPLATE.evidenceLabel, TEMPLATE.areaLabel]);
        for (const block of a.blocks) assertInert(block.inner);

        // 9.7, 10.12: same headings and same text outside the blocks.
        expect(advMd.split('\n').filter((line) => line.startsWith('#'))).toEqual(HEADINGS);
        expect(a.outside.filter((line) => line.startsWith('#'))).toEqual(HEADINGS);
        expect(a.outside).toEqual(p.outside);

        // 9.3, 10.10: no marker outside the blocks, raw or escaped (a marker is plain ASCII, so both are one form).
        const outsideText = a.outside.join('\n');
        expect(outsideText).not.toMatch(MARKER);
        expect(a.blocks[1]!.inner.join('\n')).not.toMatch(MARKER);

        // 9.7: decoding the Evidence_Block gives each Telemetry_Value cut to the Value_Cap.
        const evidence = JSON.parse(a.blocks[0]!.inner.join('\n')) as {
          reason: TelemetryValue;
          spans: {
            traceId: TelemetryValue;
            spanId: TelemetryValue;
            spanName: TelemetryValue;
            status: TelemetryValue;
            attributes: { key: TelemetryValue; value: TelemetryValue }[];
          }[];
          missingSpanKeys: { traceId: TelemetryValue; spanId: TelemetryValue }[];
        };
        expect(evidence.reason).toEqual(capValue(adv.detail.violation.reason as string));
        const allowed = allowedAttributesOfBindings(bindingsFor(skeleton.threshold));
        const listed = adv.detail.evidenceSpans.slice(0, 20);
        expect(evidence.spans).toHaveLength(listed.length);
        listed.forEach((input, i) => {
          const got = evidence.spans[i]!;
          expect(got.traceId).toEqual(capValue(input.traceId as string));
          expect(got.spanId).toEqual(capValue(input.spanId as string));
          expect(got.spanName).toEqual(capValue(input.spanName as string));
          expect(got.status).toEqual(capValue(input.status as string));
          expect(got.attributes).toEqual(
            input.attributes
              .filter((attr) => allowed.has(attr.key as string))
              .map((attr) => ({
                key: attr.key,
                value: typeof attr.value === 'string' ? capValue(attr.value) : attr.value,
              })),
          );
        });
        expect(evidence.missingSpanKeys.map((k) => [k.traceId, k.spanId])).toEqual(
          adv.detail.missingSpanKeys.map((k) => [capValue(k.traceId as string), capValue(k.spanId as string)]),
        );
        // The marker sits at the start of every value, so it survives the cut and shows the block was checked.
        expect(a.blocks[0]!.inner.join('\n')).toMatch(MARKER);
      }),
      { numRuns: 150 },
    );
  });
});
