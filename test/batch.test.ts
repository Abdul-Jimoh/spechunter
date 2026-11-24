import { describe, it, expect } from 'vitest';
import { parseRequirements } from '../src/ears/parser.js';
import { compileRequirements } from '../src/checks/compiler.js';
import type { Requirement } from '../src/ears/types.js';
import type { BindingFile } from '../src/checks/types.js';

// Line numbers in these tests are 1-based indexes into the arrays below.
const PARSE_LINES = [
  '# Requirements Document', // 1
  '', // 2
  '### Requirement 1: Mixed batch', // 3
  '', // 4
  '1. WHEN a user authenticates, THE auth service SHALL respond within 2 seconds', // 5
  '2. WHEN a user logs out, THE auth service records the event', // 6  missing SHALL
  '3. THE checkout service SHALL', // 7  blank response
  '4. FOR ALL parsed requirements, printing then parsing SHALL produce an equal requirement', // 8  skipped
  'Prose that mentions SHALL but is not a numbered line.', // 9  ignored
  '5. FOR ALL inputs, the output is sorted', // 10 FOR ALL without SHALL
  '   6. IF a payment fails, THEN THE payment service SHALL retry the charge', // 11
  '7. THE dashboard SHALL display every requirement', // 12
];

describe('batch parsing', () => {
  const result = parseRequirements({ markdown: PARSE_LINES.join('\n'), filePath: 'specs/mixed/requirements.md' });

  it('returns every valid requirement with its exact line number, in order', () => {
    expect(result.requirements.map(r => r.metadata.lineNumber)).toEqual([5, 11, 12]);
    expect(result.requirements.map(r => r.pattern)).toEqual(['event-driven', 'unwanted-event', 'ubiquitous']);
    expect(result.requirements.map(r => r.metadata.sourceText)).toEqual([
      'WHEN a user authenticates, THE auth service SHALL respond within 2 seconds',
      'IF a payment fails, THEN THE payment service SHALL retry the charge',
      'THE dashboard SHALL display every requirement',
    ]);
    for (const r of result.requirements) {
      expect(r.metadata.filePath).toBe('specs/mixed/requirements.md');
    }
    expect(new Set(result.requirements.map(r => r.id)).size).toBe(3);
  });

  it('keeps going past errors and reports each one with its exact line number', () => {
    expect(result.errors).toEqual([
      {
        type: 'parse',
        message: "Missing required keyword 'SHALL'",
        lineNumber: 6,
        context: '2. WHEN a user logs out, THE auth service records the event',
      },
      {
        type: 'parse',
        message: 'Missing response after SHALL',
        lineNumber: 7,
        context: '3. THE checkout service SHALL',
      },
      {
        type: 'parse',
        message: "Missing required keyword 'SHALL'",
        lineNumber: 10,
        context: '5. FOR ALL inputs, the output is sorted',
      },
    ]);
  });

  it('reports the FOR ALL … SHALL line as skipped and never as an error or requirement', () => {
    expect(result.skipped).toEqual([
      {
        lineNumber: 8,
        text: '4. FOR ALL parsed requirements, printing then parsing SHALL produce an equal requirement',
        reason: 'property',
      },
    ]);
    expect(result.errors.map(e => e.lineNumber)).not.toContain(8);
    expect(result.requirements.map(r => r.metadata.lineNumber)).not.toContain(8);
  });

  it('places every numbered line in exactly one list and ignores unnumbered lines', () => {
    const placed = [
      ...result.requirements.map(r => r.metadata.lineNumber),
      ...result.errors.map(e => e.lineNumber),
      ...result.skipped.map(s => s.lineNumber),
    ].sort((a, b) => (a ?? 0) - (b ?? 0));
    expect(placed).toEqual([5, 6, 7, 8, 10, 11, 12]);
  });
});

const COMPILE_LINES = [
  '1. WHEN a user authenticates, THE auth service SHALL respond within 2 seconds', // latency
  '2. THE checkout service SHALL keep failed requests below 1% over any 5-minute window', // error-rate
  '3. WHEN an order is placed, THE system SHALL send confirmation within 30 seconds', // sequence
  '4. THE dashboard SHALL display requirements in a table', // unobservable
  '5. WHEN a refund is issued, THE system SHALL respond within 5 seconds', // unbound
  '6. WHEN a cart item is added, THE system SHALL notify the cart item owner within 10 seconds', // ambiguous twice
  '7. WHEN a payment is captured, THE system SHALL issue a receipt within 10 seconds', // conflicting correlation
];

const COMPILE_BINDINGS: BindingFile = {
  version: '1.0',
  bindings: {
    'a user authenticates': { spanName: 'auth.login' },
    'checkout service': {
      spanName: 'checkout.process',
      errorCondition: { attribute: 'http.status_code', gte: 500 },
    },
    'an order is placed': { spanName: 'order.create', correlationAttribute: 'order.id' },
    'send confirmation': { spanName: 'notification.email', correlationAttribute: 'order.id' },
    // Equal length, so any phrase holding both words is ambiguous.
    cart: { spanName: 'cart.update' },
    item: { spanName: 'item.update' },
    'a payment is captured': { spanName: 'payment.capture', correlationAttribute: 'payment.id' },
    'issue a receipt': { spanName: 'receipt.issue', correlationAttribute: 'order.id' },
  },
};

describe('batch compilation', () => {
  const parsed = parseRequirements({ markdown: COMPILE_LINES.join('\n'), filePath: 'specs/shop/requirements.md' });
  const byLine = (line: number): Requirement => {
    const req = parsed.requirements.find(r => r.metadata.lineNumber === line);
    if (!req) throw new Error(`no requirement parsed on line ${line}`);
    return req;
  };
  const [latency, errorRate, sequence, unobservable, unbound, ambiguous, conflicting] = [1, 2, 3, 4, 5, 6, 7].map(byLine);

  // The latency requirement is listed twice to pin how duplicate ids are handled.
  const input = [...parsed.requirements, latency];
  const result = compileRequirements({ requirements: input, bindings: COMPILE_BINDINGS });

  it('parses the whole fixture cleanly', () => {
    expect(parsed.errors).toEqual([]);
    expect(parsed.requirements).toHaveLength(7);
  });

  it('compiles latency, error-rate and sequence checks, with metadata traced to the source line', () => {
    expect(result.checks.map(c => [c.type, c.metadata.requirementId])).toEqual([
      ['latency', latency.id],
      ['error-rate', errorRate.id],
      ['sequence', sequence.id],
      ['latency', latency.id],
    ]);

    const [lat, rate, seq] = result.checks;
    expect(lat).toMatchObject({
      type: 'latency',
      threshold: { value: 2, unit: 's' },
      spanBinding: { spanName: 'auth.login' },
      metadata: { lineNumber: 1, filePath: 'specs/shop/requirements.md', requirementText: COMPILE_LINES[0].slice(3) },
    });
    expect(rate).toMatchObject({
      type: 'error-rate',
      thresholdPercentage: 1,
      timeWindow: { value: 5, unit: 'm' },
      spanBinding: { spanName: 'checkout.process' },
      errorCondition: { attribute: 'http.status_code', gte: 500 },
      metadata: { lineNumber: 2 },
    });
    expect(seq).toMatchObject({
      type: 'sequence',
      triggerEvent: { spanName: 'order.create' },
      responseEvent: { spanName: 'notification.email' },
      timeWindow: { value: 30, unit: 's' },
      metadata: { lineNumber: 3 },
    });
  });

  it('gives a repeated requirement a #2 check id and keeps the original requirement id in metadata', () => {
    const ids = result.checks.map(c => c.id);
    expect(ids).toEqual([latency.id, errorRate.id, sequence.id, `${latency.id}#2`]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(result.checks[3].metadata.requirementId).toBe(latency.id);
  });

  it('lists the unobservable requirement with a reason', () => {
    expect(result.unobservable).toEqual([
      { requirement: unobservable, reason: 'No supported check shape matches this requirement' },
    ]);
  });

  it('lists the unbound requirement with its missing phrase', () => {
    expect(result.unbound).toEqual([{ requirement: unbound, missingBindings: ['a refund is issued'] }]);
  });

  it('reports one error per ambiguous phrase and a conflicting-correlation error, without stopping', () => {
    expect(result.errors.map(e => e.requirementId)).toEqual([ambiguous.id, ambiguous.id, conflicting.id]);
    expect(result.errors[0].message).toBe(
      'ambiguous binding: "a cart item is added" matches keys "cart", "item" of equal length'
    );
    expect(result.errors[1].message).toBe(
      'ambiguous binding: "notify the cart item owner" matches keys "cart", "item" of equal length'
    );
    expect(result.errors[2].message).toContain('conflicting correlation attributes');
    expect(result.errors[2].message).toContain('"payment.id"');
    expect(result.errors[2].message).toContain('"order.id"');
    expect(result.errors[2].message).toContain(conflicting.id);
  });

  it('accounts for every input requirement id in some bucket', () => {
    const accounted = new Set([
      ...result.checks.map(c => c.metadata.requirementId),
      ...result.unobservable.map(u => u.requirement.id),
      ...result.unbound.map(u => u.requirement.id),
      ...result.errors.map(e => e.requirementId),
    ]);
    for (const req of input) {
      expect(accounted.has(req.id), `requirement ${req.id} on line ${req.metadata.lineNumber}`).toBe(true);
    }
    // Ambiguous requirements yield one error per phrase, so errors can outnumber their requirements.
    const placements =
      result.checks.length + result.unobservable.length + result.unbound.length + new Set(result.errors.map(e => e.requirementId)).size;
    expect(placements).toBe(input.length);
  });
});

describe('batch compilation with ambiguous and missing bindings', () => {
  const lines = [
    '1. WHEN a cart item is added, THE system SHALL send a refund notice within 10 seconds', // mixed
    '2. WHEN a refund is issued, THE system SHALL respond within 5 seconds', // missing only
    '3. WHEN a cart item is added, THE system SHALL notify the cart item owner within 10 seconds', // ambiguous only
  ];
  const parsed = parseRequirements({ markdown: lines.join('\n') });
  const [mixed, missingOnly, ambiguousOnly] = parsed.requirements;
  const result = compileRequirements({ requirements: parsed.requirements, bindings: COMPILE_BINDINGS });

  it('reports the mixed requirement as errors only, ambiguity before missing, in input order', () => {
    expect(parsed.errors).toEqual([]);
    expect(result.errors.map(e => [e.requirementId, e.message])).toEqual([
      [mixed.id, 'ambiguous binding: "a cart item is added" matches keys "cart", "item" of equal length'],
      [mixed.id, 'missing binding: "send a refund notice" matches no binding key'],
      [ambiguousOnly.id, 'ambiguous binding: "a cart item is added" matches keys "cart", "item" of equal length'],
      [ambiguousOnly.id, 'ambiguous binding: "notify the cart item owner" matches keys "cart", "item" of equal length'],
    ]);
    for (const e of result.errors) expect(e.requirementText.length).toBeGreaterThan(0);
  });

  it('keeps the missing-only requirement unbound and the mixed one out of unbound', () => {
    expect(result.unbound).toEqual([{ requirement: missingOnly, missingBindings: ['a refund is issued'] }]);
    expect(result.checks).toEqual([]);
    expect(result.unobservable).toEqual([]);
  });
});
