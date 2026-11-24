import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { isErrorSpan } from '../../src/evaluator/reference.js';
import type { AttributeValue, ErrorConditionRule } from '../../src/checks/types.js';
import type { TraceSpan } from '../../src/evaluator/types.js';
import { errorConditionRuleArb, spanStatusArb } from './arbitraries.js';

// Numbers and their string forms share a pool, so strict-equality mistakes (500 vs "500") come up often.
const NUMBERS = [-1, 0, 1, 1.5, 200, 404, 500, 503] as const;
// "toString" and "constructor" are inherited by plain objects; they must not count as present.
const KEYS = ['http.status_code', 'payment.result', 'error', 'toString', 'constructor'] as const;

const numberArb = fc.oneof(fc.constantFrom(...NUMBERS), fc.integer({ min: -1_000, max: 1_000 }));
const valueArb: fc.Arbitrary<AttributeValue> = fc.oneof(
  numberArb,
  numberArb.map(String),
  fc.boolean(),
  fc.constantFrom('', 'true', 'false', 'declined', 'ok'),
);
const keyArb = fc.constantFrom(...KEYS);

// Built with Object.fromEntries so the attributes object has the ordinary prototype.
const attributesArb = fc
  .uniqueArray(fc.tuple(keyArb, valueArb), { selector: ([key]) => key, maxLength: KEYS.length })
  .map((entries) => Object.fromEntries(entries) as Record<string, AttributeValue>);

const spanArb: fc.Arbitrary<TraceSpan> = fc
  .record({ attributes: attributesArb, status: fc.option(spanStatusArb, { nil: undefined }) })
  .map(({ attributes, status }) => ({
    spanId: 'span-1',
    traceId: 'trace-1',
    spanName: 'http.checkout',
    startTime: 0,
    endTime: 10,
    attributes,
    ...(status === undefined ? {} : { status }),
  }));

const ruleArb: fc.Arbitrary<ErrorConditionRule> = fc.oneof(
  fc.record({ attribute: keyArb, equals: valueArb }),
  fc.record({ attribute: keyArb, notEquals: valueArb }),
  fc.record({ attribute: keyArb, gte: numberArb }),
  fc.record({ attribute: keyArb, lte: numberArb }),
  errorConditionRuleArb,
);

/** The design's error span table, written out independently of the implementation. */
function oracle(span: TraceSpan, rule: ErrorConditionRule | undefined): boolean {
  if (rule === undefined) return span.status === 'ERROR';
  if (!Object.prototype.hasOwnProperty.call(span.attributes, rule.attribute)) return false;
  const value = span.attributes[rule.attribute];
  if ('equals' in rule) return typeof value === typeof rule.equals && value === rule.equals;
  if ('notEquals' in rule) return !(typeof value === typeof rule.notEquals && value === rule.notEquals);
  if (typeof value !== 'number') return false;
  if ('gte' in rule) return value >= (rule.gte as number);
  return value <= (rule.lte as number);
}

// A span that may or may not carry the rule's attribute, with that attribute's value drawn from the pool.
const spanAndRuleArb = fc
  .tuple(spanArb, ruleArb, fc.option(valueArb, { nil: undefined }), fc.boolean())
  .map(([span, rule, value, setValue]) => {
    if (!setValue) return { span, rule };
    const attributes = { ...span.attributes };
    if (value === undefined) delete attributes[rule.attribute];
    else attributes[rule.attribute] = value;
    return { span: { ...span, attributes }, rule };
  });

const withStatus = (span: TraceSpan, status: TraceSpan['status']): TraceSpan => {
  const { status: _ignored, ...rest } = span;
  return status === undefined ? rest : { ...rest, status };
};

// Feature: ears-compiler, Property 22: Error span classification
describe('Property 22: Error span classification', () => {
  // **Validates: Requirements 14.1, 14.2, 14.3, 14.4, 14.5, 14.6, 14.7, 14.8, 14.9, 14.10**

  it('agrees with the design table for any span and optional rule', () => {
    fc.assert(
      fc.property(spanAndRuleArb, fc.boolean(), ({ span, rule }, useRule) => {
        const r = useRule ? rule : undefined;
        expect(isErrorSpan(span, r)).toBe(oracle(span, r));
      }),
      { numRuns: 500 },
    );
  });

  it('without a rule, a span is an error exactly when its status is ERROR', () => {
    fc.assert(
      fc.property(spanArb, (span) => {
        expect(isErrorSpan(span)).toBe(span.status === 'ERROR');
      }),
      { numRuns: 100 },
    );
  });

  it('with a rule, the span status never changes the result', () => {
    fc.assert(
      fc.property(spanAndRuleArb, fc.option(spanStatusArb, { nil: undefined }), ({ span, rule }, status) => {
        expect(isErrorSpan(withStatus(span, status), rule)).toBe(isErrorSpan(span, rule));
      }),
      { numRuns: 200 },
    );
  });

  it('with a rule, a span lacking the attribute is never an error, whatever its status', () => {
    fc.assert(
      fc.property(spanArb, ruleArb, (span, rule) => {
        const attributes = { ...span.attributes };
        delete attributes[rule.attribute];
        expect(isErrorSpan({ ...withStatus(span, 'ERROR'), attributes }, rule)).toBe(false);
      }),
      { numRuns: 200 },
    );
  });

  it('gte and lte treat non-numeric values as not errors and compare numbers inclusively', () => {
    fc.assert(
      fc.property(spanArb, keyArb, numberArb, valueArb, fc.boolean(), (span, attribute, n, value, useGte) => {
        const rule: ErrorConditionRule = useGte ? { attribute, gte: n } : { attribute, lte: n };
        const s = { ...span, attributes: { ...span.attributes, [attribute]: value } };
        const expected = typeof value === 'number' && (useGte ? value >= n : value <= n);
        expect(isErrorSpan(s, rule)).toBe(expected);
        // The boundary itself is an error under both operators.
        expect(isErrorSpan({ ...span, attributes: { ...span.attributes, [attribute]: n } }, rule)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  it('equals and notEquals are strict and opposite when the attribute is present', () => {
    fc.assert(
      fc.property(spanArb, keyArb, valueArb, valueArb, (span, attribute, operand, value) => {
        const s = { ...span, attributes: { ...span.attributes, [attribute]: value } };
        const eq = isErrorSpan(s, { attribute, equals: operand });
        expect(isErrorSpan(s, { attribute, notEquals: operand })).toBe(!eq);
        if (typeof value !== typeof operand) expect(eq).toBe(false);
        expect(isErrorSpan({ ...span, attributes: { ...span.attributes, [attribute]: operand } }, { attribute, equals: operand })).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  it('a number and its string form never match each other', () => {
    fc.assert(
      fc.property(spanArb, keyArb, numberArb, fc.boolean(), (span, attribute, n, numberOnSpan) => {
        const value = numberOnSpan ? n : String(n);
        const operand = numberOnSpan ? String(n) : n;
        const s = { ...span, attributes: { ...span.attributes, [attribute]: value } };
        expect(isErrorSpan(s, { attribute, equals: operand })).toBe(false);
        expect(isErrorSpan(s, { attribute, notEquals: operand })).toBe(true);
      }),
      { numRuns: 100 },
    );
  });
});
