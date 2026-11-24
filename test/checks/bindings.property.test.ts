import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { loadBindings, resolveBinding, normalizePhrase } from '../../src/checks/bindings.js';
import type { BindingFile, SpanBinding } from '../../src/checks/types.js';
import { errorConditionRuleArb } from '../evaluator/arbitraries.js';

// Clause words never contain "z"; decoy keys always do, so decoys can never match.
const clauseWordArb = fc.stringMatching(/^[a-y]{1,8}$/);
const decoyKeyArb = fc.stringMatching(/^[a-y]{0,4}z[a-z]{0,4}$/);

const spanBindingArb: fc.Arbitrary<SpanBinding> = fc.record({
  spanName: fc.string({ minLength: 1, maxLength: 30 }).filter(s => s.trim().length > 0),
});

// A run of whole words taken from the clause, so the key is a substring of it.
function wordRunArb(words: string[]): fc.Arbitrary<string> {
  return fc
    .integer({ min: 0, max: words.length - 1 })
    .chain(start =>
      fc.integer({ min: start + 1, max: words.length }).map(end => words.slice(start, end).join(' '))
    );
}

function randomCase(text: string): fc.Arbitrary<string> {
  return fc
    .array(fc.boolean(), { minLength: text.length, maxLength: text.length })
    .map(flags => [...text].map((ch, i) => (flags[i] ? ch.toUpperCase() : ch)).join(''));
}

const scenarioArb = fc
  .array(clauseWordArb, { minLength: 1, maxLength: 10 })
  .chain(words =>
    fc.record({
      words: fc.constant(words),
      keys: fc.uniqueArray(wordRunArb(words), { minLength: 1, maxLength: 5 }),
      decoys: fc.uniqueArray(decoyKeyArb, { maxLength: 3 }),
    })
  )
  .chain(s =>
    fc.record({
      clause: randomCase(s.words.join(' ')),
      keys: fc.constant(s.keys),
      decoys: fc.constant(s.decoys),
      spans: fc.array(spanBindingArb, {
        minLength: s.keys.length + s.decoys.length,
        maxLength: s.keys.length + s.decoys.length,
      }),
    })
  )
  .map(({ clause, keys, decoys, spans }) => {
    const allKeys = [...keys, ...decoys];
    const bindings: BindingFile = { version: '1.0', bindings: {} };
    allKeys.forEach((key, i) => {
      bindings.bindings[key] = spans[i];
    });
    return { clause, keys, bindings };
  });

// Feature: ears-compiler, Property 5: Binding resolution determinism
describe('Binding Resolution Property Tests', () => {
  it('Property 5: resolves substring keys deterministically, longest key wins, ties are ambiguous', () => {
    // **Validates: Requirements 4.1, 4.2, 4.4, 5.7**
    fc.assert(
      fc.property(scenarioArb, ({ clause, keys, bindings }) => {
        const loaded = loadBindings(JSON.stringify(bindings));
        expect('version' in loaded).toBe(true);
        if (!('version' in loaded)) return;

        const first = resolveBinding(clause, loaded);
        expect(resolveBinding(clause, loaded)).toEqual(first);

        const longest = Math.max(...keys.map(k => k.length));
        const winners = keys.filter(k => k.length === longest).sort();

        if (winners.length === 1) {
          expect(first).toEqual({
            status: 'bound',
            key: winners[0],
            binding: bindings.bindings[winners[0]],
          });
        } else {
          expect(first).toEqual({ status: 'ambiguous', keys: winners });
        }
      }),
      { numRuns: 200 }
    );
  });

  it('every key taken from a clause as whole words resolves when it is the only key', () => {
    fc.assert(
      fc.property(scenarioArb, ({ clause, keys, bindings }) => {
        for (const key of keys) {
          const single: BindingFile = { version: '1.0', bindings: { [key]: bindings.bindings[key] } };
          expect(resolveBinding(clause, single)).toMatchObject({ status: 'bound', key });
        }
      }),
      { numRuns: 100 }
    );
  });

  it('keys that are not whole-word runs of the clause never match', () => {
    fc.assert(
      fc.property(
        fc.array(clauseWordArb, { minLength: 1, maxLength: 10 }),
        fc.uniqueArray(decoyKeyArb, { minLength: 1, maxLength: 5 }),
        (words, decoys) => {
          const bindings: BindingFile = { version: '1.0', bindings: {} };
          for (const d of decoys) bindings.bindings[d] = { spanName: 'decoy' };
          expect(resolveBinding(words.join(' '), bindings)).toEqual({ status: 'missing' });
        }
      ),
      { numRuns: 100 }
    );
  });

  it('a strict part of a single word never matches', () => {
    fc.assert(
      fc.property(
        fc.stringMatching(/^[a-y]{2,10}$/),
        fc.integer({ min: 0, max: 9 }),
        fc.integer({ min: 1, max: 9 }),
        (word, start, length) => {
          const part = word.slice(start, start + length);
          // "xx" pads the clause, so a part equal to "xx" would legitimately match.
          fc.pre(part.length > 0 && part.length < word.length && part !== 'xx');
          const bindings: BindingFile = { version: '1.0', bindings: { [part]: { spanName: 'part' } } };
          expect(resolveBinding(`xx ${word} xx`, bindings)).toEqual({ status: 'missing' });
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should handle empty binding maps consistently', () => {
    const emptyBindingFile: BindingFile = { version: '1.0', bindings: {} };

    fc.assert(
      fc.property(fc.string({ minLength: 1, maxLength: 30 }), phrase => {
        expect(resolveBinding(phrase, emptyBindingFile)).toEqual({ status: 'missing' });
      }),
      { numRuns: 100 }
    );
  });

  it('should preserve binding structure through the load cycle', () => {
    const bindingArbitrary = fc.record({
      version: fc.constant('1.0'),
      bindings: fc.dictionary(
        fc.string({ minLength: 1, maxLength: 20 }),
        fc.record(
          {
            spanName: fc.string({ minLength: 1, maxLength: 30 }),
            attributes: fc.array(
              fc.record(
                {
                  key: fc.string({ minLength: 1, maxLength: 15 }),
                  value: fc.oneof(fc.string({ maxLength: 15 }), fc.integer({ min: 0, max: 1000 })),
                },
                { requiredKeys: ['key'] }
              ),
              { minLength: 1, maxLength: 3 }
            ),
            errorCondition: errorConditionRuleArb,
            correlationAttribute: fc.string({ minLength: 1, maxLength: 15 }),
          },
          { requiredKeys: ['spanName'] }
        ),
        { minKeys: 1, maxKeys: 10 }
      ),
    });

    fc.assert(
      fc.property(bindingArbitrary, bindingFile => {
        const loaded = loadBindings(JSON.stringify(bindingFile));
        expect('version' in loaded).toBe(true);
        if ('version' in loaded) {
          expect(loaded.bindings).toEqual(JSON.parse(JSON.stringify(bindingFile.bindings)));
        }
      }),
      { numRuns: 100 }
    );
  });

  it('normalization makes resolution case- and whitespace-insensitive', () => {
    fc.assert(
      fc.property(scenarioArb, ({ clause, bindings }) => {
        const spaced = clause.split(' ').join('   ').toUpperCase();
        expect(resolveBinding(spaced, bindings)).toEqual(resolveBinding(normalizePhrase(clause), bindings));
      }),
      { numRuns: 100 }
    );
  });
});
