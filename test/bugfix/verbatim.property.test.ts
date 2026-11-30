import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import type { CheckDetail, CheckItem, SpanView, ThresholdView, ViolationDetail } from '../../src/api/types.js';
import { bugfixFolderName } from '../../src/bugfix/folder.js';
import { buildViolationReport, type AreaResult } from '../../src/bugfix/report.js';
import { TEMPLATE } from '../../src/bugfix/template.js';
import { renderBugfixSpec } from '../../src/bugfix/writer.js';

// Feature: bugfix-and-mcp, Property 16: The requirement text is written verbatim
// **Validates: Requirements 11.1, 11.11**

// A requirement is one line in requirements.md, so its text never holds a line break.
const noBreak = (s: string): boolean => !/[\r\n]/.test(s);

const special = fc.constantFrom(
  '`', '``', '```', '"', "'", '*', '**', '_', '#', '>', '> ', '<b>', '[x](y)', '|', '\\', '~', '$', '&amp;',
  '{', '}', '%', 'é', 'ü', 'ß', '漢字', 'Привет', 'שלום', '🎃', '👻', '—', '–', '…', '\u00a0', '\u200b', '\t',
);

const fragment = fc
  .array(
    fc.oneof(
      special,
      fc.stringMatching(/^[a-z]{1,8}$/),
      fc.string({ unit: 'grapheme', maxLength: 6 }),
      fc.string({ unit: 'binary', maxLength: 4 }),
    ),
    { minLength: 1, maxLength: 6 },
  )
  .map((parts) => parts.join(' '))
  .filter(noBreak);

const requirementText = fc.oneof(
  fc.tuple(fragment, fragment).map(([t, r]) => `WHEN ${t} THE SYSTEM SHALL ${r} within 2 seconds`),
  fc.tuple(fragment, fragment).map(([t, r]) => `IF ${t}, THEN THE SYSTEM SHALL ${r}`),
  fc.tuple(fragment, fragment).map(([t, r]) => `WHILE ${t}, THE SYSTEM SHALL ${r}`),
  fc.tuple(fragment, fragment).map(([t, r]) => `WHERE ${t}, THE SYSTEM SHALL ${r}`),
  fc.tuple(fragment, fragment).map(([s, r]) => `THE ${s} SHALL ${r}`),
  fragment,
);

const threshold: fc.Arbitrary<ThresholdView> = fc.oneof(
  fc.integer({ min: 1, max: 600_000 }).map((maxMs) => ({ shape: 'latency' as const, maxMs, text: 'within' })),
  fc.record({
    shape: fc.constant('error-rate' as const),
    ceilingPercent: fc.integer({ min: 1, max: 99 }),
    windowMs: fc.integer({ min: 1000, max: 600_000 }),
    minRequestCount: fc.integer({ min: 1, max: 100 }),
    text: fc.constant('of requests'),
  }),
  fc.record(
    {
      shape: fc.constant('sequence' as const),
      windowMs: fc.integer({ min: 1000, max: 600_000 }),
      correlationAttribute: fc.constantFrom('order.id', 'cart.id'),
      text: fc.constant('within'),
    },
    { requiredKeys: ['shape', 'windowMs', 'text'] },
  ),
);

const optionalText = (arb: fc.Arbitrary<string>) => fc.option(arb, { nil: undefined });

const span: fc.Arbitrary<SpanView> = fc
  .record({
    traceId: fc.stringMatching(/^[0-9a-f]{32}$/),
    spanId: fc.stringMatching(/^[0-9a-f]{16}$/),
    spanName: fragment,
    startTime: fc.integer({ min: 0, max: 1_000_000 }),
    durationMs: fc.integer({ min: 0, max: 100_000 }),
    status: fc.constantFrom('OK', 'ERROR', 'UNSET'),
    value: fragment,
  })
  .map(({ startTime, durationMs, value, ...rest }) => ({
    ...rest,
    startTime,
    endTime: startTime + durationMs,
    durationMs,
    attributes: [{ key: 'http.route', value }],
  }));

const scenario = fc.record({
  text: requirementText,
  threshold,
  specName: optionalText(fc.oneof(fc.stringMatching(/^[a-z][a-z-]{0,20}$/), fragment)),
  specPath: optionalText(fragment.map((s) => `.kiro/specs/${s}/requirements.md`)),
  criterion: optionalText(fc.tuple(fc.nat(30), fc.nat(30)).map(([a, b]) => `${a + 1}.${b + 1}`)),
  lineNumber: fc.option(fc.integer({ min: 1, max: 5000 }), { nil: undefined }),
  violationId: fc.integer({ min: 1, max: 1_000_000 }),
  openedAt: fc.integer({ min: 0, max: 4_000_000_000_000 }),
  closedAfter: fc.option(fc.integer({ min: 1, max: 1_000_000 }), { nil: undefined }),
  reason: fragment,
  spans: fc.array(span, { maxLength: 4 }),
  others: fc.array(requirementText, { maxLength: 3 }),
});

type Scenario = typeof scenario extends fc.Arbitrary<infer T> ? T : never;

function detailOf(s: Scenario): ViolationDetail {
  const check: CheckDetail = {
    checkId: 'req-v',
    shape: s.threshold.shape,
    ...(s.specName !== undefined && { specName: s.specName }),
    ...(s.specPath !== undefined && { specPath: s.specPath }),
    ...(s.criterion !== undefined && { criterion: s.criterion }),
    requirementText: s.text,
    held: true,
    threshold: s.threshold,
    bindings: [{ role: 'span', spanName: 'op', attributes: [] }],
    ...(s.lineNumber !== undefined && { lineNumber: s.lineNumber }),
  };
  return {
    violation: {
      violationId: s.violationId,
      checkId: check.checkId,
      ...(s.specName !== undefined && { specName: s.specName }),
      ...(s.criterion !== undefined && { criterion: s.criterion }),
      openedAt: s.openedAt,
      ...(s.closedAfter !== undefined && { closedAt: s.openedAt + s.closedAfter }),
      reason: s.reason,
      evidenceTraceCount: new Set(s.spans.map((x) => x.traceId)).size,
      evidenceSpanCount: s.spans.length,
    },
    check,
    evidenceTraceIds: [...new Set(s.spans.map((x) => x.traceId as string))],
    evidenceSpans: s.spans,
    evidenceSpanTotal: s.spans.length,
    missingSpanKeys: [],
  };
}

function othersOf(s: Scenario): CheckItem[] {
  return s.others.map((requirementText, i) => ({
    checkId: `req-o${i}`,
    shape: 'latency',
    ...(s.specName !== undefined && { specName: s.specName }),
    criterion: `9.${i + 1}`,
    requirementText,
    status: 'pass',
  }));
}

const area: AreaResult = { kind: 'no-repo-dir', terms: ['op'] };

describe('Property 16: the requirement text is written verbatim', () => {
  it('writes the exact text on the > line after the Spec_Path and Criterion_Number, in the named folder', () => {
    fc.assert(
      fc.property(scenario, (s) => {
        const report = buildViolationReport(detailOf(s), othersOf(s), area);
        const rendered = renderBugfixSpec(report);
        const bugfix = rendered.files.find((f) => f.name === 'bugfix.md');
        expect(bugfix).toBeDefined();
        const lines = bugfix!.content.split('\n');

        const heading = TEMPLATE.intro.violatedRequirement(s.criterion, s.specPath, s.lineNumber);
        const at = lines.indexOf(heading);
        expect(at).toBeGreaterThanOrEqual(0);
        if (s.criterion !== undefined) expect(heading).toContain(`criterion ${s.criterion}`);
        if (s.specPath !== undefined) expect(heading).toContain(s.specPath);
        expect(lines[at + 1]).toBe('');
        expect(lines[at + 2]).toBe(`> ${s.text}`);
        expect(lines[at + 2]!.slice(2)).toBe(s.text);

        expect(rendered.folder).toBe(bugfixFolderName(s.specName, s.criterion, s.violationId));
      }),
      { numRuns: 200 },
    );
  });
});
