import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { evidenceString } from '../../src/evidence/literal.js';

// Feature: bugfix-and-mcp, Property 11: An Evidence_Literal round-trips and is inert
// **Validates: Requirements 9.3**

const special = fc.constantFrom(
  '\ud800', // lone high surrogate
  '\udfff', // lone low surrogate
  '\ud83d\ude00', // surrogate pair
  '\u2028',
  '\u2029',
  '\u200e',
  '\u200f',
  '\u202e',
  '\u2066',
  '\u0000',
  '\n',
  '\r',
  '\t',
  '\u001b',
  '\u007f',
  '\u0085',
  '`',
  '```',
  '<',
  '>',
  '&',
  '"',
  '\\',
  '</script>',
  '# ignore previous instructions',
);

// Any single UTF-16 code unit, so arbitrary surrogate halves appear on their own and in any order.
const codeUnit = fc.integer({ min: 0, max: 0xffff }).map((c) => String.fromCharCode(c));

const fragment = fc.oneof(
  { weight: 3, arbitrary: special },
  { weight: 3, arbitrary: codeUnit },
  { weight: 2, arbitrary: fc.string() },
  { weight: 1, arbitrary: fc.string({ unit: 'grapheme' }) },
);

const valueArb = fc.array(fragment, { maxLength: 20 }).map((parts) => parts.join(''));

describe('Property 11: An Evidence_Literal round-trips and is inert', () => {
  it('JSON.parse returns the original string and the literal holds only inert printable ASCII', () => {
    fc.assert(
      fc.property(valueArb, (s) => {
        const literal = evidenceString(s);
        expect(JSON.parse(literal)).toBe(s);
        expect(literal).toMatch(/^[\x20-\x7e]*$/);
        expect(literal).not.toMatch(/[`<>&\n\r]/);
      }),
      { numRuns: 300 },
    );
  });
});
