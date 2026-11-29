import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ErrorRateCheck, LatencyCheck, SequenceCheck } from '../../src/checks/types.js';
import type { TraceSpan } from '../../src/evaluator/types.js';
import {
  checkDetail,
  checkItem,
  compareChecks,
  heldIndex,
  traceAllowedAttributes,
  violationDetail,
  violationItem,
  type ViewContext,
} from '../../src/api/views.js';
import { displaySpecPath, specNameOf } from '../../src/spec-name.js';
import { openHuntStore, type HuntStore } from '../../src/store/store.js';

const CWD = '/repo';
const SPEC = '/repo/.kiro/specs/demo-shop/requirements.md';

const latency: LatencyCheck = {
  type: 'latency',
  id: 'req-1',
  threshold: { value: 2, unit: 'seconds', rawText: '2 seconds' },
  spanBinding: { spanName: 'GET /products/:id', attributes: [{ key: 'http.method', value: 'GET' }] },
  metadata: { requirementId: 'r1', requirementText: 'THE shop SHALL respond within 2 seconds', filePath: SPEC, lineNumber: 90, criterionNumber: '6.1' },
};
const errorRate: ErrorRateCheck = {
  type: 'error-rate',
  id: 'req-2',
  thresholdPercentage: 5,
  timeWindow: { value: 30, unit: 's', rawText: '30-second' },
  minRequestCount: 20,
  spanBinding: { spanName: 'payment.charge' },
  errorCondition: { attribute: 'payment.outcome', equals: 'declined' },
  metadata: { requirementId: 'r2', requirementText: 'THE gateway SHALL fail below 5%', filePath: SPEC, criterionNumber: '6.2' },
};
const sequence: SequenceCheck = {
  type: 'sequence',
  id: 'req-3',
  triggerEvent: { spanName: 'order.placed', correlationAttribute: 'order.id' },
  responseEvent: { spanName: 'email.sent', correlationAttribute: 'order.id' },
  timeWindow: { value: 30, unit: 's', rawText: '30 seconds' },
  metadata: { requirementId: 'r3', requirementText: 'WHEN an order is placed THE shop SHALL send an email within 30 seconds', filePath: SPEC, criterionNumber: '6.3' },
};

const T1 = 'a'.repeat(32);
const S1 = '1'.repeat(16);
const S2 = '2'.repeat(16);

function span(spanId: string, endTime: number, attributes: TraceSpan['attributes']): TraceSpan {
  return { traceId: T1, spanId, spanName: 'payment.charge', startTime: endTime - 40, endTime, status: 'ERROR', attributes };
}

describe('specNameOf', () => {
  it('takes the folder under .kiro/specs for relative, absolute and nested paths', () => {
    expect(specNameOf('.kiro/specs/demo-shop/requirements.md')).toBe('demo-shop');
    expect(specNameOf('/abs/repo/.kiro/specs/demo-shop/requirements.md')).toBe('demo-shop');
    expect(specNameOf('.kiro/specs/a/b/requirements.md')).toBe('a/b');
    expect(specNameOf('C:\\repo\\.kiro\\specs\\demo-shop\\requirements.md')).toBe('demo-shop');
    expect(specNameOf('/x/.kiro/specs/outer/.kiro/specs/inner/requirements.md')).toBe('inner');
  });

  it('falls back to the parent folder without .kiro/specs, and is undefined without one', () => {
    expect(specNameOf('test/fixtures/sample/requirements.md')).toBe('sample');
    expect(specNameOf('requirements.md')).toBeUndefined();
  });
});

describe('displaySpecPath', () => {
  it('is relative to cwd inside it and as recorded outside it', () => {
    expect(displaySpecPath(SPEC, CWD)).toBe('.kiro/specs/demo-shop/requirements.md');
    expect(displaySpecPath(SPEC, '/repo/')).toBe('.kiro/specs/demo-shop/requirements.md');
    expect(displaySpecPath('/other/.kiro/specs/x/requirements.md', CWD)).toBe('/other/.kiro/specs/x/requirements.md');
    expect(displaySpecPath('/repository/.kiro/specs/x/requirements.md', CWD)).toBe('/repository/.kiro/specs/x/requirements.md');
    expect(displaySpecPath('./.kiro/specs/x/requirements.md', CWD)).toBe('.kiro/specs/x/requirements.md');
    expect(displaySpecPath('../elsewhere/requirements.md', CWD)).toBe('../elsewhere/requirements.md');
  });
});

describe('compareChecks', () => {
  it('orders by Spec_Name, criterion number by number, then Check_Id, absent values last', () => {
    const keys = [
      { checkId: 'z' },
      { specName: 'b', criterion: '1.1', checkId: 'x' },
      { specName: 'a', checkId: 'y' },
      { specName: 'a', criterion: '6.10', checkId: 'p' },
      { specName: 'a', criterion: '6.9', checkId: 'q' },
      { specName: 'a', criterion: '6.9', checkId: 'o' },
    ];
    expect([...keys].sort(compareChecks).map((k) => k.checkId)).toEqual(['o', 'q', 'p', 'y', 'x', 'z']);
  });
});

describe('views over a store', () => {
  let store: HuntStore;
  let ctx: ViewContext;

  beforeEach(() => {
    store = openHuntStore(':memory:');
    store.saveChecks([latency, errorRate, sequence]);
    ctx = { reader: store.reader, held: heldIndex([latency, sequence]), cwd: CWD };
  });
  afterEach(() => store.close());

  it('describes a check item with status, latest time and open violation (6.1)', () => {
    expect(checkItem(latency, store.reader, CWD)).toEqual({
      checkId: 'req-1',
      shape: 'latency',
      specName: 'demo-shop',
      specPath: '.kiro/specs/demo-shop/requirements.md',
      criterion: '6.1',
      requirementText: latency.metadata.requirementText,
      status: 'none',
    });
    const { openedViolationId } = store.applyEvaluation('req-1', 5000, 'violation', {
      kind: 'open', reason: 'slow', traceIds: [], spanKeys: [],
    });
    expect(checkItem(latency, store.reader, CWD)).toMatchObject({
      status: 'violation', evaluatedAt: 5000, openViolationId: openedViolationId,
    });
  });

  it('gives thresholds and bindings in the check detail', () => {
    expect(checkDetail(latency, true, CWD)).toMatchObject({
      held: true,
      lineNumber: 90,
      threshold: { shape: 'latency', maxMs: 2000, text: '2 seconds' },
      bindings: [{ role: 'span', spanName: 'GET /products/:id', attributes: [{ key: 'http.method', value: 'GET' }] }],
    });
    expect(checkDetail(errorRate, true, CWD)).toMatchObject({
      threshold: { shape: 'error-rate', ceilingPercent: 5, windowMs: 30_000, minRequestCount: 20 },
      bindings: [{ role: 'span', errorCondition: { attribute: 'payment.outcome', equals: 'declined' } }],
    });
    expect(checkDetail(sequence, true, CWD)).toMatchObject({
      threshold: { shape: 'sequence', windowMs: 30_000, correlationAttribute: 'order.id' },
      bindings: [{ role: 'trigger', spanName: 'order.placed' }, { role: 'response', spanName: 'email.sent' }],
    });
  });

  it('describes a violation whose check is no longer held from the checks table (7.8)', () => {
    store.insertSpans([
      span(S1, 1000, { 'payment.outcome': 'declined', 'card.number': '4000000000000002', 'http.route': '/checkout' }),
    ]);
    const { openedViolationId } = store.applyEvaluation('req-2', 2000, 'violation', {
      kind: 'open',
      reason: 'x'.repeat(300),
      traceIds: [T1],
      spanKeys: [{ traceId: T1, spanId: S1 }, { traceId: T1, spanId: S2 }],
    });
    const row = store.reader.violation(openedViolationId!)!;

    expect(violationItem(row, ctx)).toEqual({
      violationId: openedViolationId,
      checkId: 'req-2',
      specName: 'demo-shop',
      criterion: '6.2',
      openedAt: 2000,
      reason: { truncated: true, value: 'x'.repeat(256), originalLength: 300 },
      evidenceTraceCount: 1,
      evidenceSpanCount: 2,
    });

    const detail = violationDetail(row, ctx);
    expect(detail.check).toMatchObject({ checkId: 'req-2', held: false, shape: 'error-rate', criterion: '6.2' });
    expect(detail.evidenceTraceIds).toEqual([T1]);
    expect(detail.evidenceSpanTotal).toBe(2);
    expect(detail.missingSpanKeys).toEqual([{ traceId: T1, spanId: S2 }]);
    expect(detail.evidenceSpans).toHaveLength(1);
    // card.number is outside the allow-list (8.2).
    expect(detail.evidenceSpans[0]!.attributes).toEqual([
      { key: 'http.route', value: '/checkout' },
      { key: 'payment.outcome', value: 'declined' },
    ]);
    expect(detail.evidenceSpans[0]!.durationMs).toBe(40);
  });

  it('still lists a violation whose check has no stored definition', () => {
    const { openedViolationId } = store.applyEvaluation('gone', 1000, 'violation', {
      kind: 'open', reason: 'r', traceIds: [], spanKeys: [],
    });
    const row = store.reader.violation(openedViolationId!)!;
    expect(violationItem(row, ctx)).toEqual({
      violationId: openedViolationId, checkId: 'gone', openedAt: 1000, reason: 'r',
      evidenceTraceCount: 0, evidenceSpanCount: 0,
    });
    expect(violationDetail(row, ctx).check).toEqual({ checkId: 'gone', held: false });
  });

  it('cuts evidence spans to 100 with the total (8.3)', () => {
    const spans = Array.from({ length: 120 }, (_, i) => ({
      ...span(i.toString(16).padStart(16, '0'), 1000 + i, {}),
    }));
    store.insertSpans(spans);
    const { openedViolationId } = store.applyEvaluation('req-1', 5000, 'violation', {
      kind: 'open', reason: 'slow', traceIds: [T1], spanKeys: spans.map((s) => ({ traceId: s.traceId, spanId: s.spanId })),
    });
    const detail = violationDetail(store.reader.violation(openedViolationId!)!, ctx);
    expect(detail.evidenceSpanTotal).toBe(120);
    expect(detail.evidenceSpans).toHaveLength(100);
    expect(detail.evidenceSpans.map((s) => s.endTime)).toEqual(spans.slice(0, 100).map((s) => s.endTime));
  });

  it('unions the Allowed_Attributes of the Held_Checks for traces', () => {
    expect([...traceAllowedAttributes([latency, sequence])].sort()).toEqual(
      ['http.method', 'http.response.status_code', 'http.route', 'order.id'],
    );
  });
});
