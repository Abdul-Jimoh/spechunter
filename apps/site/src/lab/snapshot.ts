/**
 * The Lab_Snapshot of `GET /site-api/v1/lab` and the requirement lists of `GET /site-api/v1/requirements`, as the
 * Lab reads them (`src/site/lab.ts` and `src/site/views.ts` build them). A body that does not have this shape is
 * treated as a failed request.
 */
import type { TelemetryString } from '../render/text.js';

export const LAB_PATH = '/site-api/v1/lab';
export const REQUIREMENTS_PATH = '/site-api/v1/requirements';

export type CheckShape = 'latency' | 'error-rate' | 'sequence';
export type LabStatus = 'alive' | 'violated' | 'waiting';

export type ThresholdView =
  | { shape: 'latency'; maxMs: number; text: string }
  | { shape: 'error-rate'; ceilingPercent: number; windowMs: number; minRequestCount: number; text: string }
  | { shape: 'sequence'; windowMs: number; correlationAttribute?: string; text: string };

export interface LabCounts {
  requirements: number;
  checks: number;
  alive: number;
  violated: number;
  waiting: number;
  unobservable: number;
  unbound: number;
  parseErrors: number;
  compileErrors: number;
}

export interface LabCheck {
  checkId: string;
  shape: CheckShape;
  specName?: string;
  /** The requirements file relative to the hunt server's working directory. */
  specPath?: string;
  criterion?: string;
  /** 1-based line of the requirement in `specPath`. */
  lineNumber?: number;
  requirementText: string;
  spanName: string;
  responseSpanName?: string;
  title: string;
  threshold: ThresholdView;
  status: LabStatus;
  openViolationId?: number;
  openedAt?: number;
  headline?: TelemetryString;
  series: (number | null)[];
}

export interface SiteEventView {
  kind: 'violation-opened' | 'violation-closed' | 'fault-on' | 'fault-off' | 'fault-auto-off' | 'hunt-started';
  at: number;
  faultName?: string;
  violationId?: number;
  specName?: string;
  criterion?: string;
  checkCount?: number;
  specNames?: string[];
}

/** Time_To_Open figures of one Fault_Name (`timeToOpen` in `src/site/lab.ts`); a median is absent without samples. */
export interface TimeToOpenView {
  faultName: string;
  spec: string;
  criterion: string;
  sampleCount: number;
  medianMs?: number;
  newestSampleCount: number;
  newestMedianMs?: number;
}

export interface LabSnapshot {
  takenAt: number;
  specs: string[];
  counts: LabCounts;
  checks: LabCheck[];
  events: SiteEventView[];
  spanIndicator: { receiving: boolean; lastSpanAt?: number };
  timeToOpen: TimeToOpenView[];
  publicDemo: boolean;
}

export interface RequirementRef {
  specName?: string;
  criterion?: string;
  requirementText: string;
}

export interface RequirementLists {
  unobservable: (RequirementRef & { reason: string })[];
  unbound: (RequirementRef & { missingBindings: string[] })[];
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const optStr = (v: unknown): boolean => v === undefined || isStr(v);

function isTelemetryString(v: unknown): v is TelemetryString {
  return isStr(v) || (isObj(v) && v.truncated === true && isStr(v.value) && isNum(v.originalLength));
}

const COUNT_KEYS = [
  'requirements',
  'checks',
  'alive',
  'violated',
  'waiting',
  'unobservable',
  'unbound',
  'parseErrors',
  'compileErrors',
] as const;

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

function isCheck(v: unknown): v is LabCheck {
  return (
    isObj(v) &&
    isStr(v.checkId) &&
    (v.shape === 'latency' || v.shape === 'error-rate' || v.shape === 'sequence') &&
    optStr(v.specName) &&
    optStr(v.specPath) &&
    optStr(v.criterion) &&
    (v.lineNumber === undefined || (Number.isSafeInteger(v.lineNumber) && (v.lineNumber as number) > 0)) &&
    isStr(v.requirementText) &&
    isStr(v.spanName) &&
    optStr(v.responseSpanName) &&
    isStr(v.title) &&
    isThreshold(v.threshold) &&
    (v.status === 'alive' || v.status === 'violated' || v.status === 'waiting') &&
    (v.openViolationId === undefined || isNum(v.openViolationId)) &&
    (v.openedAt === undefined || isNum(v.openedAt)) &&
    (v.headline === undefined || isTelemetryString(v.headline)) &&
    Array.isArray(v.series) &&
    v.series.every((x) => x === null || isNum(x))
  );
}

function isEvent(v: unknown): v is SiteEventView {
  return isObj(v) && isStr(v.kind) && isNum(v.at);
}

const optNum = (v: unknown): boolean => v === undefined || isNum(v);

function isTimeToOpen(v: unknown): v is TimeToOpenView {
  return (
    isObj(v) &&
    isStr(v.faultName) &&
    isStr(v.spec) &&
    isStr(v.criterion) &&
    isNum(v.sampleCount) &&
    optNum(v.medianMs) &&
    isNum(v.newestSampleCount) &&
    optNum(v.newestMedianMs)
  );
}

export function parseLabSnapshot(body: unknown): LabSnapshot | undefined {
  if (!isObj(body)) return undefined;
  const { counts, checks, events, spanIndicator, specs } = body;
  if (!isNum(body.takenAt) || !isObj(counts) || !COUNT_KEYS.every((k) => isNum(counts[k]))) return undefined;
  if (!Array.isArray(checks) || !checks.every(isCheck)) return undefined;
  if (!Array.isArray(specs) || !specs.every(isStr)) return undefined;
  if (!isObj(spanIndicator) || typeof spanIndicator.receiving !== 'boolean') return undefined;
  if (spanIndicator.lastSpanAt !== undefined && !isNum(spanIndicator.lastSpanAt)) return undefined;
  return {
    takenAt: body.takenAt,
    specs,
    counts: counts as unknown as LabCounts,
    checks,
    events: Array.isArray(events) ? events.filter(isEvent) : [],
    spanIndicator: spanIndicator as LabSnapshot['spanIndicator'],
    timeToOpen: Array.isArray(body.timeToOpen) ? body.timeToOpen.filter(isTimeToOpen) : [],
    publicDemo: body.publicDemo === true,
  };
}

function isRef(v: unknown): v is Obj & RequirementRef {
  return isObj(v) && isStr(v.requirementText) && optStr(v.specName) && optStr(v.criterion);
}

export function parseRequirementLists(body: unknown): RequirementLists | undefined {
  if (!isObj(body) || !Array.isArray(body.unobservable) || !Array.isArray(body.unbound)) return undefined;
  const unobservable = body.unobservable.filter((u): u is RequirementLists['unobservable'][number] => isRef(u) && isStr(u.reason));
  const unbound = body.unbound.filter(
    (u): u is RequirementLists['unbound'][number] =>
      isRef(u) && Array.isArray(u.missingBindings) && u.missingBindings.every(isStr),
  );
  if (unobservable.length !== body.unobservable.length || unbound.length !== body.unbound.length) return undefined;
  return { unobservable, unbound };
}

/** The Violation_Id as a link segment, or undefined when it is not a positive integer (interface 10.5). */
export function violationIdSegment(id: number | undefined): string | undefined {
  return id !== undefined && Number.isSafeInteger(id) && id > 0 ? String(id) : undefined;
}
