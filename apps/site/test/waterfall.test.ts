import { describe, expect, it } from 'vitest';
import { layoutWaterfall, renderWaterfall, WATERFALL_LIMIT, type DrawnSpan } from '../src/render/waterfall.js';
import { UNTRUSTED_LABEL } from '../src/render/text.js';

function span(n: number, over: Partial<DrawnSpan> = {}): DrawnSpan {
  return {
    spanId: n.toString(16).padStart(16, '0'),
    startTime: n * 1000,
    endTime: n * 1000 + 500,
    durationMs: 0.5,
    name: `span-${n}`,
    status: 'OK',
    evidence: false,
    ...over,
  };
}

describe('layoutWaterfall', () => {
  it('places bars relative to the earliest start and latest end, nested by parent (8.2)', () => {
    const root = span(0, { startTime: 0, endTime: 100 });
    const child = span(1, { startTime: 20, endTime: 60, parentSpanId: root.spanId });
    const grandchild = span(2, { startTime: 30, endTime: 40, parentSpanId: child.spanId });
    const { rows, leftOut } = layoutWaterfall([grandchild, root, child]);
    expect(leftOut).toBe(0);
    expect(rows.map((r) => [r.span.spanId, r.depth, r.left, r.width])).toEqual([
      [root.spanId, 0, 0, 100],
      [child.spanId, 1, 20, 40],
      [grandchild.spanId, 2, 30, 10],
    ]);
  });

  it('draws a span whose parent is not drawn at the top level (8.4)', () => {
    const orphan = span(1, { parentSpanId: 'ffffffffffffffff' });
    const self = span(2, { parentSpanId: span(2).spanId });
    const rows = layoutWaterfall([orphan, self]).rows;
    expect(rows.map((r) => r.depth)).toEqual([0, 0]);
  });

  it('draws spans whose parents form a cycle, at the top level', () => {
    const a = span(1, { parentSpanId: span(2).spanId });
    const b = span(2, { parentSpanId: span(1).spanId });
    const rows = layoutWaterfall([a, b]).rows;
    expect(rows).toHaveLength(2);
    expect(rows[0]!.depth).toBe(0);
  });

  it('draws 200 of 201 spans in start-time order and counts 1 left out (8.3)', () => {
    const spans = Array.from({ length: 201 }, (_, i) => span(200 - i));
    const { rows, leftOut } = layoutWaterfall(spans, { total: 201 });
    expect(rows).toHaveLength(WATERFALL_LIMIT);
    expect(leftOut).toBe(1);
    // The latest-starting span is the one left out.
    expect(rows.some((r) => r.span.spanId === span(200).spanId)).toBe(false);
  });

  it('counts the stored spans a page did not carry as left out', () => {
    const spans = Array.from({ length: 200 }, (_, i) => span(i));
    expect(layoutWaterfall(spans, { total: 201 }).leftOut).toBe(1);
  });

  it('keeps a zero-length trace inside the bounds', () => {
    const rows = layoutWaterfall([span(1, { startTime: 5, endTime: 5 }), span(2, { startTime: 5, endTime: 4 })]).rows;
    for (const r of rows) {
      expect(r.left).toBe(0);
      expect(r.width).toBe(0);
    }
  });
});

describe('renderWaterfall', () => {
  it('states 1 left out of 201, marks Evidence_Spans and writes names as text (8.2, 8.3)', () => {
    const spans = Array.from({ length: 201 }, (_, i) =>
      span(i, i === 3 ? { evidence: true, name: '<img src=x onerror=alert(1)>', status: 'ERROR' } : {}),
    );
    const el = renderWaterfall(document, layoutWaterfall(spans, { total: 201 }), 201);
    expect(el.querySelector('[data-waterfall-count]')!.textContent).toBe(
      'The first 200 of 201 spans in start-time order; 1 left out',
    );
    expect(el.querySelectorAll('.waterfall__row')).toHaveLength(200);
    expect(el.querySelector('.untrusted-label')!.textContent).toBe(UNTRUSTED_LABEL);
    const evidence = el.querySelectorAll('.waterfall__row--evidence');
    expect(evidence).toHaveLength(1);
    expect(evidence[0]!.querySelector('.waterfall__name')!.textContent).toBe('<img src=x onerror=alert(1)>');
    expect(evidence[0]!.querySelector('.waterfall__evidence')!.textContent).toBe('evidence');
    expect(el.querySelector('img')).toBeNull();
    expect(el.querySelector('.waterfall__row')!.textContent).toContain('0.5 ms');
    // Geometry as SVG attributes, never a style attribute.
    expect(el.querySelector('[style]')).toBeNull();
    expect(el.querySelector('rect')!.getAttribute('x')).toBe('0%');
  });
});
