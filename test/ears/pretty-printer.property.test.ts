import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { parseRequirementStatement } from '../../src/ears/parser.js';
import { prettyPrint } from '../../src/ears/pretty-printer.js';

// Random text must not contain EARS keywords or double quotes (quoted text is
// literal to the parser), or it would change the sentence structure.
const KEYWORDS = /SHALL|THE|WHEN|WHILE|WHERE|IF|"/;
const freeText = (maxLength: number): fc.Arbitrary<string> =>
  fc.string({ minLength: 1, maxLength }).filter(s => !KEYWORDS.test(s));
const filledText = (maxLength: number): fc.Arbitrary<string> =>
  freeText(maxLength).filter(s => s.trim().length > 0);
const blankText = fc.stringMatching(/^ {0,4}$/);

function sentences(system: fc.Arbitrary<string>, response: fc.Arbitrary<string>): fc.Arbitrary<string> {
  return fc.oneof(
    fc.record({ system, response }).map(r => `THE ${r.system} SHALL ${r.response}`),
    fc
      .record({ when: filledText(20), system, response })
      .map(r => `WHEN ${r.when}, THE ${r.system} SHALL ${r.response}`),
    fc
      .record({ while: filledText(20), system, response })
      .map(r => `WHILE ${r.while}, THE ${r.system} SHALL ${r.response}`)
  );
}

// Feature: ears-compiler, Property 1: Round-trip preservation
describe('Pretty Printer Property Tests', () => {
  it('Property 1: parse(print(req)) should produce equivalent requirement', () => {
    fc.assert(
      fc.property(sentences(filledText(20), filledText(30)), text => {
        const parsed1 = parseRequirementStatement(text, 1);
        if ('type' in parsed1) {
          throw new Error(`Valid sentence failed to parse: ${JSON.stringify(text)}: ${parsed1.message}`);
        }

        const printed = prettyPrint(parsed1);
        const parsed2 = parseRequirementStatement(printed, 1);
        if ('type' in parsed2) {
          throw new Error(`Round-trip failed: ${text} -> ${printed} failed to parse`);
        }

        expect(parsed2.pattern).toBe(parsed1.pattern);
        expect(parsed2.clauses).toEqual(parsed1.clauses);
      }),
      { numRuns: 100 }
    );
  });

  it('Property 1 boundary: blank system or response text is a parse error with a line number', () => {
    const blankSystem = sentences(blankText, filledText(30));
    const blankResponse = sentences(filledText(20), blankText);

    fc.assert(
      fc.property(fc.oneof(blankSystem, blankResponse), fc.integer({ min: 1, max: 500 }), (text, line) => {
        const result = parseRequirementStatement(text, line);
        expect(result).toMatchObject({ type: 'parse', lineNumber: line });
      }),
      { numRuns: 100 }
    );
  });

  it('the seed that used to fail now reports a blank system', () => {
    expect(parseRequirementStatement('THE   SHALL  ', 1)).toMatchObject({
      type: 'parse',
      message: 'Missing system name between THE and SHALL',
    });
  });
});
