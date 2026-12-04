/**
 * The Site_Views bodies the Autopsy pages read (`src/site/views.ts` builds them): a page of Violations, one
 * Violation's detail, one evidence trace's spans and the Suspected_Area of the Rendered_Spec. A body without the
 * expected shape is treated as a failed request.
 */
import type { TelemetryString, TelemetryValue } from '../render/text.js';
import type { CheckShape, ThresholdView } from '../lab/snapshot.js';

export const VIOLATIONS_PATH = '/site-api/v1/violations';

export interface ViolationItem {
  violationId: number;
  checkId: string;
  specName?: string;
  criterion?: string;
  openedAt: number;
  closedAt?: number;
  reason: TelemetryString;
  evidenceTraceCount: number;
  evidenceSpanCount: number;
  headline: TelemetryString;
  /** The window the headline describes: the Latest_Window of an open Violation, or the opening one. */
  headlineWindow?: 'latest' | 'opened';
  /** That window's Evaluation_Time. */
  headlineAt?: number;
  /** The Latest_Window's reason, when the headline describes it. */
  latestReason?: TelemetryString;
}

export interface ViolationPage {
  items: ViolationItem[];
  nextCursor?: string;
}

export interface SpanView {
  traceId: TelemetryString;
  spanId: TelemetryString;
  parentSpanId?: TelemetryString;
  spanName: TelemetryString;
  startTime: number;
  endTime: number;
  durationMs: number;
  status: TelemetryString;
  attributes: { key: TelemetryString; value: TelemetryValue }[];
}

export interface CheckDetail {
  checkId: string;
  held: boolean;
  shape?: CheckShape;
  specName?: string;
  specPath?: string;
  criterion?: string;
  requirementText?: string;
  lineNumber?: number;
  threshold?: ThresholdView;
}

export interface ViolationDetail {
  violation: ViolationItem;
  check: CheckDetail;
  evidenceTraceIds: TelemetryString[];
  evidenceSpans: SpanView[];
  evidenceSpanTotal: number;
  missingSpanKeys: { traceId: TelemetryString; spanId: TelemetryString }[];
}

export interface TracePage {
  items: SpanView[];
  nextCursor?: string;
  /** Every stored span of the trace, not only this page. */
  total?: number;
}

export type AreaView =
  | { kind: 'no-repo-dir'; terms: string[] }
  | { kind: 'searched'; terms: string[]; files: { path: string; matches: { line: number; term: string }[] }[]; stoppedAtLimit: boolean };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const optStr = (v: unknown): boolean => v === undefined || isStr(v);
const optNum = (v: unknown): boolean => v === undefined || isNum(v);

export function isTelemetryString(v: unknown): v is TelemetryString {
  return isStr(v) || (isObj(v) && v.truncated === true && isStr(v.value) && isNum(v.originalLength));
}

const isTelemetryValue = (v: unknown): v is TelemetryValue =>
  isTelemetryString(v) || isNum(v) || typeof v === 'boolean';

/** The text of a TelemetryString, cut or not; used only for comparisons, never written to the DOM. */
export function plain(value: TelemetryString): string {
  return typeof value === 'string' ? value : value.value;
}

function isItem(v: unknown): v is ViolationItem {
  return (
    isObj(v) &&
    isNum(v.violationId) &&
    isStr(v.checkId) &&
    optStr(v.specName) &&
    optStr(v.criterion) &&
    isNum(v.openedAt) &&
    optNum(v.closedAt) &&
    isTelemetryString(v.reason) &&
    isNum(v.evidenceTraceCount) &&
    isNum(v.evidenceSpanCount) &&
    isTelemetryString(v.headline) &&
    (v.headlineWindow === undefined || v.headlineWindow === 'latest' || v.headlineWindow === 'opened') &&
    optNum(v.headlineAt) &&
    (v.latestReason === undefined || isTelemetryString(v.latestReason))
  );
}

function isSpan(v: unknown): v is SpanView {
  return (
    isObj(v) &&
    isTelemetryString(v.traceId) &&
    isTelemetryString(v.spanId) &&
    (v.parentSpanId === undefined || isTelemetryString(v.parentSpanId)) &&
    isTelemetryString(v.spanName) &&
    isNum(v.startTime) &&
    isNum(v.endTime) &&
    isNum(v.durationMs) &&
    isTelemetryString(v.status) &&
    Array.isArray(v.attributes) &&
    v.attributes.every((a) => isObj(a) && isTelemetryString(a.key) && isTelemetryValue(a.value))
  );
}

function isThreshold(v: unknown): v is ThresholdView {
  if (!isObj(v) || !isStr(v.text)) return false;
  switch (v.shape) {
    case 'latency':
      return isNum(v.maxMs);
    case 'error-rate':
      return isNum(v.ceilingPercent) && isNum(v.windowMs) && isNum(v.minRequestCount);
    case 'sequence':
      return isNum(v.windowMs);
    default:
      return false;
  }
}

function isCheck(v: unknown): v is CheckDetail {
  return (
    isObj(v) &&
    isStr(v.checkId) &&
    typeof v.held === 'boolean' &&
    (v.shape === undefined || v.shape === 'latency' || v.shape === 'error-rate' || v.shape === 'sequence') &&
    optStr(v.specName) &&
    optStr(v.specPath) &&
    optStr(v.criterion) &&
    optStr(v.requirementText) &&
    optNum(v.lineNumber) &&
    (v.threshold === undefined || isThreshold(v.threshold))
  );
}

const optCursor = (v: unknown): boolean => v === undefined || isStr(v);

export function parseViolationPage(body: unknown): ViolationPage | undefined {
  if (!isObj(body) || !Array.isArray(body.items) || !body.items.every(isItem) || !optCursor(body.nextCursor)) {
    return undefined;
  }
  return { items: body.items, ...(isStr(body.nextCursor) && { nextCursor: body.nextCursor }) };
}

export function parseViolationDetail(body: unknown): ViolationDetail | undefined {
  if (!isObj(body) || !isObj(body.violation)) return undefined;
  // The Site_Views add the Measurement_Headline and its window beside the detail; the item carries them here.
  const violation = {
    ...body.violation,
    headline: body.headline,
    ...(body.headlineWindow !== undefined && { headlineWindow: body.headlineWindow }),
    ...(body.headlineAt !== undefined && { headlineAt: body.headlineAt }),
    ...(body.latestReason !== undefined && { latestReason: body.latestReason }),
  };
  const { check, evidenceTraceIds, evidenceSpans, missingSpanKeys } = body;
  if (!isItem(violation) || !isCheck(check) || !isNum(body.evidenceSpanTotal)) return undefined;
  if (!Array.isArray(evidenceTraceIds) || !evidenceTraceIds.every(isTelemetryString)) return undefined;
  if (!Array.isArray(evidenceSpans) || !evidenceSpans.every(isSpan)) return undefined;
  if (
    !Array.isArray(missingSpanKeys) ||
    !missingSpanKeys.every((k) => isObj(k) && isTelemetryString(k.traceId) && isTelemetryString(k.spanId))
  ) {
    return undefined;
  }
  return {
    violation,
    check,
    evidenceTraceIds,
    evidenceSpans,
    evidenceSpanTotal: body.evidenceSpanTotal,
    missingSpanKeys: missingSpanKeys as ViolationDetail['missingSpanKeys'],
  };
}

export function parseTracePage(body: unknown): TracePage | undefined {
  if (!isObj(body) || !Array.isArray(body.items) || !body.items.every(isSpan) || !optCursor(body.nextCursor)) {
    return undefined;
  }
  return {
    items: body.items,
    ...(isStr(body.nextCursor) && { nextCursor: body.nextCursor }),
    ...(isNum(body.total) && { total: body.total }),
  };
}

const AREA_HEADING = '## Suspected Area';
const FENCE_OPEN = '```json\n';
const FENCE_CLOSE = '\n```';

/**
 * The Suspected_Area of a Rendered_Spec's `bugfix.md`: the JSON block the Bugfix_Writer puts under its
 * "## Suspected Area" heading (`areaSection` in `src/bugfix/writer.ts`). A block with no `files` list is the
 * no-Repo_Dir form. Undefined when the section is missing or malformed.
 */
export function parseSuspectedArea(markdown: string): AreaView | undefined {
  const at = markdown.lastIndexOf(`\n${AREA_HEADING}\n`);
  if (at === -1) return undefined;
  const section = markdown.slice(at);
  const open = section.indexOf(FENCE_OPEN);
  const close = open === -1 ? -1 : section.indexOf(FENCE_CLOSE, open + FENCE_OPEN.length);
  if (close === -1) return undefined;
  let block: unknown;
  try {
    block = JSON.parse(section.slice(open + FENCE_OPEN.length, close));
  } catch {
    return undefined;
  }
  if (!isObj(block) || !Array.isArray(block.terms) || !block.terms.every(isStr)) return undefined;
  const terms = block.terms;
  if (block.files === undefined) return { kind: 'no-repo-dir', terms };
  if (!Array.isArray(block.files)) return undefined;
  const files: Extract<AreaView, { kind: 'searched' }>['files'] = [];
  for (const f of block.files) {
    if (!isObj(f) || !isStr(f.path) || !Array.isArray(f.matches)) return undefined;
    if (!f.matches.every((m) => isObj(m) && isNum(m.line) && isStr(m.term))) return undefined;
    files.push({ path: f.path, matches: f.matches as { line: number; term: string }[] });
  }
  return { kind: 'searched', terms, files, stoppedAtLimit: block.stoppedAtLimit === true };
}
