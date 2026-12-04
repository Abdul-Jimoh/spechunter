import { describe, it, expect } from 'vitest';
import {
  compileRequirements,
  classifyRequirement,
  compileLatencyCheck,
  compileErrorRateCheck,
  compileSequenceCheck,
  resolveRequirementBindings,
  PERCENTILE_LATENCY_REASON,
} from '../../src/checks/compiler.js';
import { parseRequirements } from '../../src/ears/parser.js';
import type { Requirement } from '../../src/ears/types.js';
import type { BindingFile, CompileInput } from '../../src/checks/types.js';

describe('Check Compiler', () => {
  const sampleBindings: BindingFile = {
    version: '1.0',
    bindings: {
      'authentication service': {
        spanName: 'auth.login',
        errorCondition: { attribute: 'http.status_code', gte: 500 },
      },
      'checkout service': {
        spanName: 'checkout.process',
        errorCondition: { attribute: 'http.status_code', gte: 500 },
      },
      'a user authenticates': {
        spanName: 'auth.login',
        errorCondition: { attribute: 'http.status_code', gte: 500 },
      },
      'an order is placed': {
        spanName: 'order.create',
      },
      'send confirmation': {
        spanName: 'notification.email',
        correlationAttribute: 'order.id',
      },
    },
  };

  describe('compileLatencyCheck', () => {
    it('should compile requirement with "within N seconds"', () => {
      const req: Requirement = {
        id: 'req-001',
        pattern: 'event-driven',
        clauses: {
          when: 'a user authenticates',
          system: 'authentication service',
          response: 'respond',
          timingConstraint: {
            value: 2,
            unit: 's',
            rawText: 'within 2 seconds',
          },
        },
        metadata: {
          lineNumber: 1,
        },
      };

      const result = compileLatencyCheck(req, sampleBindings);

      expect(result).toMatchObject({
        type: 'latency',
        id: 'req-001',
        threshold: {
          value: 2,
          unit: 's',
          rawText: 'within 2 seconds',
        },
        spanBinding: {
          spanName: 'auth.login',
          errorCondition: { attribute: 'http.status_code', gte: 500 },
        },
      });
    });

    it('should compile requirement with "within N milliseconds"', () => {
      const req: Requirement = {
        id: 'req-002',
        pattern: 'ubiquitous',
        clauses: {
          system: 'authentication service',
          response: 'respond within 500 milliseconds',
          timingConstraint: {
            value: 500,
            unit: 'ms',
            rawText: 'within 500 milliseconds',
          },
        },
        metadata: {
          lineNumber: 1,
        },
      };

      const result = compileLatencyCheck(req, sampleBindings);

      expect(result).toMatchObject({
        type: 'latency',
        threshold: {
          value: 500,
          unit: 'ms',
        },
      });
    });

    it('should return error when timing constraint is missing', () => {
      const req: Requirement = {
        id: 'req-003',
        pattern: 'ubiquitous',
        clauses: {
          system: 'authentication service',
          response: 'respond',
        },
        metadata: {
          lineNumber: 1,
        },
      };

      const result = compileLatencyCheck(req, sampleBindings);

      expect(result).toMatchObject({
        type: 'compile',
        requirementId: 'req-003',
        message: expect.stringContaining('timing constraint'),
      });
    });
  });

  describe('compileErrorRateCheck', () => {
    it('should compile requirement with "fewer than N% ... over N minutes"', () => {
      const req: Requirement = {
        id: 'req-004',
        pattern: 'ubiquitous',
        clauses: {
          system: 'checkout service',
          response: 'keep the failure rate of checkout requests below 1% over any 5-minute window',
        },
        metadata: {
          lineNumber: 1,
        },
      };

      const result = compileErrorRateCheck(req, sampleBindings);

      expect(result).toMatchObject({
        type: 'error-rate',
        id: 'req-004',
        thresholdPercentage: 1,
        timeWindow: {
          value: 5,
          unit: 'm',
        },
        minRequestCount: 20,
        spanBinding: {
          spanName: 'checkout.process',
          errorCondition: { attribute: 'http.status_code', gte: 500 },
        },
        errorCondition: { attribute: 'http.status_code', gte: 500 },
      });
    });

    it('should compile requirement with "fewer than" language', () => {
      const req: Requirement = {
        id: 'req-005',
        pattern: 'ubiquitous',
        clauses: {
          system: 'checkout service',
          response: 'ensure fewer than 5% of requests fail over 10 minutes',
        },
        metadata: {
          lineNumber: 1,
        },
      };

      const result = compileErrorRateCheck(req, sampleBindings);

      expect(result).toMatchObject({
        type: 'error-rate',
        thresholdPercentage: 5,
        timeWindow: {
          value: 10,
          unit: 'm',
        },
      });
    });

    describe('fractional threshold percentages', () => {
      const errorRateReq = (id: string, response: string): Requirement => ({
        id,
        pattern: 'ubiquitous',
        clauses: { system: 'checkout service', response },
        metadata: { lineNumber: 1 },
      });

      it('reads "0.5%" as 0.5, not 5', () => {
        const result = compileErrorRateCheck(
          errorRateReq('req-frac-1', 'keep the failure rate of checkout requests below 0.5% over any 5-minute window'),
          sampleBindings
        );

        expect(result).toMatchObject({ type: 'error-rate', thresholdPercentage: 0.5 });
        expect(result).not.toMatchObject({ thresholdPercentage: 5 });
      });

      it('reads "fewer than 1.25% of requests" as 1.25', () => {
        const result = compileErrorRateCheck(
          errorRateReq('req-frac-2', 'ensure fewer than 1.25% of requests fail over 10 minutes'),
          sampleBindings
        );

        expect(result).toMatchObject({ type: 'error-rate', thresholdPercentage: 1.25 });
      });

      it('still reads "2%" as 2', () => {
        const result = compileErrorRateCheck(
          errorRateReq('req-frac-3', 'ensure fewer than 2% of requests fail over 10 minutes'),
          sampleBindings
        );

        expect(result).toMatchObject({ type: 'error-rate', thresholdPercentage: 2 });
      });

      it('classifies a fractional percentage requirement as error-rate', () => {
        const result = classifyRequirement(
          errorRateReq('req-frac-4', 'keep the failure rate of checkout requests below 0.5% over any 5-minute window'),
          sampleBindings
        );

        expect(result).toEqual({ observable: true, shape: 'error-rate' });
      });
    });

    it('should return error when percentage is missing', () => {
      const req: Requirement = {
        id: 'req-006',
        pattern: 'ubiquitous',
        clauses: {
          system: 'checkout service',
          response: 'keep failure rate low over 5 minutes',
        },
        metadata: {
          lineNumber: 1,
        },
      };

      const result = compileErrorRateCheck(req, sampleBindings);

      expect(result).toMatchObject({
        type: 'compile',
        requirementId: 'req-006',
        message: expect.stringContaining('percentage'),
      });
    });

    it('should return error when time window is missing', () => {
      const req: Requirement = {
        id: 'req-007',
        pattern: 'ubiquitous',
        clauses: {
          system: 'checkout service',
          response: 'keep failure rate below 1%',
        },
        metadata: {
          lineNumber: 1,
        },
      };

      const result = compileErrorRateCheck(req, sampleBindings);

      expect(result).toMatchObject({
        type: 'compile',
        requirementId: 'req-007',
        message: expect.stringContaining('time window'),
      });
    });

    describe('window units', () => {
      const windowReq = (window: string): Requirement => ({
        id: 'req-window',
        pattern: 'ubiquitous',
        clauses: {
          system: 'checkout service',
          response: `keep the failure rate of checkout requests below 1% ${window}`,
        },
        metadata: { lineNumber: 1 },
      });

      const units = [
        { word: 'second', expected: { value: 30, unit: 's' } },
        { word: 'minute', expected: { value: 30, unit: 'm' } },
        { word: 'hour', expected: { value: 1800, unit: 'm' } },
      ] as const;
      const leadIns = [
        (n: string) => `over any ${n} window`,
        (n: string) => `per ${n} window`,
        (n: string) => `over ${n}`,
      ];
      const cases = units.flatMap(({ word, expected }) =>
        ['', 's'].flatMap((plural) =>
          ['-', ' '].flatMap((joiner) =>
            leadIns.map((leadIn) => ({ text: leadIn(`30${joiner}${word}${plural}`), expected }))
          )
        )
      );

      it.each(cases)('reads "$text" as $expected.value $expected.unit', ({ text, expected }) => {
        const result = compileErrorRateCheck(windowReq(text), sampleBindings);

        expect(result).toMatchObject({ type: 'error-rate', timeWindow: { ...expected, rawText: text } });
      });

      it.each([
        ['over any 2-hour window', { value: 120, unit: 'm' }],
        ['over 2 hours', { value: 120, unit: 'm' }],
        ['over any 2-hours window', { value: 120, unit: 'm' }],
        ['per 5-minute window', { value: 5, unit: 'm' }],
        ['over any 5 minutes window', { value: 5, unit: 'm' }],
        ['over 30 seconds', { value: 30, unit: 's' }],
        ['over any 2 - Hours window', { value: 120, unit: 'm' }],
      ] as const)('reads design-table form "%s"', (text, expected) => {
        const result = compileErrorRateCheck(windowReq(text), sampleBindings);

        expect(result).toMatchObject({ type: 'error-rate', timeWindow: expected });
        expect(result).not.toMatchObject({ timeWindow: { value: 2 } });
      });

      it.each(['over any 5-day window', 'over any 2-week window', 'over 500 ms'])(
        'rejects "%s" with the time-window compile error',
        (text) => {
          const result = compileErrorRateCheck(
            windowReq(`${text}, sampled every 30 seconds`),
            sampleBindings
          );

          expect(result).toMatchObject({
            type: 'compile',
            requirementId: 'req-window',
            message: 'Cannot extract time window from error-rate requirement',
          });
        }
      );
    });
  });

  describe('compileSequenceCheck', () => {
    it('should compile "WHEN X, THE system SHALL Y within N seconds"', () => {
      const req: Requirement = {
        id: 'req-008',
        pattern: 'event-driven',
        clauses: {
          when: 'an order is placed',
          system: 'checkout service',
          response: 'send confirmation',
          timingConstraint: {
            value: 5,
            unit: 's',
            rawText: 'within 5 seconds',
          },
        },
        metadata: {
          lineNumber: 1,
        },
      };

      const result = compileSequenceCheck(req, sampleBindings);

      expect(result).toMatchObject({
        type: 'sequence',
        id: 'req-008',
        triggerEvent: {
          spanName: 'order.create',
        },
        responseEvent: {
          spanName: 'notification.email',
          correlationAttribute: 'order.id',
        },
        timeWindow: {
          value: 5,
          unit: 's',
        },
      });
    });

    it('should return error when timing constraint is missing', () => {
      const req: Requirement = {
        id: 'req-009',
        pattern: 'event-driven',
        clauses: {
          when: 'an order is placed',
          system: 'checkout service',
          response: 'send confirmation',
        },
        metadata: {
          lineNumber: 1,
        },
      };

      const result = compileSequenceCheck(req, sampleBindings);

      expect(result).toMatchObject({
        type: 'compile',
        requirementId: 'req-009',
        message: expect.stringContaining('timing constraint'),
      });
    });

    describe('correlation attributes', () => {
      const orderPlaced: Requirement = {
        id: 'req-corr',
        pattern: 'event-driven',
        clauses: {
          when: 'an order is placed',
          system: 'checkout service',
          response: 'send confirmation',
          timingConstraint: { value: 5, unit: 's', rawText: 'within 5 seconds' },
        },
        metadata: { lineNumber: 1 },
      };

      function bindingsWith(trigger?: string, response?: string): BindingFile {
        return {
          version: '1.0',
          bindings: {
            'an order is placed': {
              spanName: 'order.create',
              ...(trigger !== undefined && { correlationAttribute: trigger }),
            },
            'send confirmation': {
              spanName: 'notification.email',
              ...(response !== undefined && { correlationAttribute: response }),
            },
          },
        };
      }

      it('compiles with same-trace matching when neither binding declares one', () => {
        const result = compileSequenceCheck(orderPlaced, bindingsWith());
        expect(result.type).toBe('sequence');
        if (result.type === 'sequence') {
          expect(result.triggerEvent.correlationAttribute).toBeUndefined();
          expect(result.responseEvent.correlationAttribute).toBeUndefined();
        }
      });

      it('compiles correlated on the trigger binding\'s attribute when only it declares one', () => {
        expect(compileSequenceCheck(orderPlaced, bindingsWith('order.id'))).toMatchObject({
          type: 'sequence',
          triggerEvent: { correlationAttribute: 'order.id' },
          responseEvent: { spanName: 'notification.email' },
        });
      });

      it('compiles correlated on the response binding\'s attribute when only it declares one', () => {
        expect(compileSequenceCheck(orderPlaced, bindingsWith(undefined, 'order.id'))).toMatchObject({
          type: 'sequence',
          triggerEvent: { spanName: 'order.create' },
          responseEvent: { correlationAttribute: 'order.id' },
        });
      });

      it('compiles when both bindings declare the same attribute', () => {
        expect(compileSequenceCheck(orderPlaced, bindingsWith('order.id', 'order.id'))).toMatchObject({
          type: 'sequence',
          triggerEvent: { correlationAttribute: 'order.id' },
          responseEvent: { correlationAttribute: 'order.id' },
        });
      });

      it('returns a compile error when the two attributes differ, even only in case', () => {
        expect(compileSequenceCheck(orderPlaced, bindingsWith('order.id', 'Order.Id'))).toEqual({
          type: 'compile',
          requirementId: 'req-corr',
          requirementText: 'WHEN an order is placed, THE checkout service SHALL send confirmation',
          message:
            'conflicting correlation attributes for requirement req-corr: trigger binding uses "order.id", response binding uses "Order.Id"',
        });
      });

      it('reports the conflict in compileRequirements errors, not checks', () => {
        const result = compileRequirements({
          requirements: [orderPlaced],
          bindings: bindingsWith('order.id', 'cart.id'),
        });
        expect(result.checks).toEqual([]);
        expect(result.unbound).toEqual([]);
        expect(result.unobservable).toEqual([]);
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0].requirementId).toBe('req-corr');
        expect(result.errors[0].message).toContain('conflicting correlation attributes');
      });
    });
  });

  describe('classifyRequirement', () => {
    it('should classify latency requirement', () => {
      const req: Requirement = {
        id: 'req-010',
        pattern: 'ubiquitous',
        clauses: {
          system: 'authentication service',
          response: 'respond',
          timingConstraint: {
            value: 2,
            unit: 's',
            rawText: 'within 2 seconds',
          },
        },
        metadata: {
          lineNumber: 1,
        },
      };

      const result = classifyRequirement(req, sampleBindings);

      expect(result).toEqual({
        observable: true,
        shape: 'latency',
      });
    });

    it('should classify error-rate requirement', () => {
      const req: Requirement = {
        id: 'req-011',
        pattern: 'ubiquitous',
        clauses: {
          system: 'checkout service',
          response: 'keep failure rate below 1% over 5 minutes',
        },
        metadata: {
          lineNumber: 1,
        },
      };

      const result = classifyRequirement(req, sampleBindings);

      expect(result).toEqual({
        observable: true,
        shape: 'error-rate',
      });
    });

    it('should classify sequence requirement', () => {
      const req: Requirement = {
        id: 'req-012',
        pattern: 'event-driven',
        clauses: {
          when: 'an order is placed',
          system: 'checkout service',
          response: 'send confirmation',
          timingConstraint: {
            value: 5,
            unit: 's',
            rawText: 'within 5 seconds',
          },
        },
        metadata: {
          lineNumber: 1,
        },
      };

      const result = classifyRequirement(req, sampleBindings);

      expect(result).toEqual({
        observable: true,
        shape: 'sequence',
      });
    });

    it('should classify unobservable requirement with reason', () => {
      const req: Requirement = {
        id: 'req-013',
        pattern: 'ubiquitous',
        clauses: {
          system: 'authentication service',
          response: 'maintain user trust',
        },
        metadata: {
          lineNumber: 1,
        },
      };

      const result = classifyRequirement(req, sampleBindings);

      expect(result).toMatchObject({
        observable: false,
        reason: expect.any(String),
      });
      expect((result as any).reason.length).toBeGreaterThan(0);
    });

    it('should classify unbound requirement with missing bindings', () => {
      const req: Requirement = {
        id: 'req-014',
        pattern: 'ubiquitous',
        clauses: {
          system: 'unknown service',
          response: 'respond within 2 seconds',
          timingConstraint: { value: 2, unit: 's', rawText: 'within 2 seconds' },
        },
        metadata: {
          lineNumber: 1,
        },
      };

      const result = classifyRequirement(req, sampleBindings);

      expect(result).toMatchObject({
        unbound: true,
        missingBindings: expect.arrayContaining(['unknown service']),
      });
    });
  });

  describe('resolveRequirementBindings', () => {
    it('should resolve all bindings for a valid requirement', () => {
      const req: Requirement = {
        id: 'req-015',
        pattern: 'ubiquitous',
        clauses: {
          system: 'authentication service',
          response: 'respond',
        },
        metadata: {
          lineNumber: 1,
        },
      };

      const result = resolveRequirementBindings(req, sampleBindings);

      expect(result).toMatchObject({
        bound: true,
        bindings: expect.any(Array),
      });
    });

    it('should report missing bindings for the phrases the shape needs', () => {
      const req: Requirement = {
        id: 'req-016',
        pattern: 'event-driven',
        clauses: {
          when: 'unknown trigger',
          system: 'unknown service',
          response: 'unknown action within 5 seconds',
          timingConstraint: { value: 5, unit: 's', rawText: 'within 5 seconds' },
        },
        metadata: {
          lineNumber: 1,
        },
      };

      const result = resolveRequirementBindings(req, sampleBindings);

      // A sequence measures the trigger and the response; the system name is not measured.
      expect(result).toEqual({
        bound: false,
        missingBindings: ['unknown trigger', 'unknown action'],
        ambiguousBindings: [],
      });
    });

    it('should need no bindings for an unobservable requirement', () => {
      const req: Requirement = {
        id: 'req-016b',
        pattern: 'ubiquitous',
        clauses: { system: 'unknown service', response: 'do something' },
        metadata: { lineNumber: 1 },
      };

      expect(resolveRequirementBindings(req, sampleBindings)).toEqual({ bound: true, bindings: [] });
      expect(classifyRequirement(req, sampleBindings)).toMatchObject({ observable: false });
    });
  });

  describe('compileRequirements', () => {
    it('should compile batch of requirements', () => {
      const input: CompileInput = {
        requirements: [
          {
            id: 'req-017',
            pattern: 'ubiquitous',
            clauses: {
              system: 'authentication service',
              response: 'respond',
              timingConstraint: {
                value: 2,
                unit: 's',
                rawText: 'within 2 seconds',
              },
            },
            metadata: {
              lineNumber: 1,
            },
          },
          {
            id: 'req-018',
            pattern: 'ubiquitous',
            clauses: {
              system: 'checkout service',
              response: 'keep failure rate below 1% over 5 minutes',
            },
            metadata: {
              lineNumber: 2,
            },
          },
          {
            id: 'req-019',
            pattern: 'ubiquitous',
            clauses: {
              system: 'authentication service',
              response: 'maintain security',
            },
            metadata: {
              lineNumber: 3,
            },
          },
        ],
        bindings: sampleBindings,
      };

      const result = compileRequirements(input);

      expect(result.checks).toHaveLength(2);
      expect(result.checks[0].type).toBe('latency');
      expect(result.checks[1].type).toBe('error-rate');
      expect(result.unobservable).toHaveLength(1);
      expect(result.unobservable[0].requirement.id).toBe('req-019');
      expect(result.errors).toHaveLength(0);
    });

    it('should handle unbound requirements', () => {
      const input: CompileInput = {
        requirements: [
          {
            id: 'req-020',
            pattern: 'ubiquitous',
            clauses: {
              system: 'unknown service',
              response: 'respond within 2 seconds',
              timingConstraint: { value: 2, unit: 's', rawText: 'within 2 seconds' },
            },
            metadata: {
              lineNumber: 1,
            },
          },
        ],
        bindings: sampleBindings,
      };

      const result = compileRequirements(input);

      expect(result.checks).toHaveLength(0);
      expect(result.unbound).toHaveLength(1);
      expect(result.unbound[0].requirement.id).toBe('req-020');
      expect(result.unbound[0].missingBindings).toContain('unknown service');
    });

    it('should continue processing after errors', () => {
      const input: CompileInput = {
        requirements: [
          {
            id: 'req-021',
            pattern: 'ubiquitous',
            clauses: {
              system: 'authentication service',
              response: 'respond',
              timingConstraint: {
                value: 2,
                unit: 's',
                rawText: 'within 2 seconds',
              },
            },
            metadata: {
              lineNumber: 1,
            },
          },
          {
            id: 'req-022',
            pattern: 'ubiquitous',
            clauses: {
              system: 'checkout service',
              response: 'keep failure rate below 1% over 5 minutes',
            },
            metadata: {
              lineNumber: 2,
            },
          },
        ],
        bindings: sampleBindings,
      };

      const result = compileRequirements(input);

      expect(result.checks.length).toBeGreaterThan(0);
    });
  });

  describe('metadata traceability', () => {
    it('should include requirement text in metadata', () => {
      const req: Requirement = {
        id: 'req-023',
        pattern: 'event-driven',
        clauses: {
          when: 'a user authenticates',
          system: 'authentication service',
          response: 'respond',
          timingConstraint: {
            value: 2,
            unit: 's',
            rawText: 'within 2 seconds',
          },
        },
        metadata: {
          lineNumber: 42,
          filePath: '.kiro/specs/auth/requirements.md',
          requirementNumber: '3.1',
          parentRequirement: '3',
        },
      };

      const result = compileLatencyCheck(req, sampleBindings);

      expect(result.type).not.toBe('compile');
      if (result.type !== 'compile') {
        expect(result.metadata).toMatchObject({
          requirementId: 'req-023',
          requirementText: expect.stringContaining('WHEN'),
          filePath: '.kiro/specs/auth/requirements.md',
          lineNumber: 42,
          requirementNumber: '3',
          criterionNumber: '3.1',
        });
      }
    });

    it('numbers a parsed criterion by its requirement heading and list number', () => {
      const parsed = parseRequirements({
        markdown: [
          '### Requirement 3: Authentication',
          '',
          '#### Acceptance Criteria',
          '',
          '1. WHEN a user authenticates, THE authentication service SHALL respond within 2 seconds',
        ].join('\n'),
      });
      expect(parsed.errors).toEqual([]);

      const result = compileRequirements({ requirements: parsed.requirements, bindings: sampleBindings });
      expect(result.errors).toEqual([]);
      expect(result.checks).toHaveLength(1);
      expect(result.checks[0].metadata.requirementNumber).toBe('3');
      expect(result.checks[0].metadata.criterionNumber).toBe('3.1');
    });

    it('keeps the source statement verbatim, spacing and lowercase words included', () => {
      const statement =
        'THE checkout service SHALL  respond to the shopper  within 2 seconds, as the  team shall expect';
      const parsed = parseRequirements({
        markdown: `#### Acceptance Criteria\n\n1. ${statement}\n`,
        filePath: '.kiro/specs/shop/requirements.md',
      });
      expect(parsed.errors).toEqual([]);

      const result = compileRequirements({ requirements: parsed.requirements, bindings: sampleBindings });

      expect(result.errors).toEqual([]);
      expect(result.checks).toHaveLength(1);
      expect(result.checks[0].metadata.requirementText).toBe(statement);
    });
  });
});

describe('ambiguous timing words', () => {
  const bindings: BindingFile = {
    version: '1.0',
    bindings: { 'a user authenticates': { spanName: 'auth.login' } },
  };

  function parseOne(statement: string): Requirement {
    const parsed = parseRequirements({ markdown: `#### Acceptance Criteria\n\n1. ${statement}\n` });
    expect(parsed.errors).toEqual([]);
    expect(parsed.requirements).toHaveLength(1);
    return parsed.requirements[0]!;
  }

  function reasonFor(statement: string): string {
    const classification = classifyRequirement(parseOne(statement), bindings);
    if (!('observable' in classification) || classification.observable) {
      throw new Error(`expected unobservable, got ${JSON.stringify(classification)}`);
    }
    return classification.reason;
  }

  const AMBIGUOUS = 'ambiguous timing constraint';
  const NO_SHAPE = 'No supported check shape matches this requirement';

  it.each([
    'tell the shopper quickly',
    'tell the shopper promptly',
    'load the page fast',
    'notify the owner as soon as possible',
    'stop the job immediately',
    'reply in a timely manner',
    'reply within a reasonable time',
  ])('classifies "%s" as ambiguous timing', response => {
    expect(reasonFor(`THE system SHALL ${response}`)).toBe(AMBIGUOUS);
  });

  it('matches case-insensitively', () => {
    expect(reasonFor('THE system SHALL Quickly tell the shopper')).toBe(AMBIGUOUS);
  });

  it('matches multi-word entries across extra whitespace', () => {
    expect(reasonFor('THE system SHALL reply as  soon   as possible')).toBe(AMBIGUOUS);
    expect(reasonFor('THE system SHALL reply in a\ttimely  manner')).toBe(AMBIGUOUS);
  });

  it('ignores words that only contain an ambiguous word', () => {
    expect(reasonFor('THE system SHALL serve breakfast')).toBe(NO_SHAPE);
    expect(reasonFor('THE system SHALL run fast-check suites')).toBe(NO_SHAPE);
  });

  it('ignores an ambiguous word inside double quotes', () => {
    expect(reasonFor('THE system SHALL show the label "quickly"')).toBe(NO_SHAPE);
  });

  it('still compiles a requirement with a timing constraint and an ambiguous word', () => {
    const req = parseOne('WHEN a user authenticates, THE system SHALL respond quickly within 2 seconds');
    const result = compileRequirements({ requirements: [req], bindings });
    expect(result.unobservable).toEqual([]);
    expect(result.errors).toEqual([]);
    expect(result.checks.map(c => c.type)).toEqual(['latency']);
  });
});

describe('percentile latency', () => {
  const bindings: BindingFile = {
    version: '1.0',
    bindings: {
      'a user authenticates': { spanName: 'auth.login' },
      'an order is placed': { spanName: 'order.place' },
      'confirmation email': { spanName: 'email.send' },
    },
  };

  function compileOne(statement: string) {
    const parsed = parseRequirements({ markdown: `#### Acceptance Criteria\n\n1. ${statement}\n` });
    expect(parsed.errors).toEqual([]);
    return compileRequirements({ requirements: parsed.requirements, bindings });
  }

  it.each([
    'WHEN a user authenticates, THE system SHALL respond within 300 ms for 99% of requests',
    'WHEN a user authenticates, THE system SHALL respond within 300 ms for 99.9 percent of requests',
    'WHEN a user authenticates, THE system SHALL respond within 300 ms at p99',
    'WHEN a user authenticates, THE system SHALL respond within 2 seconds at the P95',
    'WHEN a user authenticates, THE system SHALL respond within 300 ms at the 95th percentile',
    'WHERE latency is measured at p99.9, WHEN a user authenticates, THE system SHALL respond within 300 ms',
  ])('makes "%s" unobservable with the percentile reason', statement => {
    const result = compileOne(statement);
    expect(result.checks).toEqual([]);
    expect(result.errors).toEqual([]);
    expect(result.unbound).toEqual([]);
    expect(result.unobservable.map(u => u.reason)).toEqual([PERCENTILE_LATENCY_REASON]);
    expect(PERCENTILE_LATENCY_REASON).toBe('percentile latency is not supported');
  });

  it.each([
    'WHEN a user authenticates, THE system SHALL respond within 300 ms',
    'WHEN a user authenticates, THE system SHALL respond within 300 ms for every request',
    'WHEN a user authenticates, THE system SHALL respond within 300 ms and show the label "p99"',
    'WHEN a user authenticates, THE system SHALL respond within 300 ms on app99 hosts',
  ])('still compiles "%s" into a latency check', statement => {
    const result = compileOne(statement);
    expect(result.unobservable).toEqual([]);
    expect(result.checks.map(c => c.type)).toEqual(['latency']);
  });

  it('leaves other shapes alone: a sequence check with a share of orders still compiles', () => {
    const result = compileOne('WHEN an order is placed, THE system SHALL send the confirmation email within 30 seconds for 99% of orders');
    expect(result.unobservable).toEqual([]);
    expect(result.checks.map(c => c.type)).toEqual(['sequence']);
  });
});

// Statements carry doubled spaces so a rebuilt text could not pass for the verbatim one.
describe('compile error requirementText', () => {
  const bindings: BindingFile = {
    version: '1.0',
    bindings: {
      'authentication service': { spanName: 'auth.login' },
      'checkout service': { spanName: 'checkout.process' },
      'an order is placed': { spanName: 'order.create', correlationAttribute: 'order.id' },
      'send confirmation': { spanName: 'notification.email', correlationAttribute: 'cart.id' },
      payment: { spanName: 'payment.charge' },
      receipt: { spanName: 'receipt.render' },
    },
  };

  function parseOne(statement: string): Requirement {
    const parsed = parseRequirements({ markdown: `#### Acceptance Criteria\n\n1. ${statement}\n` });
    expect(parsed.errors).toEqual([]);
    expect(parsed.requirements).toHaveLength(1);
    expect(parsed.requirements[0]!.metadata.sourceText).toBe(statement);
    return parsed.requirements[0]!;
  }

  it('ambiguous binding, from compileRequirements and from resolveOrError', () => {
    const statement = 'IF a payment receipt fails,  THEN THE system SHALL respond within 2 seconds';
    const req = parseOne(statement);
    const expected = {
      type: 'compile',
      requirementId: req.id,
      requirementText: statement,
      message: 'ambiguous binding: "a payment receipt fails" matches keys "payment", "receipt" of equal length',
    };

    expect(compileRequirements({ requirements: [req], bindings }).errors).toEqual([expected]);
    expect(compileLatencyCheck(req, bindings)).toEqual(expected);
  });

  it('conflicting correlation', () => {
    const statement = 'WHEN an order is placed, THE checkout service SHALL  send confirmation within 5 seconds';
    const req = parseOne(statement);

    expect(compileSequenceCheck(req, bindings)).toEqual({
      type: 'compile',
      requirementId: req.id,
      requirementText: statement,
      message: `conflicting correlation attributes for requirement ${req.id}: trigger binding uses "order.id", response binding uses "cart.id"`,
    });
  });

  it('unresolved phrase', () => {
    const statement = 'WHEN a refund is issued,  THE system SHALL respond within 2 seconds';
    const req = parseOne(statement);

    expect(compileLatencyCheck(req, bindings)).toEqual({
      type: 'compile',
      requirementId: req.id,
      requirementText: statement,
      message: 'Cannot resolve operation phrase "a refund is issued" to a span binding',
    });
  });

  it('missing percentage', () => {
    const statement = 'THE checkout service SHALL keep  failure rate low over 5 minutes';
    const req = parseOne(statement);

    expect(compileErrorRateCheck(req, bindings)).toEqual({
      type: 'compile',
      requirementId: req.id,
      requirementText: statement,
      message: 'Cannot extract threshold percentage from error-rate requirement',
    });
  });

  it('missing time window', () => {
    const statement = 'THE checkout service SHALL keep  failure rate below 1%';
    const req = parseOne(statement);

    expect(compileErrorRateCheck(req, bindings)).toEqual({
      type: 'compile',
      requirementId: req.id,
      requirementText: statement,
      message: 'Cannot extract time window from error-rate requirement',
    });
  });

  it('latency without a timing constraint', () => {
    const statement = 'THE authentication service SHALL  respond';
    const req = parseOne(statement);

    expect(compileLatencyCheck(req, bindings)).toEqual({
      type: 'compile',
      requirementId: req.id,
      requirementText: statement,
      message: 'Latency check requires a timing constraint',
    });
  });

  it('sequence without a timing constraint', () => {
    const statement = 'WHEN an order is placed,  THE checkout service SHALL send confirmation';
    const req = parseOne(statement);

    expect(compileSequenceCheck(req, bindings)).toEqual({
      type: 'compile',
      requirementId: req.id,
      requirementText: statement,
      message: 'Sequence check requires a timing constraint',
    });
  });

  it('rebuilds the text for a requirement built in code without sourceText', () => {
    const req: Requirement = {
      id: 'req-code',
      pattern: 'event-driven',
      clauses: { when: 'an order is placed', system: 'checkout service', response: 'send confirmation' },
      metadata: { lineNumber: 1 },
    };

    expect(compileSequenceCheck(req, bindings)).toEqual({
      type: 'compile',
      requirementId: 'req-code',
      requirementText: 'WHEN an order is placed, THE checkout service SHALL send confirmation',
      message: 'Sequence check requires a timing constraint',
    });
  });
});

describe('ambiguous and missing bindings together', () => {
  const bindings: BindingFile = {
    version: '1.0',
    bindings: {
      // Equal length, so a phrase holding both words is ambiguous.
      payment: { spanName: 'payment.charge' },
      receipt: { spanName: 'receipt.render' },
    },
  };

  function parseOne(statement: string): Requirement {
    const parsed = parseRequirements({ markdown: `1. ${statement}\n` });
    expect(parsed.errors).toEqual([]);
    expect(parsed.requirements).toHaveLength(1);
    return parsed.requirements[0]!;
  }

  function compileOne(statement: string) {
    const req = parseOne(statement);
    return { req, result: compileRequirements({ requirements: [req], bindings }) };
  }

  const AMBIGUOUS_TRIGGER = 'ambiguous binding: "a payment receipt fails" matches keys "payment", "receipt" of equal length';

  it('ambiguous trigger and missing response: ambiguity error first, then missing error, nothing else', () => {
    const statement = 'WHEN a payment receipt fails, THE system SHALL send a refund notice within 5 seconds';
    const { req, result } = compileOne(statement);

    expect(classifyRequirement(req, bindings)).toEqual({
      ambiguous: true,
      ambiguousBindings: [{ phrase: 'a payment receipt fails', keys: ['payment', 'receipt'] }],
      missingBindings: ['send a refund notice'],
    });
    expect(result.errors).toEqual([
      { type: 'compile', requirementId: req.id, requirementText: statement, message: AMBIGUOUS_TRIGGER },
      {
        type: 'compile',
        requirementId: req.id,
        requirementText: statement,
        message: 'missing binding: "send a refund notice" matches no binding key',
      },
    ]);
    expect(result.unbound).toEqual([]);
    expect(result.checks).toEqual([]);
    expect(result.unobservable).toEqual([]);
  });

  it('missing trigger and ambiguous response: ambiguity error still comes first', () => {
    const statement = 'WHEN a refund is issued, THE system SHALL send the payment receipt within 5 seconds';
    const { req, result } = compileOne(statement);

    expect(result.errors).toEqual([
      {
        type: 'compile',
        requirementId: req.id,
        requirementText: statement,
        message: 'ambiguous binding: "send the payment receipt" matches keys "payment", "receipt" of equal length',
      },
      {
        type: 'compile',
        requirementId: req.id,
        requirementText: statement,
        message: 'missing binding: "a refund is issued" matches no binding key',
      },
    ]);
    expect(result.unbound).toEqual([]);
    expect(result.checks).toEqual([]);
    expect(result.unobservable).toEqual([]);
  });

  it('only ambiguous phrases: one ambiguity error and no missing error', () => {
    const statement = 'WHEN a payment receipt fails, THE system SHALL respond within 2 seconds';
    const { req, result } = compileOne(statement);

    expect(result.errors).toEqual([
      { type: 'compile', requirementId: req.id, requirementText: statement, message: AMBIGUOUS_TRIGGER },
    ]);
    expect(result.unbound).toEqual([]);
    expect(result.checks).toEqual([]);
  });

  it('only missing phrases: unbound, no errors', () => {
    const { req, result } = compileOne(
      'WHEN a refund is issued, THE system SHALL send a refund notice within 5 seconds'
    );

    expect(result.errors).toEqual([]);
    expect(result.unbound).toEqual([
      { requirement: req, missingBindings: ['a refund is issued', 'send a refund notice'] },
    ]);
    expect(result.checks).toEqual([]);
  });
});
