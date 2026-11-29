import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { loadChecks } from '../../src/hunt-server.js';
import {
  INJECTION_MARKER_PATTERN,
  QUERY_PARAMETERS,
  cursorBodyArb,
  queryCaseArb,
  requirementSetArb,
  seedPlanArb,
  seedStore,
  type SeedPlan,
} from './arbitraries.js';

const plan = (seed: number, options = {}): SeedPlan =>
  fc.sample(seedPlanArb(options).filter((p) => p.steps.some((s) => s.status === 'violation')), { numRuns: 1, seed })[0]!;

describe('test generators', () => {
  it('seeds a store that opens and holds Violations with their evidence', () => {
    const seeded = seedStore(plan(42));
    try {
      const violations = seeded.violations();
      expect(violations.length).toBeGreaterThan(0);
      const snapshot = seeded.store.reader.violationSnapshot();
      expect(snapshot.maxId).toBe(violations[violations.length - 1]!.id);
      for (const v of violations) {
        expect(seeded.store.reader.violation(v.id)?.checkId).toBe(v.checkId);
      }
      expect(seeded.heldChecks.length).toBeGreaterThan(0);
      expect(seeded.store.reader.storedChecks()).toHaveLength(seeded.plan.checks.length);
    } finally {
      seeded.store.close();
    }
  });

  it('marks every adversarial reason with a unique marker', () => {
    const p = plan(7, { adversarial: true });
    const reasons = p.steps.map((s) => s.reason);
    for (const r of reasons) expect(r).toMatch(INJECTION_MARKER_PATTERN);
    expect(new Set(reasons.map((r) => r.match(/INJ-\d+ /)![0])).size).toBe(reasons.length);
  });

  it('labels each requirement statement with the outcome loadChecks gives it', () => {
    fc.assert(
      fc.property(requirementSetArb, (set) => {
        const loaded = loadChecks('/specs', set.bindingsJson, () => set.markdown, () => ['requirements.md']);
        if ('type' in loaded) throw new Error(loaded.message);
        const kinds = set.groups.flat().map((s) => s.kind);
        const count = (k: string): number => kinds.filter((x) => x === k).length;
        expect(loaded.checks.map((c) => c.type).sort()).toEqual(
          kinds.filter((k) => k === 'latency' || k === 'error-rate' || k === 'sequence').sort(),
        );
        expect(loaded.counts.unobservable).toBe(count('unobservable'));
        expect(loaded.counts.unbound).toBe(count('unbound'));
        expect(loaded.counts.parseErrors).toBe(count('parse-error'));
        expect(loaded.counts.compileErrors).toBe(count('compile-error'));
      }),
      { numRuns: 50 },
    );
  });

  it('builds query cases whose offending list names only parameters in the query', () => {
    fc.assert(
      fc.property(fc.constantFrom('checks' as const, 'violations' as const, 'trace' as const).chain(queryCaseArb), (c) => {
        const names = [...new URLSearchParams(c.search).keys()];
        for (const name of c.offending) expect(names).toContain(name);
        for (const name of names) {
          if (!QUERY_PARAMETERS[c.endpoint].includes(name)) expect(c.offending).toContain(name);
        }
      }),
      { numRuns: 50 },
    );
  });

  it('builds cursor bodies that survive a JSON round trip', () => {
    fc.assert(
      fc.property(cursorBodyArb, (body) => {
        expect(JSON.parse(JSON.stringify(body))).toEqual(body);
      }),
      { numRuns: 50 },
    );
  });
});
