import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { searchText } from '../../src/bugfix/area-search.js';

// Feature: bugfix-and-mcp, Property 22: File search is literal, case-sensitive, line-by-line
// **Validates: Requirements 12.2, 12.8**

const RUNS = { numRuns: 200 };

// A small alphabet so terms and texts collide often: regex metacharacters, both cases of two letters, a space.
const TERM_CHARS = ['a', 'A', 'b', 'B', ':', '{', '}', '*', '/', '.', '+', '?', '(', ')', '[', ']', '^', '$', '|', '\\', '-', ' '];
const charArb = fc.constantFrom(...TERM_CHARS);
const termArb = fc.array(charArb, { minLength: 1, maxLength: 5 }).map((cs) => cs.join(''));
const termsArb = fc.uniqueArray(termArb, { minLength: 1, maxLength: 5 });

/** Text built from pieces of the terms, stray characters and line breaks, so matches and near misses both occur. */
function textArb(terms: readonly string[]): fc.Arbitrary<string> {
  const piece = fc.oneof(
    fc.constantFrom(...terms),
    fc.constantFrom(...terms).map(swapCase),
    charArb,
    fc.constantFrom('\n', '\r\n'),
  );
  return fc.array(piece, { maxLength: 30 }).map((ps) => ps.join(''));
}

function swapCase(s: string): string {
  let out = '';
  for (const c of s) out += c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase();
  return out;
}

/** Lines cut at each `\n` by hand, with any `\r` left on the line as plain text. */
function oracleLines(text: string): string[] {
  const lines: string[] = [];
  let current = '';
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') {
      lines.push(current);
      current = '';
    } else {
      current += text[i];
    }
  }
  lines.push(current);
  return lines;
}

/** Code unit comparison at every offset; no regular expression and no `includes`. */
function oracleContains(line: string, term: string): boolean {
  for (let start = 0; start + term.length <= line.length; start++) {
    let same = true;
    for (let k = 0; k < term.length && same; k++) same = line.charCodeAt(start + k) === term.charCodeAt(k);
    if (same) return true;
  }
  return false;
}

function oracleMatches(text: string, terms: readonly string[]): { line: number; term: string }[] {
  const out: { line: number; term: string }[] = [];
  oracleLines(text).forEach((line, index) => {
    for (const term of terms) if (oracleContains(line, term)) out.push({ line: index + 1, term });
  });
  return out;
}

const caseArb = termsArb.chain((terms) => fc.record({ terms: fc.constant(terms), text: textArb(terms) }));

describe('Property 22: File search is literal, case-sensitive, line-by-line', () => {
  it('records exactly the oracle (line, term) pairs in line then term order', () => {
    fc.assert(
      fc.property(caseArb, ({ terms, text }) => {
        const expected = oracleMatches(text, terms);
        const found = searchText({ path: 'src/x.ts', text }, terms);
        if (expected.length === 0) {
          expect(found).toBeUndefined();
        } else {
          expect(found).toEqual({ path: 'src/x.ts', matches: expected });
        }
      }),
      RUNS,
    );
  });

  it('never matches a term split across a line break', () => {
    const splitArb = termArb
      .filter((t) => t.length >= 2)
      .chain((term) =>
        fc.record({
          term: fc.constant(term),
          cut: fc.integer({ min: 1, max: term.length - 1 }),
          eol: fc.constantFrom('\n', '\r\n'),
        }),
      );
    fc.assert(
      fc.property(splitArb, ({ term, cut, eol }) => {
        // Each half is shorter than the term, so only a match across the break could find it.
        const text = `${term.slice(0, cut)}${eol}${term.slice(cut)}`;
        expect(searchText({ path: 'f', text }, [term])).toBeUndefined();
      }),
      RUNS,
    );
  });

  it('does not match a different-case variant of a term', () => {
    const variantArb = termArb.filter((t) => swapCase(t) !== t);
    fc.assert(
      fc.property(variantArb, (term) => {
        // Same length and different code units, so a case-folding match is the only way to find it.
        expect(searchText({ path: 'f', text: swapCase(term) }, [term])).toBeUndefined();
        expect(searchText({ path: 'f', text: swapCase(term) }, [swapCase(term)])).toBeDefined();
      }),
      RUNS,
    );
  });

  it('gives the same lines and terms for \\n and \\r\\n line endings', () => {
    fc.assert(
      fc.property(caseArb, ({ terms, text }) => {
        const lf = text.split('\r\n').join('\n');
        const crlf = lf.split('\n').join('\r\n');
        expect(searchText({ path: 'f', text: crlf }, terms)).toEqual(searchText({ path: 'f', text: lf }, terms));
      }),
      RUNS,
    );
  });
});
