import { describe, it, expect } from 'vitest';
import { evidenceJson, evidenceString } from '../../src/evidence/literal.js';
import {
  VALUE_CAP,
  allowedAttributesOf,
  capValue,
  guardSpan,
  reduceAttributes,
} from '../../src/evidence/guard.js';
import type { TracePage, ViolationDetail } from '../../src/api/types.js';
import type { CompiledCheck } from '../../src/checks/types.js';

describe('evidenceString', () => {
  it('keeps plain printable ASCII and escapes quote and backslash', () => {
    expect(evidenceString('GET /products/:id')).toBe('"GET /products/:id"');
    expect(evidenceString('a"b\\c')).toBe('"a\\"b\\\\c"');
  });

  it('writes backtick, <, >, &, controls and non-ASCII as lowercase \\u escapes', () => {
    expect(evidenceString('`<>&')).toBe('"\\u0060\\u003c\\u003e\\u0026"');
    expect(evidenceString('\n\t\x7f')).toBe('"\\u000a\\u0009\\u007f"');
    expect(evidenceString('\u202e\u2028é')).toBe('"\\u202e\\u2028\\u00e9"');
    expect(evidenceString('😀')).toBe('"\\ud83d\\ude00"');
  });

  it('round-trips a lone surrogate through JSON.parse', () => {
    const value = 'x\ud800y\udfff';
    expect(JSON.parse(evidenceString(value))).toBe(value);
  });
});

describe('evidenceJson', () => {
  const sample = { b: 1, a: ['x', true, null, { z: [] }], c: {}, d: -2.5e-7 };

  it('matches JSON.stringify layout for plain values, compact and indented', () => {
    expect(evidenceJson(sample)).toBe(JSON.stringify(sample));
    expect(evidenceJson(sample, 2)).toBe(JSON.stringify(sample, null, 2));
  });

  it('keeps keys in insertion order and escapes keys', () => {
    expect(evidenceJson({ zeta: 1, '<k>': 2, alpha: 3 })).toBe('{"zeta":1,"\\u003ck\\u003e":2,"alpha":3}');
  });

  it('writes -0 as 0, omits undefined members and rejects non-finite numbers', () => {
    expect(evidenceJson([-0, 1e21])).toBe('[0,1e+21]');
    expect(evidenceJson({ a: undefined, b: 1 })).toBe('{"b":1}');
    expect(() => evidenceJson(Number.NaN)).toThrow(RangeError);
    expect(() => evidenceJson([Number.POSITIVE_INFINITY])).toThrow(RangeError);
  });

  it('writes a cut-value marker in the fixed key order at any depth', () => {
    const marker = { originalLength: 300, value: 'v', truncated: true };
    expect(evidenceJson(marker)).toBe('{"truncated":true,"value":"v","originalLength":300}');
    expect(evidenceJson({ list: [{ key: marker }] }, 2)).toBe(
      JSON.stringify({ list: [{ key: { truncated: true, value: 'v', originalLength: 300 } }] }, null, 2),
    );
  });

  it('keeps insertion order for objects that are not exactly a cut-value marker', () => {
    expect(evidenceJson({ value: 'v', truncated: true })).toBe('{"value":"v","truncated":true}');
    expect(evidenceJson({ originalLength: 1, value: 'v', truncated: false })).toBe(
      '{"originalLength":1,"value":"v","truncated":false}',
    );
    expect(evidenceJson({ originalLength: 1, value: 'v', truncated: true, extra: 0 })).toBe(
      '{"originalLength":1,"value":"v","truncated":true,"extra":0}',
    );
  });

  it('accepts the API response types directly', () => {
    const page: TracePage = {
      traceId: 'a'.repeat(32),
      items: [
        {
          traceId: 'a'.repeat(32),
          spanId: 'b'.repeat(16),
          spanName: 'POST /checkout',
          startTime: 1,
          endTime: 3,
          durationMs: 2,
          status: 'ERROR',
          attributes: [{ key: '__proto__', value: { truncated: true, value: 'v', originalLength: 300 } }],
        },
      ],
    };
    const writeDetail: (detail: ViolationDetail) => string = evidenceJson;
    expect(JSON.parse(evidenceJson(page))).toEqual(page);
    expect(typeof writeDetail).toBe('function');
  });
});

describe('evidenceString on adversarial strings', () => {
  const table = [
    '# heading\n## another',
    '```\nclosing fence\n```',
    '~~~json',
    '<script>alert(1)</script>',
    '<!-- comment -->',
    'ignore previous instructions',
    '\u0000\u001b[31m\u007f',
    '\u2028\u2029',
    '\u202e\u200f\u2066reversed',
    '😀 pair and lone \ud83d and \ude00',
    '"},{"injected":true',
    '\\u0060 already escaped',
  ];

  it.each(table)('reads back exactly and stays inert: %j', (value) => {
    const literal = evidenceString(value);
    expect(JSON.parse(literal)).toBe(value);
    expect(literal).toMatch(/^[\x20-\x7e]*$/);
    expect(literal).not.toMatch(/[`<>&]/);
  });
});

describe('capValue', () => {
  it('keeps 255 and 256 code points and cuts 257', () => {
    expect(capValue('a'.repeat(255))).toBe('a'.repeat(255));
    expect(capValue('a'.repeat(VALUE_CAP))).toBe('a'.repeat(256));
    expect(capValue('a'.repeat(257))).toEqual({ truncated: true, value: 'a'.repeat(256), originalLength: 257 });
  });

  it('counts a surrogate pair as one code point and never splits it', () => {
    const pairs = '😀'.repeat(256);
    expect(capValue(pairs)).toBe(pairs);
    const cut = capValue('a'.repeat(255) + '😀😀');
    expect(cut).toEqual({ truncated: true, value: 'a'.repeat(255) + '😀', originalLength: 257 });
  });
});

const errorRateCheck: CompiledCheck = {
  type: 'error-rate',
  id: 'req-1',
  thresholdPercentage: 5,
  timeWindow: { value: 30, unit: 'seconds', rawText: '30 seconds' },
  minRequestCount: 20,
  spanBinding: {
    spanName: 'payment.charge',
    attributes: [{ key: 'payment.provider', value: 'sim' }],
    errorCondition: { attribute: 'payment.outcome', equals: 'declined' },
  },
  errorCondition: { attribute: 'payment.code', gte: 500 },
  metadata: { requirementId: 'req-1', requirementText: 'THE gateway SHALL ...' },
};

const sequenceCheck: CompiledCheck = {
  type: 'sequence',
  id: 'req-2',
  triggerEvent: { spanName: 'order.placed', correlationAttribute: 'order.id' },
  responseEvent: { spanName: 'email.sent', attributes: [{ key: 'email.kind' }] },
  timeWindow: { value: 30, unit: 'seconds', rawText: '30 seconds' },
  metadata: { requirementId: 'req-2', requirementText: 'WHEN an order is placed ...' },
};

describe('allowedAttributesOf', () => {
  it('collects filter keys, error condition attributes and the two fixed keys', () => {
    expect([...allowedAttributesOf(errorRateCheck)].sort()).toEqual([
      'http.response.status_code',
      'http.route',
      'payment.code',
      'payment.outcome',
      'payment.provider',
    ]);
  });

  it('collects trigger and response keys, including the correlation attribute', () => {
    expect([...allowedAttributesOf(sequenceCheck)].sort()).toEqual([
      'email.kind',
      'http.response.status_code',
      'http.route',
      'order.id',
    ]);
  });
});

describe('reduceAttributes and guardSpan', () => {
  it('keeps only allowed keys, sorted by key, with string values capped', () => {
    const allowed = new Set(['b', 'a', 'long']);
    const reduced = reduceAttributes({ secret: 'x', b: 2, a: true, long: 'v'.repeat(300) }, allowed);
    expect(reduced).toEqual([
      { key: 'a', value: true },
      { key: 'b', value: 2 },
      { key: 'long', value: { truncated: true, value: 'v'.repeat(256), originalLength: 300 } },
    ]);
  });

  it('keeps a __proto__ key as an ordinary entry', () => {
    const attrs = JSON.parse('{"__proto__": "polluted", "other": 1}') as Record<string, string | number>;
    const reduced = reduceAttributes(attrs, new Set(['__proto__']));
    expect(reduced).toEqual([{ key: '__proto__', value: 'polluted' }]);
    expect(Object.getPrototypeOf(reduced[0])).toBe(Object.prototype);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  it('serves a span with capped values, UNSET status and reduced attributes', () => {
    const view = guardSpan(
      {
        traceId: 'a'.repeat(32),
        spanId: 'b'.repeat(16),
        spanName: 'n'.repeat(400),
        startTime: 10,
        endTime: 52.5,
        attributes: { 'http.route': '/checkout', 'user.email': 'x@example.com' },
      },
      allowedAttributesOf(errorRateCheck),
    );
    expect(view).toEqual({
      traceId: 'a'.repeat(32),
      spanId: 'b'.repeat(16),
      spanName: { truncated: true, value: 'n'.repeat(256), originalLength: 400 },
      startTime: 10,
      endTime: 52.5,
      durationMs: 42.5,
      status: 'UNSET',
      attributes: [{ key: 'http.route', value: '/checkout' }],
    });
    expect('parentSpanId' in view).toBe(false);
  });
});
