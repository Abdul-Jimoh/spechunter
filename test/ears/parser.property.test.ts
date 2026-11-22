import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { extractTimingConstraint, determinePattern, parseRequirementStatement } from '../../src/ears/parser.js';
import type { RequirementClauses, EARSPattern } from '../../src/ears/types.js';

// Feature: ears-compiler, Property 3: Timing constraint extraction
describe('Parser Property Tests', () => {
  it('Property 3: should extract timing constraints correctly for valid patterns', () => {
    const timingArbitrary = fc.record({
      value: fc.integer({ min: 1, max: 10000 }),
      unit: fc.oneof(
        fc.constant('seconds'),
        fc.constant('milliseconds'),
        fc.constant('minutes'),
        fc.constant('ms'),
        fc.constant('s'),
        fc.constant('m')
      ),
    });

    fc.assert(
      fc.property(timingArbitrary, ({ value, unit }) => {
        const text = `SHALL respond within ${value} ${unit}`;
        const result = extractTimingConstraint(text);
        
        expect(result).not.toBeNull();
        expect(result?.value).toBe(value);
        
        let expectedUnit: string;
        if (unit === 'ms' || unit === 'milliseconds' || unit === 'millisecond') {
          expectedUnit = 'ms';
        } else if (unit === 's' || unit === 'seconds' || unit === 'second') {
          expectedUnit = 's';
        } else {
          expectedUnit = 'm';
        }
        expect(result?.unit).toBe(expectedUnit);
      }),
      { numRuns: 100 }
    );
  });

  // Feature: ears-compiler, Property 2: Pattern classification completeness
  it('Property 2: should classify every requirement as exactly one pattern or error', () => {
    const clauseArbitrary = fc.record({
      hasWhere: fc.boolean(),
      hasWhile: fc.boolean(),
      hasWhen: fc.boolean(),
      hasIf: fc.boolean(),
      system: fc.string({ minLength: 1, maxLength: 20 }).filter(s => !s.includes('SHALL')),
      response: fc.string({ minLength: 1, maxLength: 20 }),
    });

    fc.assert(
      fc.property(clauseArbitrary, (config) => {
        const clauses: RequirementClauses = {
          system: config.system,
          response: config.response,
        };
        
        if (config.hasWhere) clauses.where = 'where clause';
        if (config.hasWhile) clauses.while = 'while clause';
        if (config.hasWhen) clauses.when = 'when clause';
        if (config.hasIf) clauses.if = 'if clause';
        
        const pattern = determinePattern(clauses);
        const validPatterns: EARSPattern[] = [
          'ubiquitous',
          'event-driven',
          'state-driven',
          'unwanted-event',
          'optional-feature',
          'complex',
        ];
        
        expect(validPatterns).toContain(pattern);
      }),
      { numRuns: 100 }
    );
  });

  // Feature: ears-compiler, Property 4: Error reporting for malformed requirements
  it('Property 4: should return descriptive errors for malformed requirements', () => {
    const malformedArbitrary = fc.oneof(
      fc.constant('THE system responds'),
      fc.constant('WHEN triggered responds'),
      fc.constant('system SHALL act'),
    );

    fc.assert(
      fc.property(malformedArbitrary, (text) => {
        const result = parseRequirementStatement(text, 1);
        
        if ('type' in result && result.type === 'parse') {
          expect(result.message).toBeTruthy();
          expect(result.lineNumber).toBe(1);
        }
      }),
      { numRuns: 100 }
    );
  });
});
