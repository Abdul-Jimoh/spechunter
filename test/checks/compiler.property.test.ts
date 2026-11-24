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

  // Feature: ears-compiler, Property 24: Conflicting correlation attributes are rejected
  // **Validates: Requirements 6.11, 6.12**

  describe('Property 24: Conflicting correlation attributes are rejected', () => {
    // A small pool makes equal pairs common; case variants check exact-string comparison.
    const correlationArb = fc.option(
      fc.oneof(
        fc.constantFrom('order.id', 'Order.Id', 'cart.id'),
        fc.string({ minLength: 1, maxLength: 12 })
      ),
      { nil: undefined }
    );

    it('errors exactly when both bindings declare different attributes', () => {
      fc.assert(
        fc.property(
          sequenceScenarioArb,
          correlationArb,
          correlationArb,
          ({ req, bindings }, triggerAttr, responseAttr) => {
            const withAttrs: BindingFile = { version: '1.0', bindings: {} };
            for (const [key, binding] of Object.entries(bindings.bindings)) {
              const attr = binding.spanName === 'op.trigger' ? triggerAttr : responseAttr;
              withAttrs.bindings[key] =
                attr === undefined ? { ...binding } : { ...binding, correlationAttribute: attr };
            }

            const result = compileRequirements({ requirements: [req], bindings: withAttrs });
            const conflict =
              triggerAttr !== undefined && responseAttr !== undefined && triggerAttr !== responseAttr;

            if (conflict) {
              expect(result.checks).toEqual([]);
              expect(result.errors).toHaveLength(1);
              const { message, requirementId } = result.errors[0];
              expect(requirementId).toBe(req.id);
              expect(message).toContain('conflicting correlation attributes');
              expect(message).toContain(req.id);
              expect(message).toContain(`"${triggerAttr}"`);
              expect(message).toContain(`"${responseAttr}"`);
            } else {
              expect(result.errors).toEqual([]);
              expect(result.checks).toHaveLength(1);
              const check = result.checks[0];
              expect(check.type).toBe('sequence');
              if (check.type === 'sequence') {
                const names = new Set(
                  [check.triggerEvent.correlationAttribute, check.responseEvent.correlationAttribute].filter(
                    (n): n is string => n !== undefined
                  )
                );
                expect(names.size).toBeLessThanOrEqual(1);
              }
            }
          }
        ),
        { numRuns: 200 }
      );
    });
  });

  // Feature: ears-compiler, Property 10: Metadata traceability
  // **Validates: Requirements 11.1, 11.2, 11.3, 11.4, 11.5, 11.6**

  describe('Property 10: Metadata traceability', () => {
    // Parser-shaped numbers ("N.M" and "N"), each optional on its own.
    const numbersArb = fc
      .record({
        n: fc.integer({ min: 1, max: 30 }),
        m: fc.integer({ min: 1, max: 30 }),
        hasCriterion: fc.boolean(),
        hasParent: fc.boolean(),
      })
      .map(({ n, m, hasCriterion, hasParent }) => ({
        requirementNumber: hasCriterion ? `${n}.${m}` : undefined,
        parentRequirement: hasParent ? String(n) : undefined,
      }));

    it('should preserve traceability fields from requirement to check', () => {
      fc.assert(
        fc.property(
          scenarioArb,
          fc.option(fc.string(), { nil: undefined }),
          numbersArb,
          ({ req: baseReq, bindings }, filePath, { requirementNumber, parentRequirement }) => {
            const req: Requirement = {
              ...baseReq,
              metadata: { ...baseReq.metadata, filePath, requirementNumber, parentRequirement },
            };

            const result = compileRequirements({ requirements: [req], bindings });
            expect(result.checks).toHaveLength(1);
            const check = result.checks[0];

            expect(check.id).toBeTruthy();
            expect(check.metadata.requirementId).toBe(req.id);
            expect(check.metadata.requirementText.length).toBeGreaterThan(0);
            expect(check.metadata.lineNumber).toBe(req.metadata.lineNumber);
            expect(check.metadata.filePath).toBe(filePath);
            expect(check.metadata.criterionNumber).toBe(req.metadata.requirementNumber);
            expect(check.metadata.requirementNumber).toBe(req.metadata.parentRequirement);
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
              requirementNumber: `${reqNum}.${critNum}`,
              parentRequirement: reqNum,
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

  // Feature: ears-compiler, Property 21: Batch compilation completeness
  // **Validates: Requirements 4.12, 4.13, 9.6, 10.4, 10.5**

  describe('Property 21: Batch compilation completeness', () => {
    // One generated requirement plus the bindings it adds to the shared binding file.
    interface BatchItem {
      req: Requirement;
      bindings: BindingFile['bindings'];
    }

    const observableItemArb: fc.Arbitrary<BatchItem> = scenarioArb.map(s => ({
      req: s.req,
      bindings: s.bindings.bindings,
    }));

    // Its keys are left out of the binding file (another item may still supply them).
    const unboundItemArb: fc.Arbitrary<BatchItem> = scenarioArb.map(s => ({ req: s.req, bindings: {} }));

    const unobservableItemArb: fc.Arbitrary<BatchItem> = unobservableRequirementArb.map(req => ({
      req,
      bindings: unrelatedBindings.bindings,
    }));

    // Both sequence phrases match two keys of equal length, so one requirement yields two
    // errors. The "kq" prefix keeps these keys apart from the scenarios' "kx" keys.
    const ambiguousItemArb: fc.Arbitrary<BatchItem> = fc
      .integer({ min: 1, max: 4 })
      .chain(n =>
        fc.record({
          words: fc.uniqueArray(
            fc
              .string({ unit: fc.constantFrom(...'abcdefgh'), minLength: n, maxLength: n })
              .map(s => `kq${s}`),
            { minLength: 4, maxLength: 4 }
          ),
          timing: timingConstraintArb,
          line: fc.integer({ min: 1, max: 1000 }),
        })
      )
      .map(({ words: [t1, t2, r1, r2], timing, line }) => ({
        req: {
          id: `ambiguous-${line}`,
          pattern: 'event-driven' as EARSPattern,
          clauses: {
            when: `a ${t1} ${t2} is placed`,
            system: 'system',
            response: `send ${r1} ${r2}`,
            timingConstraint: timing,
          },
          metadata: { lineNumber: line },
        },
        bindings: {
          [t1]: { spanName: 'op.t1' },
          [t2]: { spanName: 'op.t2' },
          [r1]: { spanName: 'op.r1' },
          [r2]: { spanName: 'op.r2' },
        },
      }));

    // One sequence phrase matches two "kq" keys of equal length and the other matches none,
    // in either order. "kz" words are never added as keys by any item.
    const mixedItemArb: fc.Arbitrary<BatchItem> = fc
      .integer({ min: 1, max: 4 })
      .chain(n =>
        fc.record({
          keys: fc.uniqueArray(
            fc
              .string({ unit: fc.constantFrom(...'abcdefgh'), minLength: n, maxLength: n })
              .map(s => `kq${s}`),
            { minLength: 2, maxLength: 2 }
          ),
          missingWord: fc.stringMatching(/^kz[a-z]{1,6}$/),
          ambiguousTrigger: fc.boolean(),
          timing: timingConstraintArb,
          line: fc.integer({ min: 1, max: 1000 }),
        })
      )
      .map(({ keys: [k1, k2], missingWord, ambiguousTrigger, timing, line }) => ({
        req: {
          id: `mixed-${line}`,
          pattern: 'event-driven' as EARSPattern,
          clauses: {
            when: ambiguousTrigger ? `a ${k1} ${k2} is placed` : `a ${missingWord} is placed`,
            system: 'system',
            response: ambiguousTrigger ? `send ${missingWord}` : `send ${k1} ${k2}`,
            timingConstraint: timing,
          },
          metadata: { lineNumber: line },
        },
        bindings: { [k1]: { spanName: 'op.k1' }, [k2]: { spanName: 'op.k2' } },
      }));

    // A bound sequence whose bindings name different correlation attributes: one compile error.
    const conflictingItemArb: fc.Arbitrary<BatchItem> = sequenceScenarioArb.map(s => ({
      req: s.req,
      bindings: Object.fromEntries(
        Object.entries(s.bindings.bindings).map(([key, binding]) => [
          key,
          { ...binding, correlationAttribute: binding.spanName === 'op.trigger' ? 'order.id' : 'cart.id' },
        ])
      ),
    }));

    const itemArb = fc.oneof(
      observableItemArb,
      unboundItemArb,
      unobservableItemArb,
      ambiguousItemArb,
      mixedItemArb,
      conflictingItemArb
    );

    // No "#" so an input id never equals a suffixed check id like "x#2".
    const requirementIdArb = fc.string({ minLength: 1, maxLength: 8 }).filter(id => !id.includes('#'));

    // Requirements with distinct ids, plus the binding file built from every item.
    const batchArb = fc
      .array(itemArb, { minLength: 1, maxLength: 15 })
      .chain(items =>
        fc
          .uniqueArray(requirementIdArb, { minLength: items.length, maxLength: items.length })
          .map(ids => items.map((item, i) => ({ ...item, req: { ...item.req, id: ids[i] } })))
      )
      .map(items => {
        const bindings: BindingFile = { version: '1.0', bindings: {} };
        for (const item of items) Object.assign(bindings.bindings, item.bindings);
        return { requirements: items.map(i => i.req), bindings };
      });

    function bucketIds(result: ReturnType<typeof compileRequirements>) {
      return {
        checks: result.checks.map(c => c.metadata.requirementId),
        unobservable: result.unobservable.map(u => u.requirement.id),
        unbound: result.unbound.map(u => u.requirement.id),
        errors: result.errors.map(e => e.requirementId),
      };
    }

    it('puts every requirement in exactly one of checks, unobservable, unbound or errors', () => {
      fc.assert(
        fc.property(batchArb, ({ requirements, bindings }) => {
          const result = compileRequirements({ requirements, bindings });
          const ids = bucketIds(result);
          const inputIds = new Set(requirements.map(r => r.id));
          // An ambiguous requirement may produce one error per ambiguous phrase, then one per missing phrase.
          const errorIds = new Set(ids.errors);

          // No requirement appears twice in the same non-error bucket.
          for (const bucket of [ids.checks, ids.unobservable, ids.unbound]) {
            expect(new Set(bucket).size).toBe(bucket.length);
          }

          const placed = [...ids.checks, ...ids.unobservable, ...ids.unbound, ...errorIds];
          // Nothing invented, nothing dropped, nothing in two buckets.
          expect(new Set(placed)).toEqual(inputIds);
          expect(placed).toHaveLength(inputIds.size);
          expect(
            result.checks.length + result.unobservable.length + result.unbound.length + errorIds.size
          ).toBe(inputIds.size);

          for (const u of result.unobservable) expect(u.reason.length).toBeGreaterThan(0);
          for (const u of result.unbound) expect(u.missingBindings.length).toBeGreaterThan(0);
          for (const e of result.errors) {
            expect(e.message.length).toBeGreaterThan(0);
            expect(e.requirementText.length).toBeGreaterThan(0);
          }

          // Per requirement, ambiguity errors come before missing-binding errors.
          for (const id of errorIds) {
            const kinds = result.errors
              .filter(e => e.requirementId === id)
              .map(e => (e.message.startsWith('missing binding:') ? 'missing' : 'other'));
            expect(kinds).toEqual([...kinds].sort((a, b) => (a === b ? 0 : a === 'other' ? -1 : 1)));
          }
        }),
        { numRuns: 200 }
      );
    });

    it('handles repeated requirement ids entry by entry and suffixes repeated check ids', () => {
      fc.assert(
        fc.property(
          batchArb,
          fc.array(fc.nat(), { minLength: 1, maxLength: 6 }),
          ({ requirements, bindings }, repeatIdx) => {
            // Repeat some requirements verbatim, so every copy of an id is the same requirement.
            const withRepeats = [...requirements, ...repeatIdx.map(i => requirements[i % requirements.length])];
            const result = compileRequirements({ requirements: withRepeats, bindings });
            const ids = bucketIds(result);

            const copies = new Map<string, number>();
            for (const r of withRepeats) copies.set(r.id, (copies.get(r.id) ?? 0) + 1);

            for (const req of requirements) {
              const k = copies.get(req.id)!;
              const alone = bucketIds(compileRequirements({ requirements: [req], bindings }));
              const count = (bucket: string[]) => bucket.filter(id => id === req.id).length;

              // Each copy lands where the requirement lands on its own, as often as it does there.
              expect(count(ids.checks)).toBe(k * alone.checks.length);
              expect(count(ids.unobservable)).toBe(k * alone.unobservable.length);
              expect(count(ids.unbound)).toBe(k * alone.unbound.length);
              expect(count(ids.errors)).toBe(k * alone.errors.length);

              if (alone.checks.length > 0) {
                const checkIds = result.checks.filter(c => c.metadata.requirementId === req.id).map(c => c.id);
                const expected = [req.id, ...Array.from({ length: k - 1 }, (_, i) => `${req.id}#${i + 2}`)];
                expect(checkIds).toEqual(expected);
              }
            }
          }
        ),
        { numRuns: 200 }
      );
    });

    it('generates every bucket across runs', () => {
      const seen = { checks: 0, unobservable: 0, unbound: 0, errors: 0, multiError: 0, mixed: 0 };
      fc.assert(
        fc.property(batchArb, ({ requirements, bindings }) => {
          const result = compileRequirements({ requirements, bindings });
          if (result.checks.length) seen.checks++;
          if (result.unobservable.length) seen.unobservable++;
          if (result.unbound.length) seen.unbound++;
          if (result.errors.length) seen.errors++;
          if (result.errors.length > new Set(result.errors.map(e => e.requirementId)).size) seen.multiError++;
          if (result.errors.some(e => e.message.startsWith('missing binding:'))) seen.mixed++;
        }),
        { numRuns: 100 }
      );
      for (const n of Object.values(seen)) expect(n).toBeGreaterThan(0);
    });
  });
});
