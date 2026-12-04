import type { CheckShape, TelemetryString, ThresholdView } from '../api/types.js';
import { checkOrderKey, compareChecks, describeCheck, heldIndex, thresholdView, type ViewContext } from '../api/views.js';
import { parseReason } from '../bugfix/reason.js';
import type { CompileResult, CompiledCheck } from '../checks/types.js';
import { formatDuration } from '../evaluator/reference.js';
import { capValue } from '../evidence/guard.js';
import { displaySpecPath, specNameOf } from '../spec-name.js';
import type { EventRow, HuntReader, TimeToOpenSample, ViolationRow } from '../store/reader.js';
import type { HuntStore } from '../store/store.js';
import { FAULT_HOLD_MS } from './faults.js';
import { measurementSeries, type MeasurementSeries } from './series.js';

export const SNAPSHOT_TTL_MS = 500;
export const EVENTS_FEED_LIMIT = 20;
/** The Span_Indicator says spans are arriving when one was stored this recently. */
export const SPAN_RECENT_MS = 30_000;
/** Home's time-to-red figure uses the newest samples only (interface 15.3). */
export const NEWEST_SAMPLES = 20;
// Site_Events keep at most 1000 rows, so no fault can have more samples than this.
const ALL_SAMPLES = 1000;

/** The parts of the hunt server's Load_Summary the Lab reads. */
export type SiteLoad = {
  compiled: CompileResult;
  counts: { checks: number; unobservable: number; unbound: number; parseErrors: number; compileErrors: number };
  files: readonly string[];
};

/**
 * One Fault_Map entry: the criterion the fault breaks, the requirement's plain name (`title`) and the words on
 * the fault's switch (`switchLabel`).
 */
export type FaultMapEntry = { spec: string; criterion: string; title: string; switchLabel: string };

export type FaultMap = Readonly<Record<string, FaultMapEntry>>;

export interface LabDeps {
  reader: HuntReader;
  store: Pick<HuntStore, 'spansByNameAndEndTime'>;
  heldChecks: () => readonly CompiledCheck[];
  load: SiteLoad;
  cwd: string;
  publicDemo: boolean;
  /** The process memo of the last stored span's time; the store is asked when it is absent or empty. */
  lastSpanTime?: () => number | undefined;
  /** Fault_Name to the criterion it breaks; without it the snapshot has no Time_To_Open figures. */
  faultMap?: FaultMap;
  /** Hunt_Start; sequence triggers that started before it are left out of the Measurement_Series. */
  huntStartMs?: number;
  /**
   * The hunt's Settle_Delay. A Violation's `openedAt` is its evaluation time, `settleMs` before the wall-clock
   * time it was recorded, so Caught_After and Time_To_Open add it back.
   */
  settleMs: number;
}

// Type aliases rather than interfaces, so the snapshot passes straight to evidenceJson.

export type LabStatus = 'alive' | 'violated' | 'waiting';

export type LabCounts = {
  requirements: number;
  checks: number;
  alive: number;
  violated: number;
  waiting: number;
  unobservable: number;
  unbound: number;
  parseErrors: number;
  compileErrors: number;
};

export type LabCheck = {
  checkId: string;
  shape: CheckShape;
  specName?: string;
  specPath?: string;
  criterion?: string;
  lineNumber?: number;
  requirementText: string;
  spanName: string;
  responseSpanName?: string;
  /** The Fault_Map title of the requirement when a fault breaks it, else the Check_Title. */
  title: string;
  threshold: ThresholdView;
  status: LabStatus;
  state: CheckState;
  openViolationId?: number;
  openedAt?: number;
  headline?: TelemetryString;
  /** The window the headline describes and its Evaluation_Time, beside `headline`. */
  headlineWindow?: HeadlineWindow;
  headlineAt?: number;
  /**
   * For an error-rate check with an Open_Violation, the failure percentage of the headline's window, so the card's
   * latest figure and its headline come from the same window (interface 4.22).
   */
  windowFailedPercent?: number;
  series: MeasurementSeries;
  /** The fault the Fault_Map says breaks this check. */
  fault?: { name: string; switchLabel: string };
  faultOn: boolean;
  /** When the fault was switched on, while it is on. */
  faultOnSince: number | null;
  /**
   * The wall-clock time the open Violation was recorded less the time of the fault-on before it, when the
   * Violation's evaluation time fell while the fault was on.
   */
  caughtAfterMs: number | null;
  medianTimeToOpenMs: number | null;
};

/**
 * What the Lab shows for a check: broken while a Violation is open, recovering once its fault is off and the
 * Violation is still open, breaking while its fault is on and nothing is open yet, healthy once it has passed,
 * and waiting before any result.
 */
export type CheckState = 'healthy' | 'breaking' | 'broken' | 'recovering' | 'waiting';

export type LabSummary = { healthy: number; breaking: number; broken: number; recovering: number; watched: number };

export type SiteEventView = {
  kind: EventRow['kind'];
  at: number;
  /** A plain sentence built from the Fault_Map and store numbers, never from telemetry. */
  text: string;
  faultName?: string;
  violationId?: number;
  checkId?: string;
  specName?: string;
  criterion?: string;
  checkCount?: number;
  specNames?: string[];
};

export type TimeToOpenView = {
  faultName: string;
  spec: string;
  criterion: string;
  sampleCount: number;
  medianMs?: number;
  newestSampleCount: number;
  newestMedianMs?: number;
};

export type LabSnapshot = {
  takenAt: number;
  specs: string[];
  counts: LabCounts;
  summary: LabSummary;
  checks: LabCheck[];
  events: SiteEventView[];
  spanIndicator: { receiving: boolean; lastSpanAt?: number };
  timeToOpen: TimeToOpenView[];
  publicDemo: boolean;
};

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * The Measurement_Headline of a Violation: its measurement read back from the reason, or the reason itself,
 * capped as a Telemetry_Value, when the reason is not in the evaluator's format or the check is unknown.
 */
export function measurementHeadline(reason: string, check: CompiledCheck | undefined): TelemetryString {
  if (check === undefined) return capValue(reason);
  const parsed = parseReason(reason, check.type);
  // Span names here come from the binding file, not from telemetry.
  switch (parsed.shape) {
    case 'error-rate': {
      if (check.type !== 'error-rate') break;
      return (
        `${parsed.errorCount} of ${plural(parsed.total, `${check.spanBinding.spanName} call`, `${check.spanBinding.spanName} calls`)} ` +
        `failed in ${formatDuration(parsed.windowMs)}`
      );
    }
    case 'latency': {
      if (check.type !== 'latency') break;
      const limit = thresholdView(check) as Extract<ThresholdView, { shape: 'latency' }>;
      return (
        `${plural(parsed.slowCount, `${check.spanBinding.spanName} call`, `${check.spanBinding.spanName} calls`)} ` +
        `over ${formatDuration(limit.maxMs)}, slowest ${formatDuration(parsed.slowestMs)}`
      );
    }
    case 'sequence': {
      if (check.type !== 'sequence') break;
      return (
        `${plural(parsed.unansweredCount, `${check.triggerEvent.spanName} span`, `${check.triggerEvent.spanName} spans`)} ` +
        `had no ${check.responseEvent.spanName} within ${formatDuration(parsed.windowMs)}`
      );
    }
    case 'unknown':
      break;
  }
  return capValue(reason);
}

/**
 * Which window a Measurement_Headline describes: `latest` is the Latest_Window of an Open_Violation that failed
 * again after opening, `opened` the window of the opening evaluation. `at` is that window's Evaluation_Time.
 */
export type HeadlineWindow = 'latest' | 'opened';

export type HeadlineSource = { reason: string; window: HeadlineWindow; at: number };

/** The reason a Violation's Measurement_Headline reads: the Latest_Window while it is open, else the opening one. */
export function headlineSource(row: Pick<ViolationRow, 'reason' | 'openedAt' | 'closedAt' | 'latestReason' | 'latestAt'>): HeadlineSource {
  if (row.closedAt === undefined && row.latestReason !== undefined && row.latestAt !== undefined) {
    return { reason: row.latestReason, window: 'latest', at: row.latestAt };
  }
  return { reason: row.reason, window: 'opened', at: row.openedAt };
}

/**
 * The Site_Views fields beside a Violation's Measurement_Headline: the window it describes, that window's time and,
 * for the Latest_Window, its reason as a Telemetry_Value.
 */
export function headlineFields(
  row: Pick<ViolationRow, 'reason' | 'openedAt' | 'closedAt' | 'latestReason' | 'latestAt'>,
  check: CompiledCheck | undefined,
): { headline: TelemetryString; headlineWindow: HeadlineWindow; headlineAt: number; latestReason?: TelemetryString } {
  const source = headlineSource(row);
  return {
    headline: measurementHeadline(source.reason, check),
    headlineWindow: source.window,
    headlineAt: source.at,
    ...(source.window === 'latest' && { latestReason: capValue(source.reason) }),
  };
}

/**
 * The Check_Title: shape, bound span name and threshold, never hand-written. The latency and sequence threshold
 * texts are the requirement's own "within ..." phrase.
 */
export function checkTitle(check: CompiledCheck): string {
  const t = thresholdView(check);
  switch (check.type) {
    case 'latency':
      return `${check.spanBinding.spanName} ${t.text}`;
    case 'error-rate':
      return `${check.spanBinding.spanName} failures ${t.text}`;
    case 'sequence':
      return `${check.triggerEvent.spanName} then ${check.responseEvent.spanName} ${t.text}`;
  }
}

export function median(values: readonly number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function checkState(check: Pick<LabCheck, 'status' | 'fault' | 'faultOn'>): CheckState {
  if (check.status === 'violated') return check.fault !== undefined && !check.faultOn ? 'recovering' : 'broken';
  if (check.faultOn) return 'breaking';
  return check.status === 'alive' ? 'healthy' : 'waiting';
}

export function labSummary(checks: readonly Pick<LabCheck, 'state'>[]): LabSummary {
  const count = (state: CheckState): number => checks.filter((c) => c.state === state).length;
  return {
    healthy: count('healthy'),
    breaking: count('breaking'),
    broken: count('broken'),
    recovering: count('recovering'),
    watched: checks.length,
  };
}

/**
 * The Caught_After of the open Violation: only when its evaluation time `openedAt` fell after the fault-on and
 * before the fault went off. It is measured to the wall-clock time the Violation was recorded, `openedAt` plus
 * the Settle_Delay.
 */
export function caughtAfterMs(
  openedAt: number | undefined,
  period: { onAt: number; offAt?: number } | undefined,
  settleMs: number,
): number | null {
  if (openedAt === undefined || period === undefined) return null;
  if (openedAt <= period.onAt || (period.offAt !== undefined && openedAt >= period.offAt)) return null;
  return openedAt + settleMs - period.onAt;
}

function seconds(ms: number): string {
  return ms < 1000 ? 'under 1 s' : `${Math.round(ms / 1000)} s`;
}

/** The Events_Feed sentences; names come from the Fault_Map or the Check_Title, numbers from the store. */
export const EVENT_TEXT = {
  faultOn: (switchLabel: string): string => `"${switchLabel}" was switched on from the site`,
  faultOff: (switchLabel: string): string => `"${switchLabel}" was switched off`,
  faultAutoOff: (switchLabel: string, holdMs: number): string =>
    `"${switchLabel}" was switched off automatically after ${formatDuration(holdMs)}`,
  violationOpened: (title: string, caughtMs: number | undefined): string =>
    `SpecHunter caught ${title} breaking${caughtMs === undefined ? '' : ` (${seconds(caughtMs)})`}`,
  violationClosed: (title: string): string => `${title} recovered`,
  huntStarted: (checkCount: number): string =>
    `SpecHunter started watching ${plural(checkCount, 'requirement', 'requirements')}`,
};

type FaultOf = { name: string; entry: FaultMapEntry };

function faultOf(check: CompiledCheck, faultMap: FaultMap | undefined): FaultOf | undefined {
  if (faultMap === undefined) return undefined;
  const key = checkOrderKey(check);
  const found = Object.entries(faultMap).find(([, e]) => e.spec === key.specName && e.criterion === key.criterion);
  return found === undefined ? undefined : { name: found[0], entry: found[1] };
}

function titleOf(check: CompiledCheck, faultMap: FaultMap | undefined): string {
  return faultOf(check, faultMap)?.entry.title ?? checkTitle(check);
}

/** Time_To_Open samples of one fault for one check, newest first, read once per snapshot. */
type Samples = (faultName: string, checkId: string) => TimeToOpenSample[];

function sampleMemo(reader: HuntReader, settleMs: number): Samples {
  const memo = new Map<string, TimeToOpenSample[]>();
  return (faultName, checkId) => {
    const key = `${faultName}\u0000${checkId}`;
    let samples = memo.get(key);
    if (samples === undefined) {
      samples = reader.timeToOpenSamples(faultName, checkId, ALL_SAMPLES, settleMs);
      memo.set(key, samples);
    }
    return samples;
  };
}

function openFields(
  open: ViolationRow,
  check: CompiledCheck,
): Pick<LabCheck, 'openedAt' | 'headline' | 'headlineWindow' | 'headlineAt' | 'windowFailedPercent'> {
  const source = headlineSource(open);
  const parsed = check.type === 'error-rate' ? parseReason(source.reason, 'error-rate') : undefined;
  return {
    openedAt: open.openedAt,
    headline: measurementHeadline(source.reason, check),
    headlineWindow: source.window,
    headlineAt: source.at,
    ...(parsed?.shape === 'error-rate' && { windowFailedPercent: parsed.percentage }),
  };
}

function labCheck(check: CompiledCheck, deps: LabDeps, now: number, samples: Samples): LabCheck {
  const { filePath, criterionNumber, lineNumber, requirementText } = check.metadata;
  const specName = filePath === undefined ? undefined : specNameOf(filePath);
  const openId = deps.reader.openViolationId(check.id);
  const latest = deps.reader.latestResult(check.id);
  const open = openId === undefined ? undefined : deps.reader.violation(openId);
  // The runner opens a Violation on every failing result, so a latest `violation` always has one open; a
  // check with neither a pass nor an Open_Violation is still waiting.
  const status: LabStatus = openId !== undefined ? 'violated' : latest?.status === 'pass' ? 'alive' : 'waiting';
  // The Fault_Proxy is the only way the site turns a fault on or off, so its Site_Events give the fault state.
  const fault = faultOf(check, deps.faultMap);
  const period = fault === undefined ? undefined : deps.reader.latestFaultPeriod(fault.name);
  const faultOn = period !== undefined && period.offAt === undefined;
  const medianMs = fault === undefined ? undefined : median(samples(fault.name, check.id).map((s) => s.ms));
  const faultView = fault === undefined ? undefined : { name: fault.name, switchLabel: fault.entry.switchLabel };
  const state = checkState({ status, faultOn, ...(faultView !== undefined && { fault: faultView }) });
  return {
    checkId: check.id,
    shape: check.type,
    ...(specName !== undefined && { specName }),
    ...(filePath !== undefined && { specPath: displaySpecPath(filePath, deps.cwd) }),
    ...(criterionNumber !== undefined && { criterion: criterionNumber }),
    ...(lineNumber !== undefined && { lineNumber }),
    requirementText,
    spanName: check.type === 'sequence' ? check.triggerEvent.spanName : check.spanBinding.spanName,
    ...(check.type === 'sequence' && { responseSpanName: check.responseEvent.spanName }),
    title: fault?.entry.title ?? checkTitle(check),
    threshold: thresholdView(check),
    status,
    state,
    ...(openId !== undefined && { openViolationId: openId }),
    ...(open !== undefined && openFields(open, check)),
    series: measurementSeries(check, deps.store, now, deps.huntStartMs),
    ...(faultView !== undefined && { fault: faultView }),
    faultOn,
    faultOnSince: faultOn ? period.onAt : null,
    caughtAfterMs: caughtAfterMs(open?.openedAt, period, deps.settleMs),
    medianTimeToOpenMs: medianMs ?? null,
  };
}

function eventText(row: EventRow, check: CompiledCheck | undefined, faultMap: FaultMap | undefined, samples: Samples): string {
  const label = (name: string): string => faultMap?.[name]?.switchLabel ?? name;
  switch (row.kind) {
    case 'fault-on':
      return EVENT_TEXT.faultOn(label(row.data.faultName));
    case 'fault-off':
      return EVENT_TEXT.faultOff(label(row.data.faultName));
    case 'fault-auto-off':
      return EVENT_TEXT.faultAutoOff(label(row.data.faultName), FAULT_HOLD_MS);
    case 'hunt-started':
      return EVENT_TEXT.huntStarted(row.data.checkCount);
    case 'violation-opened':
    case 'violation-closed': {
      const title = check === undefined ? 'a requirement' : titleOf(check, faultMap);
      if (row.kind === 'violation-closed') return EVENT_TEXT.violationClosed(title);
      const fault = check === undefined ? undefined : faultOf(check, faultMap);
      const sample =
        fault === undefined ? undefined : samples(fault.name, row.checkId).find((s) => s.violationId === row.violationId);
      return EVENT_TEXT.violationOpened(title, sample?.ms);
    }
  }
}

function eventView(row: EventRow, ctx: ViewContext, faultMap: FaultMap | undefined, samples: Samples): SiteEventView {
  switch (row.kind) {
    case 'violation-opened':
    case 'violation-closed': {
      const described = describeCheck(row.checkId, ctx);
      const key = described === undefined ? undefined : checkOrderKey(described.check);
      return {
        kind: row.kind,
        at: row.at,
        text: eventText(row, described?.check, faultMap, samples),
        violationId: row.violationId,
        checkId: row.checkId,
        ...(key?.specName !== undefined && { specName: key.specName }),
        ...(key?.criterion !== undefined && { criterion: key.criterion }),
      };
    }
    case 'hunt-started':
      return {
        kind: row.kind,
        at: row.at,
        text: eventText(row, undefined, faultMap, samples),
        checkCount: row.data.checkCount,
        specNames: row.data.specNames,
      };
    default:
      return { kind: row.kind, at: row.at, text: eventText(row, undefined, faultMap, samples), faultName: row.data.faultName };
  }
}

function timeToOpen(deps: LabDeps, checks: readonly CompiledCheck[], samplesOf: Samples): TimeToOpenView[] {
  if (deps.faultMap === undefined) return [];
  return Object.entries(deps.faultMap).map(([faultName, { spec, criterion }]) => {
    const check = checks.find((c) => {
      const key = checkOrderKey(c);
      return key.specName === spec && key.criterion === criterion;
    });
    const samples = check === undefined ? [] : samplesOf(faultName, check.id);
    // Samples come newest first.
    const all = median(samples.map((s) => s.ms));
    const newest = samples.slice(0, NEWEST_SAMPLES);
    const newestMedian = median(newest.map((s) => s.ms));
    return {
      faultName,
      spec,
      criterion,
      sampleCount: samples.length,
      ...(all !== undefined && { medianMs: all }),
      newestSampleCount: newest.length,
      ...(newestMedian !== undefined && { newestMedianMs: newestMedian }),
    };
  });
}

/** Distinct requirements among the checks: one requirement may compile into several checks. */
function requirementsWithChecks(checks: readonly CompiledCheck[]): number {
  return new Set(checks.map((c) => `${c.metadata.filePath ?? ''}\u0000${c.metadata.requirementId}`)).size;
}

export function buildLabSnapshot(deps: LabDeps, now: number): LabSnapshot {
  const held = deps.heldChecks();
  const ordered = [...held].sort((a, b) => compareChecks(checkOrderKey(a), checkOrderKey(b)));
  const samples = sampleMemo(deps.reader, deps.settleMs);
  const checks = ordered.map((check) => labCheck(check, deps, now, samples));
  const ctx: ViewContext = { reader: deps.reader, held: heldIndex(held), cwd: deps.cwd };
  const { counts } = deps.load;
  const statusCount = (s: LabStatus): number => checks.filter((c) => c.status === s).length;
  const specs = [...new Set(deps.load.files.map(specNameOf).filter((n): n is string => n !== undefined))].sort();
  const lastSpanAt = deps.lastSpanTime?.() ?? deps.reader.lastSpanTime();
  return {
    takenAt: now,
    specs,
    counts: {
      requirements:
        requirementsWithChecks(held) + counts.unobservable + counts.unbound + counts.parseErrors + counts.compileErrors,
      checks: held.length,
      alive: statusCount('alive'),
      violated: statusCount('violated'),
      waiting: statusCount('waiting'),
      unobservable: counts.unobservable,
      unbound: counts.unbound,
      parseErrors: counts.parseErrors,
      compileErrors: counts.compileErrors,
    },
    summary: labSummary(checks),
    checks,
    events: deps.reader.recentEvents(EVENTS_FEED_LIMIT).map((row) => eventView(row, ctx, deps.faultMap, samples)),
    spanIndicator:
      lastSpanAt === undefined
        ? { receiving: false }
        : { receiving: now - lastSpanAt <= SPAN_RECENT_MS, lastSpanAt },
    timeToOpen: timeToOpen(deps, held, samples),
    publicDemo: deps.publicDemo,
  };
}

/**
 * One Lab_Snapshot shared by every client for up to the Snapshot_TTL (interface 3.10). A build that throws
 * is not kept, so the next request tries again.
 */
export function cachedLabSnapshot(
  deps: LabDeps,
  now: () => number = Date.now,
  ttlMs: number = SNAPSHOT_TTL_MS,
): () => LabSnapshot {
  let cached: LabSnapshot | undefined;
  return () => {
    const t = now();
    if (cached !== undefined && t >= cached.takenAt && t - cached.takenAt < ttlMs) return cached;
    cached = buildLabSnapshot(deps, t);
    return cached;
  };
}
