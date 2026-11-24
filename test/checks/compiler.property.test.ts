import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import {
  classifyRequirement,
  compileRequirements,
  compileLatencyCheck,
  compileErrorRateCheck,
  compileSequenceCheck,
} from '../../src/checks/compiler.js';
import { parseRequirements } from '../../src/ears/parser.js';
import type { Requirement, EARSPattern, TimingConstraint, TimeUnit } from '../../src/ears/types.js';
import type { BindingFile, CompiledCheck, SpanBinding } from '../../src/checks/types.js';

// Feature: ears-compiler, Property 6: Check shape classification
// **Validates: Requirements 5.1, 5.2, 5.3, 5.4, 5.5**

describe('Check Compiler Property Tests', () => {
  // Helper arbitraries
  const timeUnitArb = fc.constantFrom<TimeUnit>('ms', 'milliseconds', 's', 'seconds', 'm', 'minutes');

  const timingConstraintArb = fc.record({
    value: fc.integer({ min: 1, max: 3600 }),
    unit: timeUnitArb,
    rawText: fc.string(),
  }) as fc.Arbitrary<TimingConstraint>;

  const patternArb = fc.constantFrom<EARSPattern>(
    'ubiquitous',
    'event-driven',
    'state-driven',
    'unwanted-event',
    'optional-feature',
    'complex'
  );

  // Key words start with "kx" so they never collide with filler words, completion
  // verbs, or the fixed error-rate wording.
  const keyWordArb = fc.stringMatching(/^kx[a-z]{1,6}$/);
  const keyArb = fc.array(keyWordArb, { minLength: 1, maxLength: 3 }).map(w => w.join(' '));
  const fillerArb = fc
    .array(fc.constantFrom('a', 'the', 'customer', 'new', 'each', 'is', 'placed', 'opens'), { maxLength: 4 })
    .map(w => w.join(' '));

  // A clause with the key somewhere inside it, never equal to the whole clause.
  function embed(key: string): fc.Arbitrary<string> {
    return fc
      .tuple(fillerArb, fillerArb)
      .filter(([before, after]) => before.length + after.length > 0)
      .map(([before, after]) => [before, key, after].filter(Boolean).join(' '));
  }

  interface Scenario {
    req: Requirement;
    bindings: BindingFile;
    expected: { shape: 'latency' | 'error-rate' | 'sequence'; spanNames: string[] };
  }

  const genericSystemArb = fc.constantFrom('system', 'service', 'the system', 'System');

  function bindingFor(...entries: [string, SpanBinding][]): BindingFile {
    const bindings: BindingFile = { version: '1.0', bindings: {} };
    for (const [key, binding] of entries) bindings.bindings[key] = binding;
    return bindings;
  }

  // Latency with a WHEN clause: operation from the trigger, system generic.
  const whenLatencyArb: fc.Arbitrary<Scenario> = fc
    .record({
      key: keyArb,
      system: genericSystemArb,
      verb: fc.constantFrom('respond', 'complete', 'return', 'finish', 'load'),
      timing: timingConstraintArb,
      line: fc.integer({ min: 1, max: 1000 }),
    })
    .chain(r =>
      embed(r.key).map(when => ({
        req: {
          id: `when-latency-${r.line}`,
          pattern: 'event-driven' as EARSPattern,
          clauses: { when, system: r.system, response: r.verb, timingConstraint: r.timing },
          metadata: { lineNumber: r.line },
        },
        bindings: bindingFor([r.key, { spanName: 'op.trigger' }]),
        expected: { shape: 'latency' as const, spanNames: ['op.trigger'] },
      }))
    );

  // Latency without a trigger: operation from the system name.
  const systemLatencyArb: fc.Arbitrary<Scenario> = fc
    .record({ key: keyArb, timing: timingConstraintArb, line: fc.integer({ min: 1, max: 1000 }) })
    .chain(r =>
      embed(r.key).map(system => ({
        req: {
          id: `latency-${r.line}`,
          pattern: 'ubiquitous' as EARSPattern,
          clauses: { system, response: 'respond', timingConstraint: r.timing },
          metadata: { lineNumber: r.line },
        },
        bindings: bindingFor([r.key, { spanName: 'op.system' }]),
        expected: { shape: 'latency' as const, spanNames: ['op.system'] },
      }))
    );

  const latencyScenarioArb = fc.oneof(whenLatencyArb, systemLatencyArb);

  // Error rate: key inside the response, system generic.
  const errorRateScenarioArb: fc.Arbitrary<Scenario> = fc
    .record({
      key: keyArb,
      system: genericSystemArb,
      pct: fc.integer({ min: 1, max: 99 }),
      mins: fc.integer({ min: 1, max: 60 }),
      line: fc.integer({ min: 1, max: 1000 }),
    })
    .map(r => ({
      req: {
        id: `error-rate-${r.line}`,
        pattern: 'ubiquitous' as EARSPattern,
        clauses: {
          system: r.system,
          response: `keep the failure rate of ${r.key} requests below ${r.pct}% over ${r.mins} minutes`,
        },
        metadata: { lineNumber: r.line },
      },
      bindings: bindingFor([r.key, { spanName: 'op.errors', errorCondition: { attribute: 'http.status_code', gte: 500 } }]),
      expected: { shape: 'error-rate' as const, spanNames: ['op.errors'] },
    }));

  // Sequence: one key inside the trigger, a different key inside a non-completion response.
  const sequenceScenarioArb: fc.Arbitrary<Scenario> = fc
    .record({
      triggerKey: keyArb,
      responseKey: keyArb,
      system: genericSystemArb,
      verb: fc.constantFrom('send', 'publish', 'emit', 'record'),
      timing: timingConstraintArb,
      line: fc.integer({ min: 1, max: 1000 }),
    })
    .filter(r => !r.triggerKey.includes(r.responseKey) && !r.responseKey.includes(r.triggerKey))
    .chain(r =>
      fc.tuple(embed(r.triggerKey), fillerArb).map(([when, filler]) => ({
        req: {
          id: `sequence-${r.line}`,
          pattern: 'event-driven' as EARSPattern,
          clauses: {
            when,
            system: r.system,
            response: [r.verb, filler, r.responseKey].filter(Boolean).join(' '),
            timingConstraint: r.timing,
          },
          metadata: { lineNumber: r.line },
        },
        bindings: bindingFor(
          [r.triggerKey, { spanName: 'op.trigger' }],
          [r.responseKey, { spanName: 'op.response' }]
        ),
        expected: { shape: 'sequence' as const, spanNames: ['op.trigger', 'op.response'] },
      }))
    );

  const scenarioArb = fc.oneof(latencyScenarioArb, errorRateScenarioArb, sequenceScenarioArb);
  // Bindings an unobservable requirement could plausibly reference.
  const unrelatedBindings = bindingFor(['security', { spanName: 'sec' }], ['quality', { spanName: 'qa' }]);

  // Generate unobservable requirement (no pattern match)
  const unobservableRequirementArb = fc.record({
    id: fc.string({ minLength: 1 }),
    pattern: patternArb,
    clauses: fc.record({
      system: fc.constant('test system'),
      response: fc.constantFrom('maintain security', 'ensure quality', 'be reliable'),
    }),
    metadata: fc.record({
      lineNumber: fc.integer({ min: 1, max: 1000 }),
    }),
  }) as fc.Arbitrary<Requirement>;


  function spanNamesOf(check: CompiledCheck): string[] {
    switch (check.type) {
      case 'latency':
      case 'error-rate':
        return [check.spanBinding.spanName];
      case 'sequence':
        return [check.triggerEvent.spanName, check.responseEvent.spanName];
    }
  }

  describe('Property 6: Check shape classification', () => {
    it('should classify each requirement as exactly one shape or unobservable', () => {
      fc.assert(
        fc.property(
          fc.oneof(
            scenarioArb,
            unobservableRequirementArb.map(req => ({ req, bindings: unrelatedBindings }))
          ),
          ({ req, bindings }) => {
            const classification = classifyRequirement(req, bindings);
            const kinds = ['observable', 'unbound', 'ambiguous'].filter(k => k in classification);
            expect(kinds).toHaveLength(1);

            if ('observable' in classification) {
              if (classification.observable) {
                expect(['latency', 'error-rate', 'sequence']).toContain(classification.shape);
              } else {
                expect(classification.reason.length).toBeGreaterThan(0);
              }
            }
          }
        ),
        { numRuns: 100 }
      );
    });

    it('classifies short keys inside longer clauses as the expected shape', () => {
      fc.assert(
        fc.property(scenarioArb, ({ req, bindings, expected }) => {
          expect(classifyRequirement(req, bindings)).toEqual({
            observable: true,
            shape: expected.shape,
          });
        }),
        { numRuns: 200 }
      );
    });

    it('compiles each scenario against the span names of the embedded keys', () => {
      fc.assert(
        fc.property(scenarioArb, ({ req, bindings, expected }) => {
          const result = compileRequirements({ requirements: [req], bindings });
          expect(result.errors).toEqual([]);
          expect(result.unbound).toEqual([]);
          expect(result.checks).toHaveLength(1);
          expect(result.checks[0].type).toBe(expected.shape);
          expect(spanNamesOf(result.checks[0])).toEqual(expected.spanNames);
        }),
        { numRuns: 200 }
      );
    });

    it('a scenario with its bindings removed is unbound and never names a generic system', () => {
      fc.assert(
        fc.property(scenarioArb, ({ req, expected }) => {
          const classification = classifyRequirement(req, { version: '1.0', bindings: {} });
          expect(classification).toMatchObject({ unbound: true });
          if ('unbound' in classification) {
            // One missing phrase per measured span: the system name is never required here.
            expect(classification.missingBindings).toHaveLength(expected.spanNames.length);
            for (const missing of classification.missingBindings) {
              expect(['system', 'service', 'the system']).not.toContain(missing.toLowerCase());
            }
          }
        }),
        { numRuns: 100 }
      );
    });
  });

  // Feature: ears-compiler, Property 7: Unobservable requirements include reasons
  // **Validates: Requirements 5.6, 9.3**

  describe('Property 7: Unobservable requirements include reasons', () => {
    it('should provide non-empty reason for unobservable requirements', () => {
      fc.assert(
        fc.property(unobservableRequirementArb, req => {
          const classification = classifyRequirement(req, unrelatedBindings);
          expect(classification).toMatchObject({ observable: false });
          if ('observable' in classification && !classification.observable) {
            expect(classification.reason.length).toBeGreaterThan(0);
          }
        }),
        { numRuns: 100 }
      );
    });
  });

  // Feature: ears-compiler, Property 8: Compiled check completeness
  // **Validates: Requirements 6.1, 6.2, 6.3**

  describe('Property 8: Compiled check completeness', () => {
    it('should produce complete latency checks with all required fields', () => {
      fc.assert(
        fc.property(latencyScenarioArb, ({ req, bindings }) => {
          const result = compileLatencyCheck(req, bindings);
          expect(result.type).toBe('latency');
          if (result.type === 'latency') {
            expect(result.id).toBeTruthy();
            expect(result.threshold.value).toBeGreaterThan(0);
            expect(result.threshold.unit).toBeTruthy();
            expect(result.spanBinding.spanName).toBeTruthy();
            expect(result.metadata.requirementId).toBe(req.id);
          }
        }),
        { numRuns: 100 }
      );
    });

    it('should produce complete error-rate checks with all required fields', () => {
      fc.assert(
        fc.property(errorRateScenarioArb, ({ req, bindings }) => {
          const result = compileErrorRateCheck(req, bindings);
          expect(result.type).toBe('error-rate');
          if (result.type === 'error-rate') {
            expect(result.id).toBeTruthy();
            expect(result.thresholdPercentage).toBeGreaterThanOrEqual(0);
            expect(result.thresholdPercentage).toBeLessThanOrEqual(100);
            expect(result.timeWindow.value).toBeGreaterThan(0);
            expect(result.minRequestCount).toBeGreaterThan(0);
            expect(result.spanBinding.spanName).toBeTruthy();
            expect(result.errorCondition).toBeTruthy();
            expect(result.metadata.requirementId).toBe(req.id);
          }
        }),
        { numRuns: 100 }
      );
    });

    it('should produce complete sequence checks with all required fields', () => {
      fc.assert(
        fc.property(sequenceScenarioArb, ({ req, bindings }) => {
          const result = compileSequenceCheck(req, bindings);
          expect(result.type).toBe('sequence');
          if (result.type === 'sequence') {
            expect(result.id).toBeTruthy();
            expect(result.triggerEvent.spanName).toBeTruthy();
            expect(result.responseEvent.spanName).toBeTruthy();
            expect(result.timeWindow.value).toBeGreaterThan(0);
            expect(result.metadata.requirementId).toBe(req.id);
          }
        }),
        { numRuns: 100 }
      );
    });
  });

  // Feature: ears-compiler, Property 10: Metadata traceability
  // **Validates: Requirements 11.1, 11.2, 11.3, 11.4, 11.5**

  describe('Property 10: Metadata traceability', () => {
    it('should preserve traceability fields from requirement to check', () => {
      fc.assert(
        fc.property(
          scenarioArb,
          fc.option(fc.string(), { nil: undefined }),
          fc.option(fc.string(), { nil: undefined }),
          ({ req: baseReq, bindings }, filePath, reqNumber) => {
            const req: Requirement = {
              ...baseReq,
              metadata: { ...baseReq.metadata, filePath, requirementNumber: reqNumber },
            };

            const result = compileRequirements({ requirements: [req], bindings });
            expect(result.checks).toHaveLength(1);
            const check = result.checks[0];

            expect(check.id).toBeTruthy();
            expect(check.metadata.requirementId).toBe(req.id);
            expect(check.metadata.requirementText.length).toBeGreaterThan(0);
            expect(check.metadata.lineNumber).toBe(req.metadata.lineNumber);
            expect(check.metadata.filePath).toBe(filePath);
            expect(check.metadata.requirementNumber).toBe(reqNumber);
          }
        ),
        { numRuns: 100 }
      );
    });

    // Feature: ears-compiler, Property 10: Metadata traceability (unique ids)
    // **Validates: Requirements 11.5**

    // Ids as callers realistically produce them: per-shape line ids from the scenarios,
    // ids built from requirement/criterion numbers (which repeat across files), or the
    // parser's req-N form.
    const idStyleArb = fc.constantFrom('scenario', 'numbered', 'parser-like');
    const smallNumArb = fc.integer({ min: 1, max: 3 }).map(String);
    const filePathArb = fc.option(
      fc.constantFrom('.kiro/specs/a/requirements.md', '.kiro/specs/b/requirements.md'),
      { nil: undefined }
    );

    const codeBuiltArb: fc.Arbitrary<{ req: Requirement; bindings: BindingFile }> = fc
      .record({
        scenario: scenarioArb,
        idStyle: idStyleArb,
        filePath: filePathArb,
        reqNum: smallNumArb,
        critNum: smallNumArb,
      })
      .map(({ scenario, idStyle, filePath, reqNum, critNum }) => {
        const id =
          idStyle === 'scenario'
            ? scenario.req.id
            : idStyle === 'numbered'
              ? `${reqNum}.${critNum}`
              : `req-${critNum}`;
        return {
          req: {
            ...scenario.req,
            id,
            metadata: {
              ...scenario.req.metadata,
              filePath,
              requirementNumber: reqNum,
              parentRequirement: critNum,
            },
          },
          bindings: scenario.bindings,
        };
      });

    // The same spec text parsed under several file paths: same numbers, same statements.
    const parsedSpecArb = fc
      .record({
        keys: fc.uniqueArray(keyWordArb, { minLength: 1, maxLength: 3 }),
        paths: fc.uniqueArray(
          fc.constantFrom('.kiro/specs/a/requirements.md', '.kiro/specs/b/requirements.md', 'c.md'),
          { minLength: 1, maxLength: 3 }
        ),
        seconds: fc.integer({ min: 1, max: 9 }),
      })
      .map(({ keys, paths, seconds }) => {
        const markdown = keys
          .map((k, i) => `${i + 1}. WHEN a ${k} is placed, THE system SHALL respond within ${seconds} seconds`)
          .join('\n');
        const requirements = paths.flatMap(
          filePath => parseRequirements({ markdown, filePath }).requirements
        );
        return {
          requirements,
          bindings: bindingFor(...keys.map((k): [string, SpanBinding] => [k, { spanName: `op.${k}` }])),
        };
      });

    it('assigns a unique id to every compiled check in a compile result', () => {
      fc.assert(
        fc.property(
          fc.array(codeBuiltArb, { minLength: 1, maxLength: 12 }),
          fc.array(fc.nat(), { maxLength: 6 }),
          parsedSpecArb,
          (built, duplicateIdx, parsed) => {
            // Repeat some entries verbatim so identical statements appear more than once.
            const withDuplicates = [...built, ...duplicateIdx.map(i => built[i % built.length])];
            const bindings: BindingFile = { version: '1.0', bindings: { ...parsed.bindings.bindings } };
            for (const { bindings: b } of withDuplicates) Object.assign(bindings.bindings, b.bindings);

            const result = compileRequirements({
              requirements: [...withDuplicates.map(b => b.req), ...parsed.requirements],
              bindings,
            });

            const ids = result.checks.map(c => c.id);
            expect(new Set(ids).size).toBe(ids.length);
          }
        ),
        { numRuns: 200 }
      );
    });
  });
});
