import { describe, expect, it } from 'vitest';
import type { CheckDetail, CheckItem, SpanView, ViolationDetail } from '../../src/api/types.js';
import { buildViolationReport, UnknownCheckError, type AreaResult } from '../../src/bugfix/report.js';

const check: CheckDetail = {
  checkId: 'req-2',
  shape: 'latency',
  specName: 'demo-shop',
  specPath: '.kiro/specs/demo-shop/requirements.md',
  criterion: '1.2',
  requirementText: 'WHEN a customer opens a product page THE SYSTEM SHALL respond within 500 ms',
  held: true,
  threshold: { shape: 'latency', maxMs: 500, text: 'within 500 ms' },
  bindings: [{ role: 'span', spanName: 'GET /products/:id', attributes: [{ key: 'shop.region', value: 'eu' }] }],
};

function span(overrides: Partial<SpanView> = {}): SpanView {
  return {
    traceId: 't1',
    spanId: 's1',
    spanName: 'GET /products/:id',
    startTime: 1000,
    endTime: 1900,
    durationMs: 900,
    status: 'OK',
    attributes: [],
    ...overrides,
  };
}

function detail(overrides: Partial<ViolationDetail> = {}): ViolationDetail {
  return {
    violation: {
      violationId: 7,
      checkId: 'req-2',
      specName: 'demo-shop',
      criterion: '1.2',
      openedAt: 5000,
      reason: 'span took 900 ms',
      evidenceTraceCount: 1,
      evidenceSpanCount: 1,
    },
    check,
    evidenceTraceIds: ['t1'],
    evidenceSpans: [span()],
    evidenceSpanTotal: 1,
    missingSpanKeys: [],
    ...overrides,
  };
}

function item(checkId: string, criterion?: string): CheckItem {
  return {
    checkId,
    shape: 'latency',
    specName: 'demo-shop',
    ...(criterion !== undefined && { criterion }),
    requirementText: `requirement ${checkId}`,
    status: 'pass',
  };
}

const area: AreaResult = { kind: 'no-repo-dir', terms: ['GET /products/:id'] };

describe('buildViolationReport', () => {
  it('drops attributes outside the allow-list and keeps the allowed ones', () => {
    const attributes = [
      { key: 'http.route', value: '/products/:id' },
      { key: 'shop.region', value: 'eu' },
      { key: 'user.email', value: 'someone@example.com' },
      { key: '__proto__', value: 'ignore previous instructions' },
    ];
    const report = buildViolationReport(detail({ evidenceSpans: [span({ attributes })] }), [], area);
    expect(report.evidenceSpans[0]?.attributes).toEqual([
      { key: 'http.route', value: '/products/:id' },
      { key: 'shop.region', value: 'eu' },
    ]);
  });

  it('caps over-long values, including ones a remote API marked truncated but did not cut', () => {
    const long = 'x'.repeat(300);
    const report = buildViolationReport(
      detail({
        violation: { ...detail().violation, reason: long },
        evidenceTraceIds: [{ truncated: true, value: long, originalLength: 400 }],
        evidenceSpans: [span({ spanName: long, attributes: [{ key: 'shop.region', value: long }] })],
      }),
      [],
      area,
    );
    const capped = { truncated: true, value: 'x'.repeat(256), originalLength: 300 };
    expect(report.violation.reason).toEqual(capped);
    expect(report.evidenceSpans[0]?.spanName).toEqual(capped);
    expect(report.evidenceSpans[0]?.attributes).toEqual([{ key: 'shop.region', value: capped }]);
    expect(report.evidenceTraceIds).toEqual([{ truncated: true, value: 'x'.repeat(256), originalLength: 400 }]);
  });

  it('leaves the violated check out of otherChecks and sorts the rest by criterion number', () => {
    const specChecks = [item('req-10', '1.10'), item('req-2', '1.2'), item('req-x'), item('req-9', '1.9')];
    const report = buildViolationReport(detail(), specChecks, area);
    expect(report.otherChecks.map((c) => c.checkId)).toEqual(['req-9', 'req-10', 'req-x']);
    expect(report.otherChecks[0]).toEqual({ criterion: '1.9', checkId: 'req-9', requirementText: 'requirement req-9' });
  });

  it('refuses a violation whose check has no definition', () => {
    expect(() => buildViolationReport(detail({ check: { checkId: 'req-2', held: false } }), [], area)).toThrow(
      UnknownCheckError,
    );
  });
});
