/**
 * The Measurement_Series chart of a check card: one point per Chart_Bucket, a gap for a bucket with no value
 * (interface 5.3), and the threshold as a dashed line labelled with the threshold (5.4). The time axis runs from
 * the oldest bucket with a value to the snapshot's time, at least CHART_MIN_SPAN_MS and at most the Chart_Window,
 * so a server that started a minute ago does not draw its line in the right-hand tenth of the chart. Geometry is
 * set as SVG attributes and colours come from classes, so the page needs no inline style.
 */
import type { LabCheck, LabStatus, ThresholdView } from './snapshot.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
export const CHART_WIDTH = 400;
export const CHART_HEIGHT = 150;
/** The Chart_Bucket of `src/site/series.ts`: the last bucket ends at the snapshot's time. */
export const CHART_BUCKET_MS = 10_000;
export const CHART_MIN_SPAN_MS = 120_000;
export const CHART_MAX_SPAN_MS = 600_000;
/** Below this many values the chart says it is collecting rather than drawing a line. */
export const CHART_MIN_POINTS = 3;
export const COLLECTING_TEXT = 'Collecting…';
const TOP = 30;
const PLOT_BOTTOM = CHART_HEIGHT - 26;
const AXIS_Y = CHART_HEIGHT - 6;

/** The series value at which the check fails, where its line is drawn. */
export function thresholdValue(threshold: ThresholdView): number {
  switch (threshold.shape) {
    case 'latency':
      return threshold.maxMs;
    case 'error-rate':
      return threshold.ceilingPercent;
    case 'sequence':
      // One trigger span with no response already breaks a sequence check.
      return 1;
  }
}

function seconds(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${Number((ms / 1000).toFixed(2))} s`;
}

/**
 * The short threshold label beside the line, built from the threshold's numbers rather than its "within ..." or
 * "below ..." text, so no word is said twice: "limit 2 s", "ceiling 5%", "30 s to answer".
 */
export function thresholdLabel(threshold: ThresholdView): string {
  switch (threshold.shape) {
    case 'latency':
      return `limit ${seconds(threshold.maxMs)}`;
    case 'error-rate':
      return `ceiling ${Number(threshold.ceilingPercent.toFixed(2))}%`;
    case 'sequence':
      return `${seconds(threshold.windowMs)} to answer`;
  }
}

export function formatMeasurement(shape: LabCheck['shape'], value: number): string {
  switch (shape) {
    case 'latency':
      return seconds(value);
    case 'error-rate':
      return `${Number(value.toFixed(1))}% failed`;
    case 'sequence':
      return `${Math.round(value)} unanswered`;
  }
}

/** The newest bucket that has a value. */
export function latestValue(series: readonly (number | null)[]): number | undefined {
  for (let i = series.length - 1; i >= 0; i--) {
    const v = series[i];
    if (v !== null && v !== undefined) return v;
  }
  return undefined;
}

export function pointCount(series: readonly (number | null)[]): number {
  return series.filter((v) => v !== null).length;
}

/** The chart's text alternative: the check, its latest value and its threshold (interface 23.7). */
export function chartAlternative(check: LabCheck): string {
  const latest = latestValue(check.series);
  const value = latest === undefined ? 'no value in the last 10 minutes' : formatMeasurement(check.shape, latest);
  // The card shows the Fault_Map's plain title, so the bound span names are kept here for screen readers.
  const spans = check.responseSpanName === undefined ? `span ${check.spanName}` : `spans ${check.spanName} then ${check.responseSpanName}`;
  return `${check.title}, ${spans}. Latest: ${value}. Threshold: ${thresholdLabel(check.threshold)}.`;
}

/** Runs of consecutive buckets that have a value, as [index, value] pairs. */
export function seriesRuns(series: readonly (number | null)[]): [number, number][][] {
  const runs: [number, number][][] = [];
  let run: [number, number][] = [];
  series.forEach((v, i) => {
    if (v === null) {
      if (run.length > 0) runs.push(run);
      run = [];
    } else run.push([i, v]);
  });
  if (run.length > 0) runs.push(run);
  return runs;
}

/** How far back the time axis reaches, in ms before the snapshot's time. */
export function chartSpanMs(series: readonly (number | null)[]): number {
  const first = series.findIndex((v) => v !== null);
  const reach = first < 0 ? 0 : (series.length - 1 - first) * CHART_BUCKET_MS;
  return Math.min(CHART_MAX_SPAN_MS, Math.max(CHART_MIN_SPAN_MS, reach));
}

function el<K extends keyof SVGElementTagNameMap>(doc: Document, tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const node = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

function text(doc: Document, className: string, x: number, y: number, anchor: string, content: string): SVGTextElement {
  const t = el(doc, 'text', { class: className, x: round(x), y: round(y), 'text-anchor': anchor });
  t.textContent = content;
  return t;
}

const round = (n: number): string => String(Math.round(n * 10) / 10);

function spanText(ms: number): string {
  return ms < 60_000 ? `${Math.round(ms / 1000)} s ago` : `${Number((ms / 60_000).toFixed(1))} min ago`;
}

export function renderSeriesChart(doc: Document, check: LabCheck, status: LabStatus = check.status): SVGSVGElement {
  const { series } = check;
  const limit = thresholdValue(check.threshold);
  const max = Math.max(limit * 1.25, ...series.map((v) => (v === null ? 0 : v * 1.1)), 1e-9);
  const spanMs = chartSpanMs(series);
  // Bucket i ends (n - 1 - i) buckets before the snapshot's time, which is the right-hand edge.
  const x = (i: number): number => CHART_WIDTH * (1 - ((series.length - 1 - i) * CHART_BUCKET_MS) / spanMs);
  const y = (v: number): number => PLOT_BOTTOM - (Math.min(v, max) / max) * (PLOT_BOTTOM - TOP);
  const collecting = pointCount(series) < CHART_MIN_POINTS;

  const svg = el(doc, 'svg', {
    class: collecting ? 'chart chart--collecting' : 'chart',
    viewBox: `0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`,
    role: 'img',
    'aria-label': collecting ? `${chartAlternative(check)} ${COLLECTING_TEXT}` : chartAlternative(check),
  });
  const ty = y(limit);
  svg.append(el(doc, 'line', { class: 'chart__threshold', x1: 0, y1: round(ty), x2: CHART_WIDTH, y2: round(ty) }));
  // Above the line at the left, where the newest values, the ones that break it, are not.
  svg.append(text(doc, 'chart__threshold-label', 2, ty - 7, 'start', thresholdLabel(check.threshold)));
  svg.append(
    el(doc, 'line', { class: 'chart__axis', x1: 0, y1: PLOT_BOTTOM + 4, x2: CHART_WIDTH, y2: PLOT_BOTTOM + 4 }),
    text(doc, 'chart__axis-label', 0, AXIS_Y, 'start', spanText(spanMs)),
    text(doc, 'chart__axis-label', CHART_WIDTH, AXIS_Y, 'end', 'now'),
  );

  if (collecting) {
    svg.append(text(doc, 'chart__collecting', CHART_WIDTH / 2, (TOP + PLOT_BOTTOM) / 2 + 5, 'middle', COLLECTING_TEXT));
    return svg;
  }
  const lineClass = `chart__line chart__line--${status}`;
  const half = (x(1) - x(0)) / 2;
  for (const run of seriesRuns(series)) {
    const points = run.filter(([i]) => x(i) >= 0);
    if (points.length === 0) continue;
    // A lone bucket is drawn as a short level stroke across its bucket, so it still reads as part of a line.
    const d =
      points.length === 1
        ? `M${round(Math.max(0, x(points[0]![0]) - half))} ${round(y(points[0]![1]))} L${round(Math.min(CHART_WIDTH, x(points[0]![0]) + half))} ${round(y(points[0]![1]))}`
        : points.map(([i, v], k) => `${k === 0 ? 'M' : 'L'}${round(x(i))} ${round(y(v))}`).join(' ');
    svg.append(el(doc, 'path', { class: lineClass, d }));
  }
  return svg;
}
