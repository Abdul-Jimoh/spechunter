import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { CheckDetail, CheckItem, SpanView, ViolationDetail } from '../../src/api/types.js';
import { buildViolationReport, type AreaResult } from '../../src/bugfix/report.js';
import { renderBugfixSpec } from '../../src/bugfix/writer.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const sampleDir = join(root, 'test/fixtures/kiro-bugfix-sample');
const sampleMd = readFileSync(join(sampleDir, 'bugfix.md'), 'utf8');
const sampleConfig = readFileSync(join(sampleDir, '.config.kiro'), 'utf8');

const SPEC_PATH = '.kiro/specs/demo-shop/requirements.md';
const T0 = Date.UTC(2026, 10, 28, 21, 4, 0);

const LINE_FORMS = {
  '### Current Behavior (Defect)': { prefix: '1', form: /^1\.(\d+) WHEN \S.* THEN the system (?!SHALL )\S.*$/ },
  '### Expected Behavior (Correct)': { prefix: '2', form: /^2\.(\d+) WHEN \S.* THEN the system SHALL (?!CONTINUE TO )\S.*$/ },
  '### Unchanged Behavior (Regression Prevention)': {
    prefix: '3',
    form: /^3\.(\d+) WHEN \S.* THEN the system SHALL CONTINUE TO \S.*$/,
  },
} as const;
type CriterionHeading = keyof typeof LINE_FORMS;

const V5_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The lines of a markdown file with fenced code blocks blanked out, so JSON inside them is never read as prose. */
function proseLines(md: string): string[] {
  let inFence = false;
  return md.split('\n').map((line) => {
    if (line.startsWith('```')) {
      inFence = !inFence;
      return '';
    }
    return inFence ? '' : line;
  });
}

function headings(md: string): string[] {
  return proseLines(md).filter((line) => /^#{1,6} /.test(line));
}

/** The lines between a heading and the next heading of any level. */
function sectionLines(md: string, heading: string): string[] {
  const lines = proseLines(md);
  const start = lines.indexOf(heading);
  if (start === -1) throw new Error(`no heading ${heading}`);
  const end = lines.findIndex((line, i) => i > start && /^#{1,6} /.test(line));
  return lines.slice(start + 1, end === -1 ? lines.length : end);
}

function paragraphs(lines: string[]): string[][] {
  const result: string[][] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (line.trim() === '') {
      if (current.length > 0) result.push(current);
      current = [];
    } else {
      current.push(line);
    }
  }
  if (current.length > 0) result.push(current);
  return result;
}

/** Fails unless every paragraph of the section is one Criterion_Line of the section's form, numbered from 1. */
function expectCriterionSection(md: string, heading: CriterionHeading, label: string): void {
  const { prefix, form } = LINE_FORMS[heading];
  const paras = paragraphs(sectionLines(md, heading));
  expect(paras.length, `${label}: ${heading} has criterion lines`).toBeGreaterThan(0);
  paras.forEach((para, i) => {
    expect(para, `${label}: ${heading} paragraph ${i + 1} is a single line`).toHaveLength(1);
    const line = para[0] as string;
    const match = form.exec(line);
    expect(match, `${label}: ${line}`).not.toBeNull();
    expect(match?.[1], `${label}: ${line}`).toBe(String(i + 1));
    expect(line.startsWith(`${prefix}.${i + 1} `)).toBe(true);
  });
}

function hex(n: number, width: number): string {
  return n.toString(16).padStart(width, '0');
}

function span(i: number, spanName: string, start: number, durationMs: number, extra: Partial<SpanView> = {}): SpanView {
  return {
    traceId: hex(0xa000 + i, 32),
    spanId: hex(0xb000 + i, 16),
    spanName,
    startTime: start,
    endTime: start + durationMs,
    durationMs,
    status: 'OK',
    attributes: [],
    ...extra,
  };
}

const demoChecks: CheckDetail[] = [
  {
    checkId: 'req-95',
    shape: 'latency',
    specName: 'demo-shop',
    specPath: SPEC_PATH,
    criterion: '6.1',
    requirementText: 'WHEN a shopper opens the product page, THE system SHALL respond within 2 seconds',
    held: true,
    threshold: { shape: 'latency', maxMs: 2000, text: 'within 2 seconds' },
    bindings: [{ role: 'span', spanName: 'GET /products/:id', attributes: [] }],
    lineNumber: 95,
  },
  {
    checkId: 'req-96',
    shape: 'error-rate',
    specName: 'demo-shop',
    specPath: SPEC_PATH,
    criterion: '6.2',
    requirementText:
      'THE payment gateway SHALL keep the failure rate of payment gateway calls below 5% over any 30-second window',
    held: true,
    threshold: { shape: 'error-rate', ceilingPercent: 5, windowMs: 30000, minRequestCount: 20, text: 'below 5% over 30-second' },
    bindings: [{ role: 'span', spanName: 'payment.charge', attributes: [] }],
    lineNumber: 96,
  },
  {
    checkId: 'req-97',
    shape: 'sequence',
    specName: 'demo-shop',
    specPath: SPEC_PATH,
    criterion: '6.3',
    requirementText: 'WHEN an order is placed, THE system SHALL send a confirmation email within 30 seconds',
    held: true,
    threshold: { shape: 'sequence', windowMs: 30000, correlationAttribute: 'order.id', text: 'within 30 seconds' },
    bindings: [
      { role: 'trigger', spanName: 'order.place', attributes: [], correlationAttribute: 'order.id' },
      {
        role: 'response',
        spanName: 'email.send',
        attributes: [{ key: 'email.template', value: 'order-confirmation' }],
        correlationAttribute: 'order.id',
      },
    ],
    lineNumber: 97,
  },
];

const specChecks: CheckItem[] = demoChecks.map((check) => ({
  checkId: check.checkId,
  shape: check.shape,
  ...(check.specName !== undefined && { specName: check.specName }),
  ...(check.specPath !== undefined && { specPath: check.specPath }),
  ...(check.criterion !== undefined && { criterion: check.criterion }),
  requirementText: check.requirementText,
  status: 'pass',
}));

function detail(check: CheckDetail, violationId: number, reason: string, spans: SpanView[], extra: Partial<ViolationDetail> = {}): ViolationDetail {
  const traceIds = [...new Set(spans.map((s) => s.traceId as string))];
  return {
    violation: {
      violationId,
      checkId: check.checkId,
      specName: 'demo-shop',
      ...(check.criterion !== undefined && { criterion: check.criterion }),
      openedAt: T0,
      reason,
      evidenceTraceCount: traceIds.length,
      evidenceSpanCount: spans.length,
    },
    check,
    evidenceTraceIds: traceIds,
    evidenceSpans: spans,
    evidenceSpanTotal: spans.length,
    missingSpanKeys: [],
    ...extra,
  };
}

const [latency, errorRate, sequence] = demoChecks as [CheckDetail, CheckDetail, CheckDetail];
const searched: AreaResult = {
  kind: 'searched',
  terms: ['payment.charge'],
  files: [{ path: 'demo/shop/src/payment.ts', matches: [{ line: 41, term: 'payment.charge' }] }],
  stoppedAtLimit: false,
};

const cases: [string, ViolationDetail, AreaResult][] = [
  [
    'latency',
    detail(latency, 5, '2 "GET /products/:id" span(s) exceeded 2 s; slowest took 3.4 s', [
      span(1, 'GET /products/:id', T0 - 9000, 2600, {
        attributes: [
          { key: 'http.route', value: '/products/:id' },
          { key: 'user.email', value: 'someone@example.com' },
        ],
      }),
      span(2, 'GET /products/:id', T0 - 7000, 3400),
    ]),
    { kind: 'no-repo-dir', terms: ['GET /products/:id', '/products/:id'] },
  ],
  [
    'error-rate',
    detail(
      errorRate,
      7,
      `13 of 25 "payment.charge" spans failed (52%) in a 30 s window covering span ends ${new Date(T0 - 29959).toISOString()} to ${new Date(T0 - 5959).toISOString()}, above the 5% ceiling`,
      Array.from({ length: 25 }, (_, i) =>
        span(i + 1, 'payment.charge', T0 - 30000 + i * 1000, 41, { status: i % 2 === 0 ? 'ERROR' : 'OK' }),
      ),
    ),
    searched,
  ],
  [
    'sequence',
    detail(
      sequence,
      9,
      '2 "order.place" span(s) had no "email.send" span within 30 s sharing order.id',
      [
        span(1, 'order.place', T0 - 40000, 12, { attributes: [{ key: 'order.id', value: 'ord-1' }] }),
        span(2, 'order.place', T0 - 35000, 15),
      ],
      { missingSpanKeys: [{ traceId: hex(0xa003, 32), spanId: hex(0xc003, 16) }] },
    ),
    { kind: 'searched', terms: ['order.place', 'email.send'], files: [], stoppedAtLimit: false },
  ],
];

function rendered(d: ViolationDetail, area: AreaResult): { md: string; config: string } {
  const spec = renderBugfixSpec(buildViolationReport(d, specChecks, area));
  const md = spec.files.find((f) => f.name === 'bugfix.md')?.content;
  const config = spec.files.find((f) => f.name === '.config.kiro')?.content;
  if (md === undefined || config === undefined) throw new Error('missing file');
  return { md, config };
}

describe('the rendered Bugfix_Spec against the Kiro_Bugfix_Sample', () => {
  it('the sample has the headings, Introduction and criterion lines this test compares against', () => {
    expect(headings(sampleMd)).toHaveLength(6);
    for (const heading of Object.keys(LINE_FORMS) as CriterionHeading[]) expectCriterionSection(sampleMd, heading, 'sample');
  });

  describe.each(cases)('%s violation', (label, d, area) => {
    const { md, config } = rendered(d, area);

    it("has the sample's headings in order, then ## Evidence and ## Suspected Area", () => {
      expect(headings(md)).toEqual([...headings(sampleMd), '## Evidence', '## Suspected Area']);
    });

    it('ends the Introduction with a Bug condition: paragraph, as the sample does', () => {
      for (const doc of [sampleMd, md]) {
        const last = paragraphs(sectionLines(doc, '## Introduction')).at(-1);
        expect(last?.[0]?.startsWith('Bug condition:')).toBe(true);
      }
    });

    it("writes every criterion line in the sample's line form for its section, one per paragraph", () => {
      for (const heading of Object.keys(LINE_FORMS) as CriterionHeading[]) expectCriterionSection(md, heading, label);
    });

    it("writes .config.kiro with the sample's keys and values and a version 5 specId", () => {
      const sample = JSON.parse(sampleConfig) as Record<string, unknown>;
      const ours = JSON.parse(config) as Record<string, unknown>;
      expect(Object.keys(sample).sort()).toEqual(['specId', 'specType', 'workflowType']);
      expect(Object.keys(ours).sort()).toEqual(Object.keys(sample).sort());
      expect(ours.workflowType).toBe(sample.workflowType);
      expect(ours.specType).toBe(sample.specType);
      expect(ours.specId).toMatch(V5_UUID);
    });
  });
});
