import type { CheckShape, TelemetryString, ThresholdView } from '../api/types.js';
import { checkOrderKey, compareChecks, describeCheck, heldIndex, thresholdView, type ViewContext } from '../api/views.js';
import { parseReason } from '../bugfix/reason.js';
import type { CompileResult, CompiledCheck } from '../checks/types.js';
import { formatDuration } from '../evaluator/reference.js';
import { capValue } from '../evidence/guard.js';
import { displaySpecPath, specNameOf } from '../spec-name.js';
import type { EventRow, HuntReader } from '../store/reader.js';
import type { HuntStore } from '../store/store.js';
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
  store: Pick<HuntStore, 'spansByEndTime'>;
  heldChecks: () => readonly CompiledCheck[];
  load: SiteLoad;
  cwd: string;
  publicDemo: boolean;
  /** The process memo of the last stored span's time; the store is asked when it is absent or empty. */
  lastSpanTime?: () => number | undefined;
  /** Fault_Name to the criterion it breaks; without it the snapshot has no Time_To_Open figures. */
  faultMap?: FaultMap;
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
  title: string;
  threshold: ThresholdView;
  status: LabStatus;
  openViolationId?: number;
  openedAt?: number;
  headline?: TelemetryString;
  series: MeasurementSeries;
};

export type SiteEventView = {
  kind: EventRow['kind'];
  at: number;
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

/** The Check_Title: shape, bound span name and threshold, never hand-written. */
export function checkTitle(check: CompiledCheck): string {
  const t = thresholdView(check);
  switch (check.type) {
    case 'latency':
      return `${check.spanBinding.spanName} within ${t.text}`;
    case 'error-rate':
      return `${check.spanBinding.spanName} failures ${t.text}`;
    case 'sequence':
      return `${check.triggerEvent.spanName} then ${check.responseEvent.spanName} within ${t.text}`;
  }
}

export function median(values: readonly number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function labCheck(check: CompiledCheck, deps: LabDeps, now: number): LabCheck {
  const { filePath, criterionNumber, lineNumber, requirementText } = check.metadata;
  const specName = filePath === undefined ? undefined : specNameOf(filePath);
  const openId = deps.reader.openViolationId(check.id);
  const latest = deps.reader.latestResult(check.id);
  const open = openId === undefined ? undefined : deps.reader.violation(openId);
  // The runner opens a Violation on every failing result, so a latest `violation` always has one open; a
  // check with neither a pass nor an Open_Violation is still waiting.
  const status: LabStatus = openId !== undefined ? 'violated' : latest?.status === 'pass' ? 'alive' : 'waiting';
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
    title: checkTitle(check),
    threshold: thresholdView(check),
    status,
    ...(openId !== undefined && { openViolationId: openId }),
    ...(open !== undefined && { openedAt: open.openedAt, headline: measurementHeadline(open.reason, check) }),
    series: measurementSeries(check, deps.store, now),
  };
}

function eventView(row: EventRow, ctx: ViewContext): SiteEventView {
  switch (row.kind) {
    case 'violation-opened':
    case 'violation-closed': {
      const described = describeCheck(row.checkId, ctx);
      const key = described === undefined ? undefined : checkOrderKey(described.check);
      return {
        kind: row.kind,
        at: row.at,
        violationId: row.violationId,
        checkId: row.checkId,
        ...(key?.specName !== undefined && { specName: key.specName }),
        ...(key?.criterion !== undefined && { criterion: key.criterion }),
      };
    }
    case 'hunt-started':
      return { kind: row.kind, at: row.at, checkCount: row.data.checkCount, specNames: row.data.specNames };
    default:
      return { kind: row.kind, at: row.at, faultName: row.data.faultName };
  }
}

function timeToOpen(deps: LabDeps, checks: readonly CompiledCheck[]): TimeToOpenView[] {
  if (deps.faultMap === undefined) return [];
  return Object.entries(deps.faultMap).map(([faultName, { spec, criterion }]) => {
    const check = checks.find((c) => {
      const key = checkOrderKey(c);
      return key.specName === spec && key.criterion === criterion;
    });
    const samples = check === undefined ? [] : deps.reader.timeToOpenSamples(faultName, check.id, ALL_SAMPLES);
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
  const checks = ordered.map((check) => labCheck(check, deps, now));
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
    checks,
    events: deps.reader.recentEvents(EVENTS_FEED_LIMIT).map((row) => eventView(row, ctx)),
    spanIndicator:
      lastSpanAt === undefined
        ? { receiving: false }
        : { receiving: now - lastSpanAt <= SPAN_RECENT_MS, lastSpanAt },
    timeToOpen: timeToOpen(deps, held),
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
