import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { checkItem, heldIndex, violationDetail, type ViewContext } from '../../src/api/views.js';
import { buildViolationReport } from '../../src/bugfix/report.js';
import { TEMPLATE } from '../../src/bugfix/template.js';
import { renderBugfixSpec } from '../../src/bugfix/writer.js';
import { specNameOf } from '../../src/spec-name.js';
import type { ViolationRecord } from '../../src/store/store.js';
import { seedPlanArb, seedStore, type SeedPlan } from '../api/arbitraries.js';

// Feature: bugfix-and-mcp, Property 20: Every evidence identifier written belongs to the Violation
// **Validates: Requirements 11.12**

const CWD = '/abs/repo';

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

const keyOf = (traceId: string, spanId: string): string => `${traceId}/${spanId}`;

function asId(value: Json | undefined): string {
  expect(typeof value).toBe('string');
  return value as string;
}

interface Case {
  plan: SeedPlan;
  pick: number;
}

// Several checks and many evidence steps over one shared pool of trace ids and span keys, so
// Violations share identifiers and stored spans exist that belong to no chosen Violation.
const caseArb: fc.Arbitrary<Case> = fc.record({
  plan: fc.boolean().chain((adversarial) =>
    seedPlanArb({ adversarial, maxChecks: 4, maxSpans: 30, maxSteps: 16, maxEvidencePerStep: 8 }),
  ),
  pick: fc.nat(),
});

function check({ plan, pick }: Case): void {
  const seeded = seedStore(plan);
  try {
    const violations = seeded.violations();
    fc.pre(violations.length > 0);
    const target: ViolationRecord = violations[pick % violations.length]!;

    const ctx: ViewContext = { reader: seeded.store.reader, held: heldIndex(seeded.heldChecks), cwd: CWD };
    const row = seeded.store.reader.violation(target.id)!;
    const detail = violationDetail(row, ctx);
    const targetCheck = plan.checks.find((c) => c.id === target.checkId)!;
    const specOf = (path: string | undefined): string | undefined => (path === undefined ? undefined : specNameOf(path));
    const specName = specOf(targetCheck.metadata.filePath);
    const specChecks = seeded.heldChecks
      .filter((c) => specOf(c.metadata.filePath) === specName)
      .map((c) => checkItem(c, seeded.store.reader, CWD));
    const report = buildViolationReport(detail, specChecks, { kind: 'no-repo-dir', terms: [] });
    const md = renderBugfixSpec(report).files.find((f) => f.name === 'bugfix.md')!.content;

    const ownTraces = new Set(target.evidenceTraceIds);
    const ownKeys = new Set(target.evidenceSpanKeys.map((k) => keyOf(k.traceId, k.spanId)));
    const ownSpanIds = new Set(target.evidenceSpanKeys.map((k) => k.spanId));

    // Every identifier in the Evidence_Block is the Violation's own.
    const block = evidenceBlock(md);
    for (const t of block.traces as { traceId: Json }[]) expect(ownTraces.has(asId(t.traceId))).toBe(true);
    const listed = [...(block.spans as Record<string, Json>[]), ...(block.missingSpanKeys as Record<string, Json>[])];
    for (const s of listed) {
      const traceId = asId(s.traceId);
      expect(ownTraces.has(traceId)).toBe(true);
      expect(ownKeys.has(keyOf(traceId, asId(s.spanId)))).toBe(true);
    }
    for (const s of block.spans as Record<string, Json>[]) expect(s).not.toHaveProperty('parentSpanId');

    // No identifier of another Violation, of a span outside the evidence, or of a parent span
    // appears anywhere in bugfix.md, unless it is also one of this Violation's own.
    const foreignTraces = new Set<string>();
    const foreignSpanIds = new Set<string>();
    for (const v of violations) {
      for (const id of v.evidenceTraceIds) foreignTraces.add(id);
      for (const k of v.evidenceSpanKeys) {
        foreignTraces.add(k.traceId);
        foreignSpanIds.add(k.spanId);
      }
    }
    for (const s of plan.spans) {
      foreignTraces.add(s.traceId);
      foreignSpanIds.add(s.spanId);
      if (s.parentSpanId !== undefined) foreignSpanIds.add(s.parentSpanId);
    }
    for (const id of foreignTraces) if (!ownTraces.has(id)) expect(md).not.toContain(id);
    for (const id of foreignSpanIds) if (!ownSpanIds.has(id)) expect(md).not.toContain(id);
  } finally {
    seeded.store.close();
  }
}

describe('Property 20: every evidence identifier written belongs to the Violation', () => {
  it('holds for any Violation in a seeded store with shared identifiers', () => {
    fc.assert(fc.property(caseArb, check), { numRuns: 100 });
  });
});
