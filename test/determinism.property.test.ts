import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { parseRequirements } from '../src/ears/parser.js';
import { compileRequirements } from '../src/checks/compiler.js';
import type { BindingFile } from '../src/checks/types.js';

// Evaluator determinism is Property 11 in test/evaluator/reference.property.test.ts.
// **Validates: Requirements 12.4, 12.5**

const wordArb = fc.constantFrom('checkout', 'order', 'payment', 'cart', 'email', 'login');
const phraseArb = fc.array(wordArb, { minLength: 1, maxLength: 2 }).map((w) => w.join(' '));
const timingArb = fc.constantFrom('within 2 seconds', 'within 500 ms', 'within 1 minute');

// Mixes every line kind the parser distinguishes: requirements of each shape, a parse
// error, a property line, headings, blank lines and prose.
const lineArb = fc.oneof(
  fc.tuple(phraseArb, timingArb).map(([p, t]) => `THE ${p} SHALL respond ${t}`),
  fc.tuple(phraseArb, phraseArb, timingArb).map(([a, b, t]) => `WHEN ${a} happens, THE system SHALL ${b} ${t}`),
  fc.tuple(phraseArb, timingArb).map(([a, t]) => `WHEN ${a} happens, THE system SHALL respond ${t}`),
  phraseArb.map((p) => `THE ${p} SHALL fail fewer than 5% of requests over any 5-minute window`),
  phraseArb.map((p) => `IF ${p} breaks, THEN THE system SHALL log it`),
  phraseArb.map((p) => `THE ${p} responds`),
  phraseArb.map((p) => `FOR ALL ${p} inputs, parsing SHALL succeed`),
);

const markdownArb = fc
  .array(
    fc.oneof(
      { weight: 5, arbitrary: lineArb.map((l) => ({ numbered: true, text: l })) },
      { weight: 1, arbitrary: fc.constantFrom('# Requirements', '', 'Some prose.').map((t) => ({ numbered: false, text: t })) },
    ),
    { maxLength: 12 },
  )
  .map((lines) => lines.map((l, i) => (l.numbered ? `${i + 1}. ${l.text}` : l.text)).join('\n'));

const bindingsArb: fc.Arbitrary<BindingFile> = fc
  .uniqueArray(phraseArb, { maxLength: 6 })
  .map((keys) => ({
    version: '1.0',
    bindings: Object.fromEntries(keys.map((k, i) => [k, { spanName: `span.${i}`, correlationAttribute: i % 2 ? 'order.id' : undefined }])),
  }))
  .map((file) => JSON.parse(JSON.stringify(file)) as BindingFile);

describe('Parser and compiler determinism', () => {
  it('parsing the same markdown twice gives deep-equal results', () => {
    fc.assert(
      fc.property(markdownArb, fc.option(fc.constant('specs/x/requirements.md'), { nil: undefined }), (markdown, filePath) => {
        const input = { markdown, filePath };
        const before = structuredClone(input);
        const first = parseRequirements(input);
        expect(parseRequirements(input)).toEqual(first);
        expect(input).toEqual(before);
      }),
    );
  });

  it('compiling the same requirements and bindings twice gives deep-equal results without mutating them', () => {
    fc.assert(
      fc.property(markdownArb, bindingsArb, fc.boolean(), (markdown, bindings, repeatFirst) => {
        const parsed = parseRequirements({ markdown }).requirements;
        // A repeated requirement exercises the per-call duplicate check-id suffixing.
        const requirements = repeatFirst && parsed.length > 0 ? [...parsed, parsed[0]] : parsed;
        const input = { requirements, bindings };
        const before = structuredClone(input);
        const first = compileRequirements(input);
        expect(compileRequirements(input)).toEqual(first);
        expect(input).toEqual(before);
      }),
    );
  });
});
