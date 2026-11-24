import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseRequirements } from '../src/ears/parser.js';
import { loadBindings } from '../src/checks/bindings.js';
import { compileRequirements } from '../src/checks/compiler.js';
import { evaluate } from '../src/evaluator/reference.js';
import type { BindingFile, CompiledCheck } from '../src/checks/types.js';
import type { TraceSpan } from '../src/evaluator/types.js';

function fixture(name: string): string {
  return readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), 'utf8');
}

const STATUSES = new Set(['UNSET', 'OK', 'ERROR']);

function isTraceSpan(value: unknown): value is TraceSpan {
  if (typeof value !== 'object' || value === null) return false;
  const s = value as Record<string, unknown>;
  const attrs = s.attributes;
  return (
    typeof s.spanId === 'string' &&
    typeof s.traceId === 'string' &&
    typeof s.spanName === 'string' &&
    typeof s.startTime === 'number' &&
    typeof s.endTime === 'number' &&
    s.endTime >= s.startTime &&
    typeof attrs === 'object' &&
    attrs !== null &&
    Object.values(attrs).every((v) => ['string', 'number', 'boolean'].includes(typeof v)) &&
    (s.parentSpanId === undefined || typeof s.parentSpanId === 'string') &&
    (s.status === undefined || STATUSES.has(s.status as string))
  );
}

const markdown = fixture('requirements.md');
const parsed = parseRequirements({ markdown, filePath: 'test/fixtures/requirements.md' });
const loaded = loadBindings(fixture('bindings.json'));
const rawTraces: unknown = JSON.parse(fixture('traces.json'));

function bindings(): BindingFile {
  if ('type' in loaded) throw new Error(`bindings.json failed to load: ${loaded.message}`);
  return loaded;
}

function traces(): TraceSpan[] {
  if (!Array.isArray(rawTraces) || !rawTraces.every(isTraceSpan)) {
    throw new Error('traces.json is not a valid TraceSpan[]');
  }
  return rawTraces;
}

const compiled = compileRequirements({ requirements: parsed.requirements, bindings: bindings() });

function checkFor(textStart: string): CompiledCheck {
  const matches = compiled.checks.filter((c) => c.metadata.requirementText.startsWith(textStart));
  expect(matches).toHaveLength(1);
  return matches[0]!;
}

function evaluateFor(textStart: string) {
  return evaluate({ check: checkFor(textStart), traces: traces() });
}

describe('fixtures', () => {
  it('loads valid bindings and a valid TraceSpan[] with status on spans', () => {
    expect('type' in loaded).toBe(false);
    expect(traces().length).toBeGreaterThan(0);
    expect(traces().some((s) => s.status === 'ERROR')).toBe(true);
  });

  it('parses requirements.md with zero errors and one skipped property line', () => {
    expect(parsed.errors).toEqual([]);
    expect(parsed.skipped).toHaveLength(1);
    expect(parsed.skipped[0]!.reason).toBe('property');
    expect(parsed.skipped[0]!.text).toMatch(/^2\. FOR ALL orders placed/);
    expect(parsed.requirements).toHaveLength(8);
  });

  it('covers all six EARS patterns', () => {
    const patterns = new Set(parsed.requirements.map((r) => r.pattern));
    expect([...patterns].sort()).toEqual(
      ['complex', 'event-driven', 'optional-feature', 'state-driven', 'ubiquitous', 'unwanted-event'],
    );
  });

  it('compiles five checks, two unobservable, one unbound and no errors', () => {
    expect(compiled.errors).toEqual([]);
    expect(compiled.checks.map((c) => c.type).sort()).toEqual(
      ['error-rate', 'error-rate', 'latency', 'latency', 'sequence'],
    );
    expect(compiled.unobservable.map((u) => u.requirement.pattern).sort()).toEqual(
      ['state-driven', 'unwanted-event'],
    );
    expect(compiled.unobservable.every((u) => u.reason.length > 0)).toBe(true);
    expect(compiled.unbound).toHaveLength(1);
    expect(compiled.unbound[0]!.missingBindings).toEqual(['a shopper applies a gift card']);
  });
  it('reports requirement 2.3 as ambiguous timing and the maintenance banner as having no shape', () => {
    const reasonFor = (pattern: string) =>
      compiled.unobservable.find((u) => u.requirement.pattern === pattern)?.reason;
    const quickly = compiled.unobservable.find((u) =>
      u.requirement.metadata.sourceText?.startsWith('IF the payment gateway is unreachable'),
    );
    expect(quickly?.reason).toBe('ambiguous timing constraint');
    expect(reasonFor('state-driven')).toBe('No supported check shape matches this requirement');
  });

  it('product page latency is violated by the one slow page', () => {
    const result = evaluateFor('WHEN a shopper opens the product page');
    expect(result.status).toBe('violation');
    expect(result.evidence!.violatingSpans.map((s) => s.spanId)).toEqual(['prod-3']);
  });

  it('catalog search latency passes', () => {
    expect(evaluateFor('WHERE catalog search is enabled').status).toBe('pass');
  });

  it('payment gateway error rate is violated by the 5xx burst', () => {
    const check = checkFor('THE payment gateway SHALL');
    expect(check.type === 'error-rate' && check.errorCondition).toEqual({ attribute: 'http.status_code', gte: 500 });
    const result = evaluateFor('THE payment gateway SHALL');
    expect(result.status).toBe('violation');
    expect(result.evidence!.violatingSpans.map((s) => s.spanId)).toEqual(
      ['charge-15', 'charge-16', 'charge-17', 'charge-18'],
    );
  });

  it('card authorization error rate passes with declines under the ceiling', () => {
    const check = checkFor('THE card authorization service SHALL');
    expect(check.type === 'error-rate' && check.errorCondition).toEqual({
      attribute: 'payment.result',
      equals: 'declined',
    });
    expect(evaluateFor('THE card authorization service SHALL').status).toBe('pass');
  });

  it('order confirmation sequence is violated by the order with no confirmation email', () => {
    const result = evaluateFor('WHERE email notifications are enabled');
    expect(result.status).toBe('violation');
    expect(result.evidence!.violatingSpans.map((s) => s.spanId)).toEqual(['order-1002']);
  });
});
