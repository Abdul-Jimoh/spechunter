import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { createHash } from 'node:crypto';
import { specIdFor, specIdName } from '../../src/bugfix/spec-id.js';
// Feature: bugfix-and-mcp, Property 14: The Bugfix_Spec_Id is a stable v5 UUID under the SpecHunter_Namespace
// **Validates: Requirements 10.3, 10.13**
const RUNS = { numRuns: 200 };

const NAMESPACE_TEXT = '1523e4e2-49ef-474d-ae76-ec5a4001adf7';

/** RFC 9562 section 5.5, written apart from the implementation so the two can disagree. */
function referenceV5(name: string): string {
  const hexDigits = NAMESPACE_TEXT.split('-').join('');
  const namespace = new Uint8Array(16);
  for (let i = 0; i < 16; i++) namespace[i] = parseInt(hexDigits.substr(i * 2, 2), 16);
  const hash = createHash('sha1');
  hash.update(namespace);
  hash.update(new TextEncoder().encode(name));
  const octets = Array.from(hash.digest()).slice(0, 16);
  octets[6] = 0x50 + (octets[6]! % 16);
  octets[8] = 0x80 + (octets[8]! % 64);
  const hex = octets.map((b) => (b < 16 ? '0' : '') + b.toString(16)).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

const UUID_FORM = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const violationIdArb = fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER });
// Well-formed strings only: a lone surrogate encodes to U+FFFD in UTF-8, so two distinct
// ill-formed names could hash alike. Check_Ids are `req-<n>` in practice.
const checkIdArb = fc.oneof(
  fc.nat({ max: 100_000 }).map((n) => `req-${n}`),
  fc.string({ maxLength: 30, unit: 'grapheme' }),
  fc.string({ maxLength: 30 }),
);
const pairArb = fc.tuple(violationIdArb, checkIdArb);

describe('Property 14: the Bugfix_Spec_Id', () => {
  it('is a stable lowercase v5 UUID equal to an independent computation', () => {
    fc.assert(
      fc.property(violationIdArb, checkIdArb, (violationId, checkId) => {
        const id = specIdFor(violationId, checkId);
        expect(id).toMatch(UUID_FORM);
        expect(id[14]).toBe('5');
        expect(parseInt(id[19]!, 16) >> 2).toBe(0b10);
        expect(id).toBe(referenceV5(`${violationId}:${checkId}`));
        expect(specIdFor(violationId, checkId)).toBe(id);
      }),
      RUNS,
    );
  });

  it('gives distinct names and ids for distinct pairs', () => {
    fc.assert(
      fc.property(pairArb, pairArb, ([v1, c1], [v2, c2]) => {
        fc.pre(v1 !== v2 || c1 !== c2);
        expect(specIdName(v1, c1)).not.toBe(specIdName(v2, c2));
        expect(specIdFor(v1, c1)).not.toBe(specIdFor(v2, c2));
      }),
      RUNS,
    );
  });

  it('gives distinct ids when only one side of the pair differs', () => {
    fc.assert(
      fc.property(violationIdArb, checkIdArb, checkIdArb, (v, c1, c2) => {
        fc.pre(c1 !== c2);
        expect(specIdFor(v, c1)).not.toBe(specIdFor(v, c2));
        expect(specIdFor(v, c1)).not.toBe(specIdFor(v + 1, c1));
      }),
      RUNS,
    );
  });
});
