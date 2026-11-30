import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type {
  BindingView,
  CheckDetail,
  CheckItem,
  CheckShape,
  SpanView,
  ThresholdView,
  ViolationDetail,
} from '../../src/api/types.js';
import { parseRequirementStatement } from '../../src/ears/parser.js';
import { buildViolationReport, type AreaResult } from '../../src/bugfix/report.js';
import { specIdFor } from '../../src/bugfix/spec-id.js';
import { renderBugfixSpec, type RenderedBugfixSpec } from '../../src/bugfix/writer.js';
import { adversarialTextArb } from '../api/arbitraries.js';

// Feature: bugfix-and-mcp, Property 13: The written spec is in the Kiro_Bugfix_Format with the Extra_Sections
// **Validates: Requirements 10.1, 10.2, 10.3, 10.4, 10.8, 10.9**

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

const KIRO_HEADINGS = [
  '# Bugfix Requirements Document',
  '## Introduction',
  '## Bug Analysis',
  '### Current Behavior (Defect)',
  '### Expected Behavior (Correct)',
  '### Unchanged Behavior (Regression Prevention)',
] as const;
const EXTRA_SECTIONS = ['## Evidence', '## Suspected Area'] as const;
const HEADINGS = [...KIRO_HEADINGS, ...EXTRA_SECTIONS];

const LINE_FORMS = {
  '### Current Behavior (Defect)': { prefix: '1', pattern: /^1\.\d+ WHEN .+ THEN the system .+$/ },
  '### Expected Behavior (Correct)': { prefix: '2', pattern: /^2\.\d+ WHEN .+ THEN the system SHALL .+$/ },
  '### Unchanged Behavior (Regression Prevention)': {
    prefix: '3',
    pattern: /^3\.\d+ WHEN .+ THEN the system SHALL CONTINUE TO .+$/,
  },
} as const;

/** The body of each heading's section: the text between the heading line and the next heading line. */
function sections(md: string): Map<string, string> {
  const lines = md.split('\n');
  const out = new Map<string, string>();
  let current: string | undefined;
  let body: string[] = [];
  for (const line of lines) {
    if (line.startsWith('#')) {
      if (current !== undefined) out.set(current, body.join('\n'));
      current = line;
      body = [];
    } else {
      body.push(line);
    }
  }
  if (current !== undefined) out.set(current, body.join('\n'));
  return out;
}

/** Paragraphs of a section body that sits between two headings, each separated by exactly one blank line. */
function paragraphs(body: string): string[] {
  expect(body.startsWith('\n')).toBe(true);
  expect(body.endsWith('\n')).toBe(true);
  const inner = body.slice(1, -1);
  const parts = inner.split('\n\n');
  for (const part of parts) {
    expect(part.length).toBeGreaterThan(0);
    expect(part.startsWith('\n')).toBe(false);
    expect(part.endsWith('\n')).toBe(false);
  }
  return parts;
}

function assertKiroFormat(rendered: RenderedBugfixSpec, violationId: number, checkId: string): void {
  // 10.1, 10.4: exactly these two files, no design.md or tasks.md.
  expect(rendered.files.map((f) => f.name)).toEqual(['bugfix.md', '.config.kiro']);
  expect(rendered.folder).toMatch(/^fix-[a-z0-9-]+-(?:\d+(?:-\d+)*|unnumbered)-violation-\d+$/);
  const md = rendered.files[0]!.content;
  const config = rendered.files[1]!.content;

  // 10.2: heading lines are the Kiro headings in order, then the Extra_Sections.
  expect(md.split('\n').filter((line) => line.startsWith('#'))).toEqual(HEADINGS);
  expect(md.startsWith(`${KIRO_HEADINGS[0]}\n\n`)).toBe(true);
  expect(md.endsWith('\n')).toBe(true);
  expect(md.endsWith('\n\n')).toBe(false);
  expect(md).not.toContain('\r');

  const bodies = sections(md);
  expect(bodies.get('# Bugfix Requirements Document')).toBe('');
  expect(bodies.get('## Bug Analysis')).toBe('');

  // 10.9: the Introduction ends with the Bug condition paragraph.
  const intro = paragraphs(bodies.get('## Introduction')!);
  const last = intro[intro.length - 1]!;
  expect(last.startsWith('Bug condition:')).toBe(true);
  expect(last).not.toContain('\n');

  // 10.8: each Bug Analysis subsection is Criterion_Lines only, numbered from 1 without gaps.
  for (const [heading, form] of Object.entries(LINE_FORMS)) {
    const lines = paragraphs(bodies.get(heading)!);
    expect(lines.length).toBeGreaterThan(0);
    lines.forEach((line, i) => {
      expect(line).not.toContain('\n');
      expect(line).toMatch(form.pattern);
      expect(line.startsWith(`${form.prefix}.${i + 1} WHEN `)).toBe(true);
    });
  }

  // 10.3: one line holding exactly the three keys, in order.
  expect(config.endsWith('\n')).toBe(true);
  expect(config.slice(0, -1)).not.toContain('\n');
  const parsed = JSON.parse(config) as Record<string, unknown>;
  expect(Object.keys(parsed)).toEqual(['specId', 'workflowType', 'specType']);
  expect(parsed.workflowType).toBe('requirements-first');
  expect(parsed.specType).toBe('bugfix');
  expect(parsed.specId).toBe(specIdFor(violationId, checkId));
}

// ---------------------------------------------------------------------------
// Generators (local to this file)
// ---------------------------------------------------------------------------

const CONDITIONS = [
  'a shopper opens the product page',
  'an order is placed',
  'the cart holds more than 10 items',
  'a user signs in with a saved card',
] as const;
const SYSTEMS = ['system', 'payment gateway', 'checkout service', 'Shop API'] as const;

const prefixArb = fc.oneof(
  fc.constant(''),
  fc.constantFrom(...CONDITIONS).map((c) => `WHEN ${c}, `),
  fc.constantFrom(...CONDITIONS).map((c) => `IF ${c}, THEN `),
  fc.constantFrom(...CONDITIONS).map((c) => `WHILE ${c}, `),
  fc.constantFrom(...CONDITIONS).map((c) => `WHERE ${c}, `),
  fc.constantFrom(...CONDITIONS).map((c) => `WHILE ${c}, WHEN a page loads, `),
);

function responseArb(shape: CheckShape): fc.Arbitrary<string> {
  switch (shape) {
    case 'latency':
      return fc.integer({ min: 1, max: 30 }).map((n) => `respond within ${n} seconds`);
    case 'error-rate':
      return fc
        .tuple(fc.integer({ min: 1, max: 50 }), fc.integer({ min: 10, max: 120 }))
        .map(([p, w]) => `keep the failure rate of calls below ${p}% over any ${w}-second window`);
    case 'sequence':
      return fc.integer({ min: 1, max: 120 }).map((n) => `send a confirmation email within ${n} seconds`);
  }
}

function requirementTextArb(shape: CheckShape): fc.Arbitrary<string> {
  return fc
    .tuple(prefixArb, fc.constantFrom(...SYSTEMS), responseArb(shape))
    .map(([prefix, system, response]) => `${prefix}THE ${system} SHALL ${response}`);
}

// Other checks may carry text that no longer parses, which the writer must still render in form.
const otherTextArb = fc.oneof(
  { arbitrary: fc.constantFrom<CheckShape>('latency', 'error-rate', 'sequence').chain(requirementTextArb), weight: 4 },
  { arbitrary: fc.constantFrom('the shop stays fast', 'IF a card is declined, THE system SHALL retry'), weight: 1 },
);

function thresholdArb(shape: CheckShape): fc.Arbitrary<ThresholdView> {
  switch (shape) {
    case 'latency':
      return fc.integer({ min: 1, max: 120_000 }).map((maxMs) => ({ shape, maxMs, text: `within ${maxMs} ms` }));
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
        .record({
          windowMs: fc.integer({ min: 1, max: 600_000 }),
          correlationAttribute: fc.option(fc.constantFrom('order.id', 'cart.id'), { nil: undefined }),
        })
        .map((t) => ({
          shape,
          windowMs: t.windowMs,
          ...(t.correlationAttribute !== undefined && { correlationAttribute: t.correlationAttribute }),
          text: 'within the window',
        }));
  }
}

function bindingsFor(threshold: ThresholdView): BindingView[] {
  if (threshold.shape !== 'sequence') {
    return [{ role: 'span', spanName: 'payment.charge', attributes: [{ key: 'payment.method', value: 'card' }] }];
  }
  const corr = threshold.correlationAttribute;
  return [
    { role: 'trigger', spanName: 'order.place', attributes: [], ...(corr !== undefined && { correlationAttribute: corr }) },
    { role: 'response', spanName: 'email.send', attributes: [], ...(corr !== undefined && { correlationAttribute: corr }) },
  ];
}

const hexArb = (length: number) => fc.stringMatching(new RegExp(`^[0-9a-f]{${length}}$`));
const telemetryArb = fc.oneof({ arbitrary: adversarialTextArb, weight: 1 }, { arbitrary: hexArb(16), weight: 2 });

const attributeArb = fc.record({
  key: fc.oneof(
    fc.constantFrom('http.route', 'http.response.status_code', 'payment.method', 'order.id', 'cart.id', 'user.email'),
    adversarialTextArb,
  ),
  value: fc.oneof(telemetryArb, fc.integer(), fc.boolean()),
});

const spanArb: fc.Arbitrary<SpanView> = fc
  .record({
    traceId: fc.oneof({ arbitrary: hexArb(32), weight: 4 }, { arbitrary: adversarialTextArb, weight: 1 }),
    spanId: telemetryArb,
    spanName: fc.oneof(fc.constantFrom('payment.charge', 'order.place'), adversarialTextArb),
    startTime: fc.integer({ min: 1_700_000_000_000, max: 1_800_000_000_000 }),
    durationMs: fc.integer({ min: 0, max: 200_000 }),
    status: fc.oneof(fc.constantFrom('OK', 'ERROR', 'UNSET'), adversarialTextArb),
    attributes: fc.uniqueArray(attributeArb, { maxLength: 4, selector: (a) => a.key }),
  })
  .map((s) => ({ ...s, endTime: s.startTime + s.durationMs, attributes: [...s.attributes].sort((a, b) => (a.key < b.key ? -1 : 1)) }));

function reasonArb(shape: CheckShape): fc.Arbitrary<string> {
  const evaluatorForm =
    shape === 'latency'
      ? fc.nat(99).map((n) => `${n + 1} "payment.charge" span(s) exceeded 2 s; slowest took 3.4 s`)
      : shape === 'error-rate'
        ? fc.nat(20).map((n) => `${n + 1} of 25 "payment.charge" spans failed (52%) in a 30 s window covering span ends 1 to 2, above the 5% ceiling`)
        : fc.nat(20).map((n) => `${n + 1} "order.place" span(s) had no "email.send" span within 30 s sharing order.id`);
  return fc.oneof(evaluatorForm, adversarialTextArb);
}

const termArb = fc.oneof(fc.constantFrom('payment.charge', 'GET /products/:id', 'products'), adversarialTextArb);
const areaArb: fc.Arbitrary<AreaResult> = fc.oneof(
  fc.record({ kind: fc.constant('no-repo-dir' as const), terms: fc.array(termArb, { maxLength: 4 }) }),
  fc.record({
    kind: fc.constant('searched' as const),
    terms: fc.array(termArb, { maxLength: 4 }),
    files: fc.array(
      fc.record({
        path: fc.oneof(fc.constantFrom('demo/shop/src/payment.ts', 'src/server.ts'), adversarialTextArb),
        matches: fc.array(fc.record({ line: fc.integer({ min: 1, max: 5000 }), term: termArb }), { minLength: 1, maxLength: 3 }),
      }),
      { maxLength: 4 },
    ),
    stoppedAtLimit: fc.boolean(),
  }),
);

const CRITERIA = ['1.1', '2.3', '6.1', '6.2', '6.9', '6.10', '12.3'] as const;

interface Case {
  detail: ViolationDetail;
  specChecks: CheckItem[];
  area: AreaResult;
}

const caseArb: fc.Arbitrary<Case> = fc
  .constantFrom<CheckShape>('latency', 'error-rate', 'sequence')
  .chain((shape) =>
    fc.record({
      shape: fc.constant(shape),
      requirementText: requirementTextArb(shape),
      threshold: thresholdArb(shape),
      checkNumber: fc.integer({ min: 1, max: 999 }),
      violationId: fc.integer({ min: 1, max: 1_000_000 }),
      specName: fc.option(fc.constantFrom('demo-shop', 'billing', 'Team A/Shop_v2', ''), { nil: undefined }),
      specPath: fc.option(fc.constant('.kiro/specs/demo-shop/requirements.md'), { nil: undefined }),
      criterion: fc.option(fc.constantFrom(...CRITERIA), { nil: undefined }),
      lineNumber: fc.option(fc.integer({ min: 1, max: 900 }), { nil: undefined }),
      openedAt: fc.integer({ min: 1_700_000_000_000, max: 1_800_000_000_000 }),
      closedAfter: fc.option(fc.integer({ min: 0, max: 86_400_000 }), { nil: undefined }),
      reason: reasonArb(shape),
      spans: fc.array(spanArb, { maxLength: 30 }),
      extraTotal: fc.nat(200),
      missing: fc.array(fc.record({ traceId: hexArb(32), spanId: hexArb(16) }), { maxLength: 3 }),
      others: fc.array(
        fc.record({ criterion: fc.option(fc.constantFrom(...CRITERIA), { nil: undefined }), text: otherTextArb }),
        { maxLength: 5 },
      ),
      area: areaArb,
    }),
  )
  .map((g): Case => {
    const checkId = `req-${g.checkNumber}`;
    const check: CheckDetail = {
      checkId,
      shape: g.shape,
      ...(g.specName !== undefined && { specName: g.specName }),
      ...(g.specPath !== undefined && { specPath: g.specPath }),
      ...(g.criterion !== undefined && { criterion: g.criterion }),
      requirementText: g.requirementText,
      held: true,
      threshold: g.threshold,
      bindings: bindingsFor(g.threshold),
      ...(g.lineNumber !== undefined && { lineNumber: g.lineNumber }),
    };
    const specChecks: CheckItem[] = [
      { checkId, shape: g.shape, requirementText: g.requirementText, status: 'violation' },
      ...g.others.map((o, i): CheckItem => ({
        checkId: `req-${1000 + i}`,
        shape: 'latency',
        ...(o.criterion !== undefined && { criterion: o.criterion }),
        requirementText: o.text,
        status: 'pass',
      })),
    ];
    const traceIds = [...new Set(g.spans.map((s) => JSON.stringify(s.traceId)))].map((t) => JSON.parse(t) as string);
    return {
      detail: {
        violation: {
          violationId: g.violationId,
          checkId,
          ...(g.specName !== undefined && { specName: g.specName }),
          ...(g.criterion !== undefined && { criterion: g.criterion }),
          openedAt: g.openedAt,
          ...(g.closedAfter !== undefined && { closedAt: g.openedAt + g.closedAfter }),
          reason: g.reason,
          evidenceTraceCount: traceIds.length,
          evidenceSpanCount: g.spans.length + g.missing.length,
        },
        check,
        evidenceTraceIds: traceIds,
        evidenceSpans: g.spans,
        evidenceSpanTotal: g.spans.length + g.extraTotal,
        missingSpanKeys: g.missing,
      },
      specChecks,
      area: g.area,
    };
  });

// ---------------------------------------------------------------------------

describe('Property 13: the written spec is in the Kiro_Bugfix_Format with the Extra_Sections', () => {
  it('the generated violated requirements all parse, as a compiled check would', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<CheckShape>('latency', 'error-rate', 'sequence').chain(requirementTextArb),
        (text) => {
          expect('clauses' in parseRequirementStatement(text, 1)).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('holds for every generated Violation_Report of all three shapes', () => {
    fc.assert(
      fc.property(caseArb, ({ detail, specChecks, area }) => {
        const report = buildViolationReport(detail, specChecks, area);
        assertKiroFormat(renderBugfixSpec(report), detail.violation.violationId, detail.violation.checkId);
      }),
      { numRuns: 200 },
    );
  });

  it('the format checker accepts the golden files and the Kiro sample headings', () => {
    for (const [name, violationId, checkId] of [
      ['latency', 5, 'req-95'],
      ['error-rate', 7, 'req-96'],
      ['sequence', 9, 'req-97'],
    ] as const) {
      const dir = join(root, 'test/fixtures/bugfix-golden', name);
      const rendered: RenderedBugfixSpec = {
        folder: `fix-demo-shop-6-1-violation-${violationId}`,
        files: [
          { name: 'bugfix.md', content: readFileSync(join(dir, 'bugfix.md'), 'utf8') },
          { name: '.config.kiro', content: readFileSync(join(dir, '.config.kiro'), 'utf8') },
        ],
      };
      assertKiroFormat(rendered, violationId, checkId);
    }
    const sample = readFileSync(join(root, 'test/fixtures/kiro-bugfix-sample/bugfix.md'), 'utf8');
    expect(sample.split('\n').filter((line) => line.startsWith('#'))).toEqual([...KIRO_HEADINGS]);
  });
});
