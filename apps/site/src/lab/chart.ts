/**
 * The Measurement_Series chart of a check card: one point per Chart_Bucket, a gap for a bucket with no value
 * (interface 5.3), and the threshold as a dashed line labelled with the threshold text (5.4). Geometry is set as
 * SVG attributes and colours come from classes, so the page needs no inline style.
 */
import type { LabCheck, LabStatus, ThresholdView } from './snapshot.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
export const CHART_WIDTH = 600;
export const CHART_HEIGHT = 120;
const TOP = 26;
const BOTTOM = CHART_HEIGHT - 8;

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

export function thresholdLabel(threshold: ThresholdView): string {
  switch (threshold.shape) {
    case 'latency':
      return `limit ${threshold.text}`;
    case 'error-rate':
      return `ceiling ${threshold.text}`;
    case 'sequence':
      return `answered within ${threshold.text}`;
  }
}

export function formatMeasurement(shape: LabCheck['shape'], value: number): string {
  switch (shape) {
    case 'latency':
      return value < 1000 ? `${Math.round(value)} ms` : `${Number((value / 1000).toFixed(2))} s`;
    case 'error-rate':
      return `${Number(value.toFixed(1))}%`;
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

/** The chart's text alternative: the check, its latest value and its threshold (interface 23.7). */
export function chartAlternative(check: LabCheck): string {
  const latest = latestValue(check.series);
  const value = latest === undefined ? 'no value in the last 10 minutes' : formatMeasurement(check.shape, latest);
  return `${check.title}. Latest: ${value}. Threshold: ${thresholdLabel(check.threshold)}.`;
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

function el<K extends keyof SVGElementTagNameMap>(doc: Document, tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const node = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

const round = (n: number): string => String(Math.round(n * 10) / 10);

export function renderSeriesChart(doc: Document, check: LabCheck, status: LabStatus = check.status): SVGSVGElement {
  const { series } = check;
  const limit = thresholdValue(check.threshold);
  const max = Math.max(limit * 1.25, ...series.map((v) => (v === null ? 0 : v * 1.1)), 1e-9);
  const x = (i: number): number => (series.length <= 1 ? CHART_WIDTH / 2 : (i / (series.length - 1)) * CHART_WIDTH);
  const y = (v: number): number => BOTTOM - (Math.min(v, max) / max) * (BOTTOM - TOP);

  const svg = el(doc, 'svg', {
    class: 'chart',
    viewBox: `0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`,
    role: 'img',
    'aria-label': chartAlternative(check),
  });
  const ty = round(y(limit));
  svg.append(el(doc, 'line', { class: 'chart__threshold', x1: 0, y1: ty, x2: CHART_WIDTH, y2: ty }));
  // At the left: a violation usually shows at the newest, right-hand end of the line.
  const label = el(doc, 'text', { class: 'chart__threshold-label', x: 0, y: round(y(limit) - 8), 'text-anchor': 'start' });
  label.textContent = thresholdLabel(check.threshold);
  svg.append(label);

  const lineClass = `chart__line chart__line--${status}`;
  for (const run of seriesRuns(series)) {
    if (run.length === 1) {
      const [i, v] = run[0]!;
      svg.append(el(doc, 'circle', { class: `${lineClass} chart__dot`, cx: round(x(i)), cy: round(y(v)), r: 2.5 }));
      continue;
    }
    const d = run.map(([i, v], k) => `${k === 0 ? 'M' : 'L'}${round(x(i))} ${round(y(v))}`).join(' ');
    svg.append(el(doc, 'path', { class: lineClass, d }));
  }
  return svg;
}
