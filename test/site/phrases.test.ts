import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { TelemetryString } from '../../src/api/types.js';
import { thresholdView } from '../../src/api/views.js';
import { loadBindings } from '../../src/checks/bindings.js';
import { compileRequirements } from '../../src/checks/compiler.js';
import type { BindingFile, CompiledCheck } from '../../src/checks/types.js';
import { parseRequirements } from '../../src/ears/parser.js';
import { evaluateErrorRate, evaluateLatency, evaluateSequence } from '../../src/evaluator/reference.js';
import type { TraceSpan } from '../../src/evaluator/types.js';
import { FAULT_MAP_FILE, loadFaultMap } from '../../src/site/faults.js';
import { checkTitle, EVENT_TEXT, measurementHeadline } from '../../src/site/lab.js';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const bindingsFile = join(repoRoot, 'demo', 'shop', 'bindings.json');

function demoBindings(): BindingFile {
  const bindings = loadBindings(readFileSync(bindingsFile, 'utf8'));
  if ('type' in bindings) throw new Error(bindings.message);
  return bindings;
}

/** The first word said twice in a row, ignoring case, or undefined. */
function repeatedWord(phrase: string): string | undefined {
  const words = phrase.toLowerCase().split(/\s+/).filter((w) => w !== '');
  return words.find((w, i) => i > 0 && w === words[i - 1]);
}

function span(n: number, spanName: string, start: number, end: number, extra: Partial<TraceSpan> = {}): TraceSpan {
  return {
    traceId: n.toString(16).padStart(32, '0'),
    spanId: n.toString(16).padStart(16, '0'),
    spanName,
    startTime: start,
    endTime: end,
    attributes: {},
    status: 'OK',
    ...extra,
  };
}

/** The evaluator's own reason for a trace set that breaks the check. */
function violationReason(check: CompiledCheck): string {
  switch (check.type) {
    case 'latency': {
      const ms = thresholdView(check);
      const over = ms.shape === 'latency' ? ms.maxMs + 1000 : 0;
      const result = evaluateLatency(check, [span(1, check.spanBinding.spanName, 0, over)]);
      return result.evidence!.reason;
    }
    case 'error-rate': {
      const failing = Array.from({ length: Math.max(1, check.minRequestCount) }, (_, i) =>
        span(i + 1, check.spanBinding.spanName, i, i + 1, { status: 'ERROR' }),
      );
      return evaluateErrorRate(check, failing).evidence!.reason;
    }
    case 'sequence': {
      const attributes = Object.fromEntries([
        ...(check.triggerEvent.attributes ?? []).map((a) => [a.key, a.value ?? 'x']),
        ...[check.triggerEvent.correlationAttribute ?? check.responseEvent.correlationAttribute]
          .filter((k): k is string => k !== undefined)
          .map((k) => [k, 'order-1']),
      ]);
      return evaluateSequence(check, [span(1, check.triggerEvent.spanName, 0, 10, { attributes })]).evidence!.reason;
    }
  }
}

const headlineText = (h: TelemetryString): string => (typeof h === 'string' ? h : h.value);

/** Every phrase the Site builds for a check: title, threshold text, headline and the Violation event texts. */
function phrasesOf(check: CompiledCheck, title = checkTitle(check)): string[] {
  const reason = violationReason(check);
  return [
    checkTitle(check),
    thresholdView(check).text,
    headlineText(measurementHeadline(reason, check)),
    EVENT_TEXT.violationOpened(title, 16_000),
    EVENT_TEXT.violationClosed(title),
  ];
}

function expectNoRepeats(phrases: readonly string[]): void {
  for (const phrase of phrases) expect(repeatedWord(phrase), phrase).toBeUndefined();
}

describe('generated phrases repeat no word back to back', () => {
  it('finds a repeat, ignoring case', () => {
    expect(repeatedWord('respond within Within 2 seconds')).toBe('within');
    expect(repeatedWord('below 5% over any 30-second window')).toBeUndefined();
  });

  it('holds for the demo-shop checks, with and without the Fault_Map titles', () => {
    const specFile = join(repoRoot, '.kiro', 'specs', 'demo-shop', 'requirements.md');
    const parsed = parseRequirements({ markdown: readFileSync(specFile, 'utf8'), filePath: specFile });
    const { checks } = compileRequirements({ requirements: parsed.requirements, bindings: demoBindings() });
    expect(checks).toHaveLength(3);
    const titles = Object.values(loadFaultMap(join(repoRoot, FAULT_MAP_FILE))).map((e) => e.title);
    for (const check of checks) {
      expectNoRepeats(phrasesOf(check));
      for (const title of titles) expectNoRepeats(phrasesOf(check, title));
    }
    expect(checks.map((c) => checkTitle(c)).sort()).toEqual([
      'GET /products/:id within 2 seconds',
      'order.place then email.send within 30 seconds',
      'payment.charge failures below 5% over any 30-second window',
    ]);
  });

  it('holds for checks compiled from generated requirements', () => {
    const bindings = demoBindings();
    const unit = fc.constantFrom('ms', 'milliseconds', 's', 'seconds', 'minutes');
    const windowPhrase = fc
      .record({ n: fc.integer({ min: 1, max: 60 }), kind: fc.constantFrom('second', 'minute') })
      .chain(({ n, kind }) =>
        fc.constantFrom(
          `over any ${n}-${kind} window`,
          `over any ${n} ${kind} window`,
          `over ${n} ${kind}s`,
          `per ${n} ${kind}s`,
        ),
      );
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 5000 }),
        unit,
        fc.integer({ min: 1, max: 99 }),
        windowPhrase,
        fc.integer({ min: 1, max: 600 }),
        unit,
        (latN, latUnit, pct, window, seqN, seqUnit) => {
          const markdown = [
            '# Requirements Document',
            '### Requirement 1: Generated',
            '#### Acceptance Criteria',
            `1. WHEN a shopper opens the product page, THE system SHALL respond within ${latN} ${latUnit}`,
            `2. THE payment gateway SHALL keep the failure rate of payment gateway calls below ${pct}% ${window}`,
            `3. WHEN an order is placed, THE system SHALL send a confirmation email within ${seqN} ${seqUnit}`,
          ].join('\n');
          const parsed = parseRequirements({ markdown, filePath: '.kiro/specs/generated/requirements.md' });
          const { checks } = compileRequirements({ requirements: parsed.requirements, bindings });
          expect(checks.map((c) => c.type).sort()).toEqual(['error-rate', 'latency', 'sequence']);
          for (const check of checks) expectNoRepeats(phrasesOf(check));
        },
      ),
      { numRuns: 100 },
    );
  });
});
