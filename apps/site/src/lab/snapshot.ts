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
/** `checkState` in `src/site/lab.ts`. */
export type CheckState = 'healthy' | 'breaking' | 'broken' | 'recovering' | 'waiting';
export const CHECK_STATES: readonly CheckState[] = ['healthy', 'breaking', 'broken', 'recovering', 'waiting'];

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
  headlineWindow?: 'latest' | 'opened';
  headlineAt?: number;
  /** For an error-rate check with an Open_Violation: the failure percentage of the headline's window. */
  windowFailedPercent?: number;
  series: (number | null)[];
  state: CheckState;
  /** The fault the Fault_Map says breaks this check, with the words on its switch. */
  fault?: { name: string; switchLabel: string };
  faultOn: boolean;
  faultOnSince: number | null;
  caughtAfterMs: number | null;
  medianTimeToOpenMs: number | null;
}

export interface LabSummary {
  healthy: number;
  breaking: number;
  broken: number;
  recovering: number;
  watched: number;
}

export interface SiteEventView {
  kind: 'violation-opened' | 'violation-closed' | 'fault-on' | 'fault-off' | 'fault-auto-off' | 'hunt-started';
  at: number;
  /** A plain sentence the hunt server built from the Fault_Map and store numbers, never from telemetry. */
  text: string;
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
  summary: LabSummary;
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

export interface UnobservableGroup {
  reason: string;
  count: number;
  items: RequirementRef[];
}

export interface RequirementLists {
  unobservable: (RequirementRef & { reason: string })[];
  /** Unobservable requirements by Unobservable_Reason, largest group first. */
  unobservableGroups: UnobservableGroup[];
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

const nullableNum = (v: unknown): boolean => v === null || isNum(v);

type WireCheck = Omit<LabCheck, 'state' | 'faultOn' | 'faultOnSince' | 'caughtAfterMs' | 'medianTimeToOpenMs'> & Obj;

function isWireCheck(v: unknown): v is WireCheck {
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
    (v.headlineWindow === undefined || v.headlineWindow === 'latest' || v.headlineWindow === 'opened') &&
    (v.headlineAt === undefined || isNum(v.headlineAt)) &&
    (v.windowFailedPercent === undefined || isNum(v.windowFailedPercent)) &&
    Array.isArray(v.series) &&
    v.series.every((x) => x === null || isNum(x)) &&
    (v.state === undefined || CHECK_STATES.includes(v.state as CheckState)) &&
    (v.fault === undefined || (isObj(v.fault) && isStr(v.fault.name) && isStr(v.fault.switchLabel))) &&
    (v.faultOn === undefined || typeof v.faultOn === 'boolean') &&
    [v.faultOnSince, v.caughtAfterMs, v.medianTimeToOpenMs].every((x) => x === undefined || nullableNum(x))
  );
}

/** A server from before the fault fields gives no state; it is read from the status alone. */
const STATE_OF_STATUS: Record<LabStatus, CheckState> = { alive: 'healthy', violated: 'broken', waiting: 'waiting' };

function readCheck(v: WireCheck): LabCheck {
  const fault = v.fault as LabCheck['fault'];
  const num = (x: unknown): number | null => (isNum(x) ? x : null);
  const check: LabCheck = {
    ...(v as unknown as LabCheck),
    state: (v.state as CheckState | undefined) ?? STATE_OF_STATUS[v.status],
    faultOn: v.faultOn === true,
    faultOnSince: num(v.faultOnSince),
    caughtAfterMs: num(v.caughtAfterMs),
    medianTimeToOpenMs: num(v.medianTimeToOpenMs),
  };
  if (fault === undefined) delete check.fault;
  else check.fault = { name: fault.name, switchLabel: fault.switchLabel };
  return check;
}

const SUMMARY_KEYS = ['healthy', 'breaking', 'broken', 'recovering', 'watched'] as const;

function summaryOf(checks: readonly LabCheck[]): LabSummary {
  const count = (state: CheckState): number => checks.filter((c) => c.state === state).length;
  return {
    healthy: count('healthy'),
    breaking: count('breaking'),
    broken: count('broken'),
    recovering: count('recovering'),
    watched: checks.length,
  };
}

const EVENT_KINDS: readonly string[] = ['violation-opened', 'violation-closed', 'fault-on', 'fault-off', 'fault-auto-off', 'hunt-started'];

function isEvent(v: unknown): v is SiteEventView {
  return isObj(v) && isStr(v.kind) && EVENT_KINDS.includes(v.kind) && isNum(v.at) && isStr(v.text);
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
  if (!Array.isArray(checks) || !checks.every(isWireCheck)) return undefined;
  const read = checks.map(readCheck);
  const summary = body.summary;
  if (summary !== undefined && !(isObj(summary) && SUMMARY_KEYS.every((k) => isNum(summary[k])))) return undefined;
  if (!Array.isArray(specs) || !specs.every(isStr)) return undefined;
  if (!isObj(spanIndicator) || typeof spanIndicator.receiving !== 'boolean') return undefined;
  if (spanIndicator.lastSpanAt !== undefined && !isNum(spanIndicator.lastSpanAt)) return undefined;
  return {
    takenAt: body.takenAt,
    specs,
    counts: counts as unknown as LabCounts,
    summary: summary === undefined ? summaryOf(read) : (summary as unknown as LabSummary),
    checks: read,
    events: Array.isArray(events) ? events.filter(isEvent) : [],
    spanIndicator: spanIndicator as LabSnapshot['spanIndicator'],
    timeToOpen: Array.isArray(body.timeToOpen) ? body.timeToOpen.filter(isTimeToOpen) : [],
    publicDemo: body.publicDemo === true,
  };
}

function isRef(v: unknown): v is Obj & RequirementRef {
  return isObj(v) && isStr(v.requirementText) && optStr(v.specName) && optStr(v.criterion);
}

function groupsOf(unobservable: RequirementLists['unobservable']): UnobservableGroup[] {
  const groups = new Map<string, RequirementRef[]>();
  for (const { reason, ...ref } of unobservable) groups.set(reason, [...(groups.get(reason) ?? []), ref]);
  return [...groups]
    .map(([reason, items]) => ({ reason, count: items.length, items }))
    .sort((a, b) => b.count - a.count || (a.reason < b.reason ? -1 : a.reason > b.reason ? 1 : 0));
}

function isGroup(v: unknown): v is UnobservableGroup {
  return isObj(v) && isStr(v.reason) && isNum(v.count) && Array.isArray(v.items) && v.items.every(isRef);
}

export function parseRequirementLists(body: unknown): RequirementLists | undefined {
  if (!isObj(body) || !Array.isArray(body.unobservable) || !Array.isArray(body.unbound)) return undefined;
  const unobservable = body.unobservable.filter((u): u is RequirementLists['unobservable'][number] => isRef(u) && isStr(u.reason));
  const unbound = body.unbound.filter(
    (u): u is RequirementLists['unbound'][number] =>
      isRef(u) && Array.isArray(u.missingBindings) && u.missingBindings.every(isStr),
  );
  if (unobservable.length !== body.unobservable.length || unbound.length !== body.unbound.length) return undefined;
  const groups = body.unobservableGroups;
  if (groups !== undefined && !(Array.isArray(groups) && groups.every(isGroup))) return undefined;
  // A server from before the groups sends the flat list only.
  return { unobservable, unobservableGroups: groups === undefined ? groupsOf(unobservable) : groups, unbound };
}

/** The Violation_Id as a link segment, or undefined when it is not a positive integer (interface 10.5). */
export function violationIdSegment(id: number | undefined): string | undefined {
  return id !== undefined && Number.isSafeInteger(id) && id > 0 ? String(id) : undefined;
}
