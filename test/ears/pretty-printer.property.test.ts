import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { parseRequirementStatement } from '../../src/ears/parser.js';
import { prettyPrint } from '../../src/ears/pretty-printer.js';

// Feature: ears-compiler, Property 1: Round-trip preservation
describe('Pretty Printer Property Tests', () => {
  it('Property 1: parse(print(req)) should produce equivalent requirement', () => {
    const requirementTextArbitrary = fc.oneof(
      fc.record({
        system: fc.string({ minLength: 1, maxLength: 20 }).filter(s => !s.includes('SHALL')),
        response: fc.string({ minLength: 1, maxLength: 30 }),
      }).map(r => `THE ${r.system} SHALL ${r.response}`),
      
      fc.record({
        when: fc.string({ minLength: 1, maxLength: 20 }),
        system: fc.string({ minLength: 1, maxLength: 20 }).filter(s => !s.includes('SHALL')),
        response: fc.string({ minLength: 1, maxLength: 30 }),
      }).map(r => `WHEN ${r.when}, THE ${r.system} SHALL ${r.response}`),
      
      fc.record({
        while: fc.string({ minLength: 1, maxLength: 20 }),
        system: fc.string({ minLength: 1, maxLength: 20 }).filter(s => !s.includes('SHALL')),
        response: fc.string({ minLength: 1, maxLength: 30 }),
      }).map(r => `WHILE ${r.while}, THE ${r.system} SHALL ${r.response}`)
    );

    fc.assert(
      fc.property(requirementTextArbitrary, (text) => {
        const parsed1 = parseRequirementStatement(text, 1);
        
        if ('type' in parsed1 && parsed1.type === 'parse') {
          return;
        }
        
        const printed = prettyPrint(parsed1);
        const parsed2 = parseRequirementStatement(printed, 1);
        
        if ('type' in parsed2 && parsed2.type === 'parse') {
          throw new Error(`Round-trip failed: ${text} -> ${printed} failed to parse`);
        }
        
        expect(parsed2.pattern).toBe(parsed1.pattern);
        expect(parsed2.clauses.system.trim()).toBe(parsed1.clauses.system.trim());
        expect(parsed2.clauses.response.trim()).toBe(parsed1.clauses.response.trim());
        
        if (parsed1.clauses.when) {
          expect(parsed2.clauses.when?.trim()).toBe(parsed1.clauses.when.trim());
        }
        if (parsed1.clauses.while) {
          expect(parsed2.clauses.while?.trim()).toBe(parsed1.clauses.while.trim());
        }
      }),
      { numRuns: 100 }
    );
  });
});
