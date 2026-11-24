import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import {
  extractTimingConstraint,
  determinePattern,
  parseRequirementStatement,
  parseRequirements,
} from '../../src/ears/parser.js';
import type { RequirementClauses, EARSPattern } from '../../src/ears/types.js';

// Feature: ears-compiler, Property 3: Timing constraint extraction
describe('Parser Property Tests', () => {
  it('Property 3: should extract timing constraints correctly for valid patterns', () => {
    const timingArbitrary = fc.record({
      value: fc.integer({ min: 1, max: 10000 }),
      unit: fc.oneof(
        fc.constant('seconds'),
        fc.constant('second'),
        fc.constant('milliseconds'),
        fc.constant('millisecond'),
        fc.constant('minutes'),
        fc.constant('minute'),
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

  // Feature: ears-compiler, Property 4: Error reporting for malformed requirements
  // **Validates: Requirements 1.8, 1.15, 9.1, 9.2**
  it('Property 4: rejects an IF statement with no THEN outside double quotes', () => {
    // Lowercase words cannot form THEN, so the only THEN is the optional quoted one.
    const word = fc.stringMatching(/^[a-z]{1,8}$/);
    const phrase = fc.array(word, { minLength: 1, maxLength: 4 }).map((ws) => ws.join(' '));
    const quotedThen = fc.constantFrom('', ' "THEN"', ' "IF x, THEN THE y SHALL z"');

    fc.assert(
      fc.property(
        phrase,
        quotedThen,
        phrase,
        phrase,
        fc.integer({ min: 1, max: 500 }),
        (condition, quote, system, response, lineNumber) => {
          const text = `IF ${condition}${quote}, THE ${system} SHALL ${response}`;
          const result = parseRequirementStatement(text, lineNumber);
          expect('type' in result).toBe(true);
          if ('type' in result) {
            expect(result.type).toBe('parse');
            expect(result.lineNumber).toBe(lineNumber);
            expect(result.message).toContain('requires THEN');
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});

// Feature: ears-compiler, Property 20: Batch processing completeness
describe('Property 20: Batch processing completeness', () => {
  type LineKind = 'valid' | 'malformed' | 'property' | 'other';
  interface GeneratedLine {
    kind: LineKind;
    raw: string;
  }

  // Lowercase words cannot form THE, SHALL, WHEN, IF, THEN or FOR ALL, so only
  // the template decides which list a line belongs to.
  const word = fc.stringMatching(/^[a-z]{1,8}$/);
  const phrase = fc.array(word, { minLength: 1, maxLength: 4 }).map((ws) => ws.join(' '));

  const numbered = (statement: fc.Arbitrary<string>) =>
    fc
      .tuple(fc.integer({ min: 1, max: 99 }), fc.constantFrom('', '  ', '    '), statement)
      .map(([n, indent, s]) => `${indent}${n}. ${s}`);

  const validStatement = fc.oneof(
    fc.tuple(phrase, phrase).map(([sys, resp]) => `THE ${sys} SHALL ${resp}`),
    fc.tuple(phrase, phrase, phrase).map(([t, sys, resp]) => `WHEN ${t}, THE ${sys} SHALL ${resp}`),
    fc.tuple(phrase, phrase, phrase).map(([t, sys, resp]) => `IF ${t}, THEN THE ${sys} SHALL ${resp}`),
    fc.tuple(phrase, phrase, phrase).map(([t, sys, resp]) => `WHILE ${t}, THE ${sys} SHALL ${resp}`),
  );

  const malformedStatement = fc.oneof(
    fc.tuple(phrase, phrase).map(([sys, resp]) => `THE ${sys} ${resp}`),
    fc.tuple(phrase, phrase).map(([sys, resp]) => `${sys} SHALL ${resp}`),
    fc.tuple(phrase, phrase).map(([t, sys]) => `WHEN ${t}, THE ${sys} SHALL`),
    fc.tuple(phrase, phrase).map(([a, b]) => `FOR ALL ${a}, ${b} holds`),
  );

  const propertyStatement = fc.oneof(
    fc.tuple(phrase, phrase, phrase).map(([a, b, c]) => `FOR ALL ${a}, ${b} SHALL ${c}`),
    fc.tuple(phrase, phrase, phrase).map(([a, sys, resp]) => `FOR ALL ${a}, THE ${sys} SHALL ${resp}`),
  );

  const otherLine = fc.oneof(
    fc.constantFrom('', '   '),
    fc.tuple(fc.integer({ min: 1, max: 4 }), phrase).map(([level, text]) => `${'#'.repeat(level)} ${text}`),
    fc.tuple(phrase, phrase).map(([a, b]) => `**User Story:** As a ${a}, I want ${b}`),
    fc.tuple(phrase, phrase).map(([sys, resp]) => `- THE ${sys} SHALL ${resp}`),
    fc.tuple(phrase, phrase).map(([a, b]) => `FOR ALL ${a} SHALL ${b}`),
  );

  const lineArb: fc.Arbitrary<GeneratedLine> = fc.oneof(
    numbered(validStatement).map((raw) => ({ kind: 'valid' as const, raw })),
    numbered(malformedStatement).map((raw) => ({ kind: 'malformed' as const, raw })),
    numbered(propertyStatement).map((raw) => ({ kind: 'property' as const, raw })),
    otherLine.map((raw) => ({ kind: 'other' as const, raw })),
  );

  it('puts every valid, malformed and property line in exactly one list with its line number', () => {
    fc.assert(
      fc.property(fc.array(lineArb, { minLength: 0, maxLength: 40 }), (lines) => {
        const result = parseRequirements({ markdown: lines.map((l) => l.raw).join('\n') });

        const expectedLines = (kind: LineKind) =>
          lines.flatMap((l, i) => (l.kind === kind ? [i + 1] : []));
        const trimmedAt = (lineNumber: number) => lines[lineNumber - 1].raw.trim();

        const requirementLines = result.requirements.map((r) => r.metadata.lineNumber);
        const errorLines = result.errors.map((e) => e.lineNumber);
        const skippedLines = result.skipped.map((s) => s.lineNumber);

        // Parser walks lines in order, so exact ordered equality also rules out duplicates.
        expect(requirementLines).toEqual(expectedLines('valid'));
        expect(errorLines).toEqual(expectedLines('malformed'));
        expect(skippedLines).toEqual(expectedLines('property'));

        for (const r of result.requirements) {
          expect(r.metadata.sourceText).toBe(trimmedAt(r.metadata.lineNumber).replace(/^\d+\.\s*/, ''));
        }
        for (const e of result.errors) {
          expect(e.type).toBe('parse');
          expect(e.context).toBe(trimmedAt(e.lineNumber!));
        }
        for (const s of result.skipped) {
          expect(s.reason).toBe('property');
          expect(s.text).toBe(trimmedAt(s.lineNumber));
        }

        const all = [...requirementLines, ...errorLines, ...skippedLines];
        expect(new Set(all).size).toBe(all.length);
        const otherLines = new Set(expectedLines('other'));
        expect(all.filter((n) => otherLines.has(n!))).toEqual([]);
      }),
      { numRuns: 100 }
    );
  });
});
