/**
 * The Waterfall of one evidence trace (interface 8.1 to 8.5). `layoutWaterfall` is pure: it takes at most the
 * Waterfall_Limit spans in start-time order, places each bar relative to the drawn spans' earliest start and latest
 * end, and nests each span under its parent when the parent is drawn. `renderWaterfall` draws the layout; span names,
 * ids and statuses go through `setText`, and bar geometry is set as SVG attributes, so the page needs no inline style.
 */
import { setText, untrustedLabel, type TelemetryString } from './text.js';

export const WATERFALL_LIMIT = 200;
/** Deeper spans are indented as this depth, so a long parent chain cannot push names off the row. */
export const MAX_INDENT_DEPTH = 8;

export interface WaterfallSpan {
  spanId: string;
  parentSpanId?: string;
  startTime: number;
  endTime: number;
}

export interface WaterfallRow<S> {
  span: S;
  depth: number;
  /** Bar start, 0 to 100, as a percentage of the drawn trace's width. */
  left: number;
  /** Bar width, so that `left + width` is at most 100. */
  width: number;
}

export interface WaterfallLayout<S> {
  rows: WaterfallRow<S>[];
  /** Spans of the trace not drawn: `total` minus the drawn rows, never below 0. */
  leftOut: number;
}

const clamp = (n: number): number => (n < 0 ? 0 : n > 100 ? 100 : n);

const byStart = <S extends WaterfallSpan>(a: S, b: S): number =>
  a.startTime - b.startTime || (a.spanId < b.spanId ? -1 : a.spanId > b.spanId ? 1 : 0);

/**
 * Lays out the spans of one trace. `total` is the trace's stored span count when the caller knows it (the trace
 * route's `total`); otherwise the length of `spans` is used.
 */
export function layoutWaterfall<S extends WaterfallSpan>(
  spans: readonly S[],
  options: { limit?: number; total?: number } = {},
): WaterfallLayout<S> {
  const limit = options.limit ?? WATERFALL_LIMIT;
  const drawn = spans.filter((s) => Number.isFinite(s.startTime) && Number.isFinite(s.endTime)).sort(byStart).slice(0, limit);
  const total = Math.max(options.total ?? spans.length, spans.length);
  const leftOut = Math.max(0, total - drawn.length);
  if (drawn.length === 0) return { rows: [], leftOut };

  const minStart = drawn[0]!.startTime;
  const maxEnd = drawn.reduce((m, s) => Math.max(m, s.endTime, s.startTime), minStart);
  const extent = maxEnd - minStart;
  const place = (s: S): { left: number; width: number } => {
    if (extent <= 0) return { left: 0, width: 0 };
    const left = clamp(((s.startTime - minStart) / extent) * 100);
    const right = clamp(((Math.max(s.endTime, s.startTime) - minStart) / extent) * 100);
    return { left, width: Math.max(0, right - left) };
  };

  // Children by parent id, in start order. A parent that is not drawn, or is the span itself, makes it top level.
  const ids = new Set(drawn.map((s) => s.spanId));
  const children = new Map<string, S[]>();
  const roots: S[] = [];
  for (const s of drawn) {
    const parent = s.parentSpanId;
    if (parent === undefined || parent === s.spanId || !ids.has(parent)) roots.push(s);
    else children.set(parent, [...(children.get(parent) ?? []), s]);
  }

  const rows: WaterfallRow<S>[] = [];
  const visited = new Set<S>();
  const visit = (s: S, depth: number): void => {
    if (visited.has(s)) return;
    visited.add(s);
    rows.push({ span: s, depth, ...place(s) });
    for (const child of children.get(s.spanId) ?? []) visit(child, depth + 1);
  };
  for (const root of roots) visit(root, 0);
  // Spans whose parents form a cycle are reached from no root; they are drawn at the top level.
  for (const s of drawn) visit(s, 0);
  return { rows, leftOut };
}

/** A span as the Waterfall draws it: the layout fields plus what each row shows. */
export interface DrawnSpan extends WaterfallSpan {
  name: TelemetryString;
  status: TelemetryString;
  durationMs: number;
  evidence: boolean;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms)) return '? ms';
  return ms < 10 ? `${Number(ms.toFixed(2))} ms` : `${Math.round(ms)} ms`;
}

function bar(doc: Document, row: WaterfallRow<DrawnSpan>): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'waterfall__track');
  svg.setAttribute('width', '100%');
  svg.setAttribute('height', '14');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const rect = doc.createElementNS(SVG_NS, 'rect');
  const kind = row.span.evidence ? 'evidence' : row.depth === 0 ? 'root' : 'child';
  rect.setAttribute('class', `waterfall__bar waterfall__bar--${kind}`);
  rect.setAttribute('x', `${row.left}%`);
  rect.setAttribute('y', '0');
  // A zero-length span still shows as a thin mark.
  rect.setAttribute('width', `${Math.max(row.width, 0.4)}%`);
  rect.setAttribute('height', '14');
  rect.setAttribute('rx', '4');
  svg.append(rect);
  return svg;
}

/** Draws a laid-out trace: one row per span with its name, duration, status and evidence mark. */
export function renderWaterfall(doc: Document, layout: WaterfallLayout<DrawnSpan>, total: number): HTMLElement {
  const wrap = doc.createElement('div');
  wrap.className = 'waterfall';
  const drawn = layout.rows.length;
  const count = doc.createElement('p');
  count.className = 'waterfall__count';
  count.dataset.waterfallCount = '';
  count.textContent =
    layout.leftOut === 0
      ? `${drawn} ${drawn === 1 ? 'span' : 'spans'}`
      : `The first ${drawn} of ${total} spans in start-time order; ${layout.leftOut} left out`;
  wrap.append(count);
  if (drawn === 0) return wrap;

  wrap.append(untrustedLabel(doc));
  const list = doc.createElement('ol');
  list.className = 'waterfall__rows';
  for (const row of layout.rows) {
    const item = doc.createElement('li');
    item.className = `waterfall__row${row.span.evidence ? ' waterfall__row--evidence' : ''}`;
    item.dataset.depth = String(row.depth);

    const label = doc.createElement('div');
    label.className = `waterfall__label waterfall__label--d${Math.min(row.depth, MAX_INDENT_DEPTH)}`;
    const name = doc.createElement('span');
    name.className = 'waterfall__name telemetry';
    setText(name, row.span.name);
    const meta = doc.createElement('span');
    meta.className = 'waterfall__meta';
    const duration = doc.createElement('span');
    duration.textContent = formatDurationMs(row.span.durationMs);
    const status = doc.createElement('span');
    status.className = 'telemetry';
    setText(status, row.span.status);
    meta.append(duration, doc.createTextNode(' · '), status);
    if (row.span.evidence) {
      const mark = doc.createElement('span');
      mark.className = 'waterfall__evidence';
      mark.textContent = 'evidence';
      meta.append(doc.createTextNode(' · '), mark);
    }
    label.append(name, meta);
    item.append(label, bar(doc, row));
    list.append(item);
  }
  wrap.append(list);
  return wrap;
}
