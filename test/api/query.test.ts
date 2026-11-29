import { describe, expect, it } from 'vitest';
import {
  isParamError,
  ParamError,
  parseCriterion,
  parseLimit,
  parseQuery,
  parseSince,
  parseSpec,
  parseStatus,
  parseTraceId,
  parseViolationId,
} from '../../src/api/query.js';

function parameterOf(result: unknown): string | undefined {
  return isParamError(result) ? result.parameter : undefined;
}

describe('parseQuery', () => {
  const allowed = ['spec', 'limit', 'cursor'] as const;

  it('keeps known parameters', () => {
    expect(parseQuery(new URLSearchParams('spec=demo-shop&limit=5'), allowed)).toEqual({ spec: 'demo-shop', limit: '5' });
    expect(parseQuery(new URLSearchParams(''), allowed)).toEqual({});
  });

  it('names an unknown parameter', () => {
    expect(parameterOf(parseQuery(new URLSearchParams('limit=5&offset=10'), allowed))).toBe('offset');
    expect(parameterOf(parseQuery(new URLSearchParams('Limit=5'), allowed))).toBe('Limit');
  });

  it('names a repeated parameter', () => {
    const result = parseQuery(new URLSearchParams('limit=5&spec=a&limit=6'), allowed);
    expect(result).toBeInstanceOf(ParamError);
    expect(parameterOf(result)).toBe('limit');
  });

  it('reports the first offending parameter in query order', () => {
    expect(parameterOf(parseQuery(new URLSearchParams('x=1&limit=1&limit=2'), allowed))).toBe('x');
  });
});

describe('parseLimit', () => {
  it('defaults when unset and accepts 1..max', () => {
    expect(parseLimit(undefined, 200, 50)).toBe(50);
    expect(parseLimit('1', 200, 50)).toBe(1);
    expect(parseLimit('200', 200, 50)).toBe(200);
    expect(parseLimit('500', 500, 200)).toBe(500);
  });

  it.each(['0', '-1', '1.5', '1e2', ' 5', '5 ', '+5', '', 'abc', '0x10', '201'])('rejects %j', (raw) => {
    const result = parseLimit(raw, 200, 50);
    expect(parameterOf(result)).toBe('limit');
    expect((result as ParamError).message).toBe('limit must be an integer from 1 to 200');
  });
});

describe('the other parameters', () => {
  it('since takes safe non-negative integers', () => {
    expect(parseSince(undefined)).toBeUndefined();
    expect(parseSince('0')).toBe(0);
    expect(parseSince('1764363840120')).toBe(1764363840120);
    expect(parseSince(String(Number.MAX_SAFE_INTEGER))).toBe(Number.MAX_SAFE_INTEGER);
    for (const raw of ['-1', '1.5', '', 'abc', '1e3', ' 1', '9007199254740992']) {
      expect(parameterOf(parseSince(raw))).toBe('since');
    }
  });

  it('criterion takes dotted digits', () => {
    expect(parseCriterion('6')).toBe('6');
    expect(parseCriterion('6.10')).toBe('6.10');
    expect(parseCriterion(undefined)).toBeUndefined();
    for (const raw of ['', '6.', '.6', '6..1', 'a', '6.1a', '-6.1', '6,1']) {
      expect(parameterOf(parseCriterion(raw))).toBe('criterion');
    }
  });

  it('spec takes 1 to 200 characters', () => {
    expect(parseSpec('demo-shop')).toBe('demo-shop');
    expect(parseSpec('x'.repeat(200))).toBe('x'.repeat(200));
    expect(parseSpec('😀'.repeat(200))).toBe('😀'.repeat(200));
    expect(parameterOf(parseSpec(''))).toBe('spec');
    expect(parameterOf(parseSpec('x'.repeat(201)))).toBe('spec');
  });

  it('status takes three words and defaults to all', () => {
    expect(parseStatus(undefined)).toBe('all');
    expect(parseStatus('open')).toBe('open');
    expect(parseStatus('closed')).toBe('closed');
    for (const raw of ['OPEN', 'opened', '', ' all']) expect(parameterOf(parseStatus(raw))).toBe('status');
  });

  it('id is a positive safe integer', () => {
    expect(parseViolationId('7')).toBe(7);
    for (const raw of ['0', '-1', '1.0', 'abc', '1e3', '%20', '9007199254740993']) {
      expect(parameterOf(parseViolationId(raw))).toBe('id');
    }
  });

  it('traceId is 32 lowercase hex characters', () => {
    const id = '0123456789abcdef0123456789abcdef';
    expect(parseTraceId(id)).toBe(id);
    for (const raw of [id.toUpperCase(), id.slice(1), `${id}0`, `${id.slice(1)}g`, '']) {
      expect(parameterOf(parseTraceId(raw))).toBe('traceId');
    }
  });
});
