import { describe, expect, it } from 'vitest';
import {
  compileRequirements,
  deserializeCheck,
  evaluate,
  loadBindings,
  parseRequirements,
  serializeCheck,
  type BindingFile,
  type TraceSpan,
} from '../src/index.js';

const markdown = '1. WHEN a customer loads the product page, THE system SHALL respond within 2 seconds';
const bindingJson = '{"version":"1.0","bindings":{"product page":{"spanName":"GET /product"}}}';

function span(spanId: string, durationMs: number): TraceSpan {
  return { spanId, traceId: 't1', spanName: 'GET /product', startTime: 1000, endTime: 1000 + durationMs, attributes: {} };
}

describe('public entry point', () => {
  it('runs parse → load bindings → compile → evaluate', () => {
    const parsed = parseRequirements({ markdown });
    expect(parsed.errors).toEqual([]);
    expect(parsed.requirements).toHaveLength(1);

    const bindings = loadBindings(bindingJson);
    expect(bindings).not.toHaveProperty('type');

    const compiled = compileRequirements({ requirements: parsed.requirements, bindings: bindings as BindingFile });
    expect(compiled.errors).toEqual([]);
    expect(compiled.checks).toHaveLength(1);
    const check = compiled.checks[0]!;
    expect(check.type).toBe('latency');

    expect(evaluate({ check, traces: [span('fast', 500)] }).status).toBe('pass');

    const slow = evaluate({ check, traces: [span('fast', 500), span('slow', 3000)] });
    expect(slow.status).toBe('violation');
    expect(slow.evidence?.violatingSpans.map((s) => s.spanId)).toEqual(['slow']);

    expect(deserializeCheck(serializeCheck(check))).toEqual(check);
  });
});
