import { describe, it, expect } from 'vitest';
import { classifyRequirement, compileRequirements } from '../../src/checks/compiler.js';
import { loadBindings, resolveBinding } from '../../src/checks/bindings.js';
import { parseRequirements } from '../../src/ears/parser.js';
import type { Requirement, TimingConstraint } from '../../src/ears/types.js';
import type { BindingFile, LatencyCheck, ErrorRateCheck, SequenceCheck } from '../../src/checks/types.js';

const demoShopBindings: BindingFile = {
  version: '1.0',
  bindings: {
    'product page': { spanName: 'GET /products/:id' },
    database: {
      spanName: 'db.query',
      attributes: [{ key: 'db.system', value: 'postgresql' }],
      errorCondition: { attribute: 'http.status_code', gte: 500 },
    },
    payment: { spanName: 'payment.charge', errorCondition: { attribute: 'http.status_code', gte: 500 } },
    order: { spanName: 'order.place', correlationAttribute: 'order.id' },
    'confirmation email': { spanName: 'email.send', correlationAttribute: 'order.id' },
  },
};

function within(value: number, unit: TimingConstraint['unit'], rawText: string): TimingConstraint {
  return { value, unit, rawText };
}

function req(id: string, clauses: Requirement['clauses']): Requirement {
  return {
    id,
    pattern: clauses.when ? 'event-driven' : clauses.if ? 'unwanted-event' : 'ubiquitous',
    clauses,
    metadata: { lineNumber: 1 },
  };
}

describe('Demo shop faults with short binding keys', () => {
  it('slow DB: WHEN latency is measured on the trigger and needs no binding for "system"', () => {
    const r = req('slow-db-page', {
      when: 'a customer loads the product page',
      system: 'system',
      response: 'respond within 2 seconds',
      timingConstraint: within(2, 's', 'within 2 seconds'),
    });

    const result = compileRequirements({ requirements: [r], bindings: demoShopBindings });

    expect(result.unbound).toEqual([]);
    expect(result.errors).toEqual([]);
    expect(result.checks).toHaveLength(1);
    const check = result.checks[0] as LatencyCheck;
    expect(check.type).toBe('latency');
    expect(check.spanBinding.spanName).toBe('GET /products/:id');
    expect(check.threshold.value).toBe(2);
  });

  it('slow DB: latency without a trigger is measured on the system name', () => {
    const r = req('slow-db-query', {
      system: 'database',
      response: 'complete each query within 200 ms',
      timingConstraint: within(200, 'ms', 'within 200 ms'),
    });

    const result = compileRequirements({ requirements: [r], bindings: demoShopBindings });

    const check = result.checks[0] as LatencyCheck;
    expect(check.type).toBe('latency');
    expect(check.spanBinding.spanName).toBe('db.query');
  });

  it('failing payment: key "payment" matches inside "payment service"', () => {
    const r = req('failing-payment', {
      system: 'payment service',
      response: 'keep the failure rate of payment requests below 1% over any 5-minute window',
    });

    const result = compileRequirements({ requirements: [r], bindings: demoShopBindings });

    const check = result.checks[0] as ErrorRateCheck;
    expect(check.type).toBe('error-rate');
    expect(check.spanBinding.spanName).toBe('payment.charge');
    expect(check.thresholdPercentage).toBe(1);
    expect(check.timeWindow.value).toBe(5);
  });

  it('failing payment: with a generic system name the operation comes from the response', () => {
    const r = req('failing-payment-generic', {
      system: 'service',
      response: 'keep the failure rate of payment requests below 1% over any 5-minute window',
    });

    const result = compileRequirements({ requirements: [r], bindings: demoShopBindings });

    expect((result.checks[0] as ErrorRateCheck).spanBinding.spanName).toBe('payment.charge');
  });

  it('skipped confirmation email: short keys inside trigger and response make a sequence', () => {
    const r = req('skipped-email', {
      when: 'an order is placed',
      system: 'system',
      response: 'send a confirmation email within 5 seconds',
      timingConstraint: within(5, 's', 'within 5 seconds'),
    });

    const result = compileRequirements({ requirements: [r], bindings: demoShopBindings });

    const check = result.checks[0] as SequenceCheck;
    expect(check.type).toBe('sequence');
    expect(check.triggerEvent.spanName).toBe('order.place');
    expect(check.responseEvent.spanName).toBe('email.send');
    expect(check.responseEvent.correlationAttribute).toBe('order.id');
  });

  it('a sequence whose response has no binding is unbound, not a quiet latency check', () => {
    const r = req('missing-response', {
      when: 'an order is placed',
      system: 'system',
      response: 'send a receipt SMS within 5 seconds',
      timingConstraint: within(5, 's', 'within 5 seconds'),
    });

    const result = compileRequirements({ requirements: [r], bindings: demoShopBindings });

    expect(result.checks).toEqual([]);
    expect(result.unbound).toHaveLength(1);
    expect(result.unbound[0].missingBindings).toEqual(['send a receipt SMS']);
  });

  it('a generic system with no measurable phrase lists the response, not the system, as missing', () => {
    const r = req('generic-unbound', {
      system: 'the service',
      response: 'respond within 2 seconds',
      timingConstraint: within(2, 's', 'within 2 seconds'),
    });

    const result = compileRequirements({ requirements: [r], bindings: demoShopBindings });

    expect(result.unbound[0].missingBindings).toEqual(['respond']);
  });
});

describe('Longest key and ambiguity', () => {
  it('the longest matching key wins', () => {
    const bindings: BindingFile = {
      version: '1.0',
      bindings: {
        payment: { spanName: 'payment.charge' },
        'payment refund': { spanName: 'payment.refund' },
      },
    };
    const r = req('refund', {
      when: 'a customer requests a payment refund',
      system: 'system',
      response: 'respond within 3 seconds',
      timingConstraint: within(3, 's', 'within 3 seconds'),
    });

    const result = compileRequirements({ requirements: [r], bindings });

    expect((result.checks[0] as LatencyCheck).spanBinding.spanName).toBe('payment.refund');
  });

  it('two keys of equal length report "ambiguous binding" and compile nothing', () => {
    const bindings: BindingFile = {
      version: '1.0',
      bindings: {
        payment: { spanName: 'payment.charge' },
        receipt: { spanName: 'receipt.render' },
      },
    };
    const r = req('ambiguous', {
      if: 'a payment receipt fails',
      system: 'system',
      response: 'respond within 2 seconds',
      timingConstraint: within(2, 's', 'within 2 seconds'),
    });

    expect(classifyRequirement(r, bindings)).toEqual({
      ambiguous: true,
      ambiguousBindings: [{ phrase: 'a payment receipt fails', keys: ['payment', 'receipt'] }],
      missingBindings: [],
    });

    const result = compileRequirements({ requirements: [r], bindings });

    expect(result.checks).toEqual([]);
    expect(result.unbound).toEqual([]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].message).toContain('ambiguous binding');
    expect(result.errors[0].message).toContain('"payment"');
    expect(result.errors[0].message).toContain('"receipt"');
  });
});

describe('Whole-word, case-insensitive matching', () => {
  it('matches regardless of case and extra whitespace', () => {
    const result = resolveBinding('WHEN a customer loads the  Product   Page', demoShopBindings);
    expect(result).toMatchObject({ status: 'bound', key: 'product page' });
  });

  it('does not match inside a longer word', () => {
    const bindings: BindingFile = { version: '1.0', bindings: { pay: { spanName: 'pay' } } };
    expect(resolveBinding('a customer submits a payment', bindings)).toEqual({ status: 'missing' });
    expect(resolveBinding('repay the balance', bindings)).toEqual({ status: 'missing' });
  });

  it('matches next to punctuation', () => {
    const bindings: BindingFile = { version: '1.0', bindings: { order: { spanName: 'order.place' } } };
    expect(resolveBinding('the (order) is placed', bindings)).toMatchObject({ status: 'bound', key: 'order' });
  });

  it('treats regex metacharacters in keys literally', () => {
    const bindings: BindingFile = { version: '1.0', bindings: { 'GET /cart.*': { spanName: 'cart' } } };
    expect(resolveBinding('a GET /cart.* request arrives', bindings)).toMatchObject({ status: 'bound' });
    expect(resolveBinding('a GET /cartXY request arrives', bindings)).toEqual({ status: 'missing' });
  });
});

describe('Completion verbs from the binding file', () => {
  const render = req('render', {
    when: 'a customer opens the product page',
    system: 'system',
    response: 'render the page within 1 second',
    timingConstraint: within(1, 's', 'within 1 second'),
  });

  it('a non-default verb makes a sequence by default', () => {
    expect(classifyRequirement(render, demoShopBindings)).toMatchObject({ unbound: true });
  });

  it('an extra completion verb turns it into latency on the trigger', () => {
    const bindings: BindingFile = { ...demoShopBindings, completionVerbs: ['Render'] };
    const result = compileRequirements({ requirements: [render], bindings });

    const check = result.checks[0] as LatencyCheck;
    expect(check.type).toBe('latency');
    expect(check.spanBinding.spanName).toBe('GET /products/:id');
  });

  it('loadBindings accepts single-word completion verbs', () => {
    const loaded = loadBindings('{"version":"1.0","bindings":{},"completionVerbs":["render","serve"]}');
    expect(loaded).toMatchObject({ completionVerbs: ['render', 'serve'] });
  });

  it.each([
    ['not an array', '"render"'],
    ['empty string', '[""]'],
    ['two words', '["render page"]'],
    ['a number', '[5]'],
  ])('loadBindings rejects completionVerbs that are %s', (_label, value) => {
    const loaded = loadBindings(`{"version":"1.0","bindings":{},"completionVerbs":${value}}`);
    expect(loaded).toMatchObject({ type: 'binding', message: expect.stringContaining('ompletion') });
  });
});

describe('Compiling from parsed sentences', () => {
  it('compiles the three demo shop faults straight from requirements markdown', () => {
    const markdown = [
      '1. WHEN a customer loads the product page, THE system SHALL respond within 2 seconds',
      '2. THE payment service SHALL keep the failure rate of payment requests below 1% over any 5-minute window',
      '3. WHEN an order is placed, THE system SHALL send a confirmation email to the customer within 5 seconds',
    ].join('\n');

    const parsed = parseRequirements({ markdown, filePath: '.kiro/specs/shop/requirements.md' });
    expect(parsed.errors).toEqual([]);

    const result = compileRequirements({ requirements: parsed.requirements, bindings: demoShopBindings });

    expect(result.errors).toEqual([]);
    expect(result.unbound).toEqual([]);
    expect(result.checks.map(c => c.type)).toEqual(['latency', 'error-rate', 'sequence']);

    const [page, payment, email] = result.checks as [LatencyCheck, ErrorRateCheck, SequenceCheck];
    expect(page.spanBinding.spanName).toBe('GET /products/:id');
    expect(payment.spanBinding.spanName).toBe('payment.charge');
    expect(email.triggerEvent.spanName).toBe('order.place');
    expect(email.responseEvent.spanName).toBe('email.send');
    expect(page.metadata).toMatchObject({ filePath: '.kiro/specs/shop/requirements.md', lineNumber: 1 });
  });
});
