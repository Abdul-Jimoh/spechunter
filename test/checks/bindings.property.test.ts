import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { loadBindings, resolveBinding, normalizePhrase } from '../../src/checks/bindings.js';
import type { BindingFile, ErrorConditionRule, SpanBinding } from '../../src/checks/types.js';
import { ERROR_CONDITION_OPERATORS } from '../../src/checks/types.js';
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

// ---------------------------------------------------------------------------
// Property 23: invalid error condition rules
// ---------------------------------------------------------------------------

const ALLOWED_RULE_KEYS: readonly string[] = ['attribute', ...ERROR_CONDITION_OPERATORS];

// JSON writes -0 as 0, so -0 is folded away to keep "preserved exactly" meaningful.
const finiteNumberArb = fc
  .double({ noNaN: true, noDefaultInfinity: true })
  .map(n => (Object.is(n, -0) ? 0 : n));
const primitiveArb = fc.oneof(fc.string({ maxLength: 10 }), finiteNumberArb, fc.boolean());
const ruleAttributeArb = fc.string({ minLength: 1, maxLength: 15 });
const nonPrimitiveArb = fc.oneof(
  fc.constant(null),
  fc.array(fc.jsonValue(), { maxLength: 3 }),
  fc.dictionary(fc.string({ maxLength: 5 }), fc.jsonValue(), { maxKeys: 3 })
);

/** One operator with a well-typed operand. */
const operatorEntryArb: fc.Arbitrary<[string, unknown]> = fc.oneof(
  fc.tuple(fc.constantFrom('equals', 'notEquals'), primitiveArb),
  fc.tuple(fc.constantFrom('gte', 'lte'), finiteNumberArb)
);

const validRuleArb: fc.Arbitrary<ErrorConditionRule> = fc.oneof(
  errorConditionRuleArb,
  fc
    .tuple(ruleAttributeArb, operatorEntryArb)
    .map(([attribute, [op, operand]]) => ({ attribute, [op]: operand }) as ErrorConditionRule)
);

interface InvalidRule {
  kind: string;
  value: unknown;
  /** Words the message must name besides the phrase. */
  mentions: string[];
}

const notAnObjectArb: fc.Arbitrary<InvalidRule> = fc
  .oneof(
    fc.string({ maxLength: 10 }),
    finiteNumberArb,
    fc.boolean(),
    fc.constant(null),
    fc.array(fc.jsonValue(), { maxLength: 3 })
  )
  .map(value => ({ kind: 'not an object', value, mentions: [] }));

const badAttributeArb: fc.Arbitrary<InvalidRule> = fc
  .tuple(
    fc.option(fc.oneof(fc.constant(''), finiteNumberArb, fc.boolean(), nonPrimitiveArb), { nil: undefined }),
    operatorEntryArb
  )
  .map(([attribute, [op, operand]]) => ({
    kind: 'bad attribute',
    value: attribute === undefined ? { [op]: operand } : { attribute, [op]: operand },
    mentions: [],
  }));

const zeroOperatorsArb: fc.Arbitrary<InvalidRule> = ruleAttributeArb.map(attribute => ({
  kind: 'zero operators',
  value: { attribute },
  mentions: [],
}));

const severalOperatorsArb: fc.Arbitrary<InvalidRule> = fc
  .tuple(
    ruleAttributeArb,
    fc.subarray([...ERROR_CONDITION_OPERATORS], { minLength: 2 }),
    fc.array(primitiveArb, { minLength: 4, maxLength: 4 }),
    fc.array(finiteNumberArb, { minLength: 4, maxLength: 4 })
  )
  .map(([attribute, ops, primitives, numbers]) => ({
    kind: 'several operators',
    value: Object.fromEntries([
      ['attribute', attribute],
      ...ops.map((op, i) => [op, op === 'gte' || op === 'lte' ? numbers[i] : primitives[i]]),
    ]),
    mentions: ops,
  }));

const unknownKeyArb: fc.Arbitrary<InvalidRule> = fc
  .tuple(
    validRuleArb,
    fc.string({ minLength: 1, maxLength: 10 }).filter(key => !ALLOWED_RULE_KEYS.includes(key)),
    fc.jsonValue()
  )
  .map(([rule, key, extra]) => ({
    kind: 'unknown key',
    // fromEntries so a key such as "__proto__" becomes an own property, as JSON.parse makes it.
    value: Object.fromEntries([...Object.entries(rule), [key, extra]]),
    mentions: [key],
  }));

const wrongComparisonOperandArb: fc.Arbitrary<InvalidRule> = fc
  .tuple(
    ruleAttributeArb,
    fc.constantFrom('gte', 'lte'),
    fc.oneof(fc.string({ maxLength: 10 }), fc.boolean(), nonPrimitiveArb)
  )
  .map(([attribute, op, operand]) => ({
    kind: 'non-number gte/lte',
    value: { attribute, [op]: operand },
    mentions: [op],
  }));

const wrongEqualityOperandArb: fc.Arbitrary<InvalidRule> = fc
  .tuple(ruleAttributeArb, fc.constantFrom('equals', 'notEquals'), nonPrimitiveArb)
  .map(([attribute, op, operand]) => ({
    kind: 'non-primitive equals/notEquals',
    value: { attribute, [op]: operand },
    mentions: [op],
  }));

const invalidRuleArb: fc.Arbitrary<InvalidRule> = fc.oneof(
  notAnObjectArb,
  badAttributeArb,
  zeroOperatorsArb,
  severalOperatorsArb,
  unknownKeyArb,
  wrongComparisonOperandArb,
  wrongEqualityOperandArb
);

const rulePhraseArb = fc.string({ minLength: 1, maxLength: 30 });

function bindingFileWithRule(phrase: string, errorCondition: unknown): string {
  return JSON.stringify({
    version: '1.0',
    bindings: Object.fromEntries([[phrase, { spanName: 'http.checkout', errorCondition }]]),
  });
}

// Feature: ears-compiler, Property 23: Invalid error condition rules are rejected
describe('Property 23: Invalid error condition rules are rejected', () => {
  // **Validates: Requirements 4.7, 4.8, 4.9, 4.10, 4.11**

  it('rejects every malformed errorCondition with a BindingError naming the phrase', () => {
    fc.assert(
      fc.property(rulePhraseArb, invalidRuleArb, (phrase, invalid) => {
        const loaded = loadBindings(bindingFileWithRule(phrase, invalid.value));
        expect(loaded).toMatchObject({ type: 'binding' });
        if (!('message' in loaded)) return;
        expect(loaded.message).toContain(`"${phrase}"`);
        for (const word of invalid.mentions) expect(loaded.message).toContain(word);
      }),
      { numRuns: 300 }
    );
  });

  it('each malformed case is rejected on its own', () => {
    const cases = [
      notAnObjectArb,
      badAttributeArb,
      zeroOperatorsArb,
      severalOperatorsArb,
      unknownKeyArb,
      wrongComparisonOperandArb,
      wrongEqualityOperandArb,
    ];
    for (const caseArb of cases) {
      fc.assert(
        fc.property(rulePhraseArb, caseArb, (phrase, invalid) => {
          const loaded = loadBindings(bindingFileWithRule(phrase, invalid.value));
          expect(loaded, invalid.kind).toMatchObject({ type: 'binding' });
          if ('message' in loaded) expect(loaded.message).toContain(`"${phrase}"`);
        }),
        { numRuns: 100 }
      );
    }
  });

  it('accepts every valid errorCondition and preserves it exactly', () => {
    fc.assert(
      fc.property(rulePhraseArb, validRuleArb, (phrase, rule) => {
        const loaded = loadBindings(bindingFileWithRule(phrase, rule));
        expect('version' in loaded).toBe(true);
        if (!('version' in loaded)) return;
        const loadedRule = loaded.bindings[phrase]?.errorCondition;
        expect(loadedRule).toEqual(rule);
        for (const op of ERROR_CONDITION_OPERATORS) {
          expect(typeof loadedRule?.[op]).toBe(typeof rule[op]);
        }
      }),
      { numRuns: 200 }
    );
  });
});
