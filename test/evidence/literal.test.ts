import { describe, it, expect } from 'vitest';
import { evidenceJson, evidenceString } from '../../src/evidence/literal.js';
import type { TracePage, ViolationDetail } from '../../src/api/types.js';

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
