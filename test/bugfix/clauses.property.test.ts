import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import type { CheckDetail, CheckItem, CheckShape, ThresholdView, ViolationDetail } from '../../src/api/types.js';
import { buildViolationReport } from '../../src/bugfix/report.js';
import { renderBugfixSpec } from '../../src/bugfix/writer.js';
import { extractTimingConstraint } from '../../src/ears/parser.js';

// Feature: bugfix-and-mcp, Property 18: Expected and Unchanged lines restate the parsed clauses
// **Validates: Requirements 11.3, 11.4**

type Keyword = 'WHEN' | 'IF' | 'WHILE' | 'WHERE' | 'none';

interface Statement {
  shape: CheckShape;
  keyword: Keyword;
  condition: string;
  system: string;
  response: string;
  threshold: ThresholdView;
  text: string;
}

// Lowercase words with no EARS keyword inside them, and no commas, so each clause parses as generated.
const WORDS = ['a', 'the', 'shopper', 'opens', 'cart', 'page', 'order', 'is', 'placed', 'stock', 'low', 'guest', 'mode', 'on', 'user', 'signs', 'in'];
const SYSTEMS = ['system', 'shop', 'payment gateway', 'Demo_Shop'];
const UNIT_MS = { ms: 1, milliseconds: 1, s: 1000, seconds: 1000, m: 60_000, minutes: 60_000 } as const;

const conditionArb = fc.array(fc.constantFrom(...WORDS), { minLength: 1, maxLength: 5 }).map((w) => w.join(' '));

const statementArb: fc.Arbitrary<Statement> = fc
  .record({
    shape: fc.constantFrom<CheckShape>('latency', 'error-rate', 'sequence'),
    keyword: fc.constantFrom<Keyword>('WHEN', 'IF', 'WHILE', 'WHERE', 'none'),
    condition: conditionArb,
    system: fc.constantFrom(...SYSTEMS),
    amount: fc.integer({ min: 1, max: 900 }),
    unit: fc.constantFrom(...(Object.keys(UNIT_MS) as (keyof typeof UNIT_MS)[])),
    percent: fc.integer({ min: 1, max: 50 }),
    windowSeconds: fc.integer({ min: 1, max: 600 }),
  })
  .map(({ shape, keyword, condition, system, amount, unit, percent, windowSeconds }) => {
    let response: string;
    let threshold: ThresholdView;
    switch (shape) {
      case 'latency':
        response = `respond within ${amount} ${unit}`;
        threshold = { shape, maxMs: amount * UNIT_MS[unit], text: `within ${amount} ${unit}` };
        break;
      case 'error-rate':
        response = `keep the failure rate of ${system} calls below ${percent}% over any ${windowSeconds}-second window`;
        threshold = {
          shape,
          ceilingPercent: percent,
          windowMs: windowSeconds * 1000,
          minRequestCount: 20,
          text: `below ${percent}% over ${windowSeconds}-second`,
        };
        break;
      case 'sequence':
        response = `send a confirmation email within ${amount} ${unit}`;
        threshold = { shape, windowMs: amount * UNIT_MS[unit], text: `within ${amount} ${unit}` };
        break;
    }
    const main = `THE ${system} SHALL ${response}`;
    const text =
      keyword === 'none'
        ? main
        : keyword === 'IF'
          ? `IF ${condition}, THEN ${main}`
          : `${keyword} ${condition}, ${main}`;
    return { shape, keyword, condition, system, response, threshold, text };
  });

const otherArb = fc.record({
  statement: statementArb,
  criterion: fc.option(fc.tuple(fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 12 })), { nil: undefined }),
});

const scenarioArb = fc.record({
  violated: statementArb,
  specName: fc.option(fc.constantFrom('demo-shop', 'billing', 'team/payments'), { nil: undefined }),
  criterion: fc.option(fc.constantFrom('1.1', '6.2', '12.3'), { nil: undefined }),
  others: fc.uniqueArray(otherArb, {
    maxLength: 6,
    selector: (o) => (o.criterion === undefined ? Symbol() : `${o.criterion[0]}.${o.criterion[1]}`),
  }),
  checkIds: fc.uniqueArray(fc.integer({ min: 1, max: 9999 }), { minLength: 7, maxLength: 7 }),
  seed: fc.integer(),
});

function bindingsFor(shape: CheckShape): CheckDetail['bindings'] {
  return shape === 'sequence'
    ? [
        { role: 'trigger', spanName: 'order.place', attributes: [] },
        { role: 'response', spanName: 'email.send', attributes: [] },
      ]
    : [{ role: 'span', spanName: 'op.run', attributes: [] }];
}

function expectedCondition(s: Statement): string {
  if (s.keyword !== 'none') return s.condition;
  switch (s.shape) {
    case 'latency':
      return `the ${s.system} runs`;
    case 'error-rate':
      return `the ${s.system} handles calls`;
    case 'sequence':
      return 'the trigger event happens';
  }
}

function section(md: string, heading: string, next: string): string[] {
  const start = md.indexOf(`\n${heading}\n`);
  const end = md.indexOf(`\n${next}\n`);
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  return md
    .slice(start + heading.length + 2, end)
    .split('\n\n')
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

/** Reads the threshold back out of a restated response. */
function thresholdOf(shape: CheckShape, line: string): Record<string, number> {
  if (shape === 'error-rate') {
    const m = line.match(/below (\d+)% over any (\d+)-second window$/);
    expect(m).not.toBeNull();
    return { ceilingPercent: Number(m![1]), windowMs: Number(m![2]) * 1000 };
  }
  const timing = extractTimingConstraint(line);
  expect(timing).not.toBeNull();
  const ms = timing!.value * UNIT_MS[timing!.unit];
  return shape === 'latency' ? { maxMs: ms } : { windowMs: ms };
}

function shuffle<T>(items: T[], seed: number): T[] {
  const out = [...items];
  let s = seed >>> 0;
  for (let i = out.length - 1; i > 0; i--) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

describe('Property 18: Expected and Unchanged lines restate the parsed clauses', () => {
  it('restates the violated clauses with the threshold, and each other check once in criterion order', () => {
    fc.assert(
      fc.property(scenarioArb, ({ violated, specName, criterion, others, checkIds, seed }) => {
        const checkId = `req-${checkIds[0]}`;
        const check: CheckDetail = {
          checkId,
          shape: violated.shape,
          ...(specName !== undefined && { specName, specPath: `.kiro/specs/${specName}/requirements.md` }),
          ...(criterion !== undefined && { criterion }),
          requirementText: violated.text,
          held: true,
          threshold: violated.threshold,
          bindings: bindingsFor(violated.shape),
          lineNumber: 10,
        };
        const otherItems: CheckItem[] = others.map((o, i) => ({
          checkId: `req-${checkIds[i + 1]}`,
          shape: o.statement.shape,
          ...(specName !== undefined && { specName }),
          ...(o.criterion !== undefined && { criterion: `${o.criterion[0]}.${o.criterion[1]}` }),
          requirementText: o.statement.text,
          status: 'pass',
        }));
        const selfItem: CheckItem = {
          checkId,
          shape: check.shape,
          ...(specName !== undefined && { specName }),
          ...(criterion !== undefined && { criterion }),
          requirementText: check.requirementText,
          status: 'violation',
        };
        const detail: ViolationDetail = {
          violation: {
            violationId: 3,
            checkId,
            ...(specName !== undefined && { specName }),
            ...(criterion !== undefined && { criterion }),
            openedAt: Date.UTC(2026, 10, 28),
            reason: 'violated',
            evidenceTraceCount: 0,
            evidenceSpanCount: 0,
          },
          check,
          evidenceTraceIds: [],
          evidenceSpans: [],
          evidenceSpanTotal: 0,
          missingSpanKeys: [],
        };
        const report = buildViolationReport(detail, shuffle([...otherItems, selfItem], seed), {
          kind: 'no-repo-dir',
          terms: [],
        });
        const md = renderBugfixSpec(report).files.find((f) => f.name === 'bugfix.md')!.content;

        const expectedLines = section(md, '### Expected Behavior (Correct)', '### Unchanged Behavior (Regression Prevention)');
        expect(expectedLines).toEqual([
          `2.1 WHEN ${expectedCondition(violated)} THEN the system SHALL ${violated.response}`,
        ]);
        const t = violated.threshold;
        const restated = thresholdOf(violated.shape, expectedLines[0]!);
        if (t.shape === 'latency') expect(restated).toEqual({ maxMs: t.maxMs });
        if (t.shape === 'error-rate') expect(restated).toEqual({ ceilingPercent: t.ceilingPercent, windowMs: t.windowMs });
        if (t.shape === 'sequence') expect(restated).toEqual({ windowMs: t.windowMs });

        const ordered = otherItems
          .map((item, i) => ({ item, statement: others[i]!.statement, key: others[i]!.criterion }))
          .sort((a, b) => {
            if (a.key === undefined || b.key === undefined) {
              if (a.key !== b.key) return a.key === undefined ? 1 : -1;
              return a.item.checkId < b.item.checkId ? -1 : a.item.checkId > b.item.checkId ? 1 : 0;
            }
            return a.key[0] - b.key[0] || a.key[1] - b.key[1];
          });
        const unchanged = section(md, '### Unchanged Behavior (Regression Prevention)', '## Evidence');
        if (ordered.length === 0) {
          const spec = specName === undefined ? 'this spec' : `the ${specName} spec`;
          expect(unchanged).toEqual([
            `3.1 WHEN any other requirement of ${spec} applies THEN the system SHALL CONTINUE TO meet it`,
          ]);
        } else {
          expect(unchanged).toEqual(
            ordered.map(({ item, statement }, i) => {
              const condition = statement.keyword === 'none' ? `the ${statement.system} runs` : statement.condition;
              const suffix = item.criterion === undefined ? '(unnumbered criterion)' : `(criterion ${item.criterion})`;
              return `3.${i + 1} WHEN ${condition} THEN the system SHALL CONTINUE TO ${statement.response} ${suffix}`;
            }),
          );
        }
      }),
      { numRuns: 200 },
    );
  });
});
