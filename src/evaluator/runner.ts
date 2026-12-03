import type { CompiledCheck } from '../checks/types.js';
import type { Logger } from '../logger.js';
import type { HuntStore, ViolationRecord } from '../store/store.js';
import { evaluate } from './reference.js';
import { nextViolationAction, type OpenViolationView } from './violations.js';
import { affectedChecks, boundSpanNames, effectiveRetentionMs, selectWindowSpans, windowRange } from './window.js';

export interface RunnerTimers {
  setInterval: typeof setInterval;
  clearInterval: typeof clearInterval;
}

export interface RunnerOptions {
  store: HuntStore;
  now?: () => number;
  settleMs?: number;
  lookbackMs?: number;
  tickIntervalMs?: number;
  retentionMs?: number;
  pruneIntervalMs?: number;
  schedule?: (fn: () => void) => void;
  timers?: RunnerTimers;
  log?: Logger;
  /** Hunt_Start: sequence triggers that started earlier are not judged (telemetry-hunt 7.14). Unset judges all. */
  huntStartMs?: number;
  /** Called after the transaction that opened a Violation; a throw is logged and evaluation goes on. */
  onViolationOpened?: (violationId: number) => void;
}

export interface HuntRunner {
  setChecks(checks: CompiledCheck[]): void;
  spansStored(spanNames: ReadonlySet<string>): void;
  evaluateNow(checkId: string): void;
  start(): void;
  stop(): void;
}

export const DEFAULT_SETTLE_MS = 10_000;
export const DEFAULT_LOOKBACK_MS = 300_000;
export const DEFAULT_TICK_INTERVAL_MS = 10_000;
export const DEFAULT_RETENTION_MS = 86_400_000;
export const DEFAULT_PRUNE_INTERVAL_MS = 600_000;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function openView(record: ViolationRecord): OpenViolationView & { id: number } {
  return {
    id: record.id,
    evidenceTraceIds: new Set(record.evidenceTraceIds),
    evidenceSpanKeys: new Set(record.evidenceSpanKeys.map((k) => `${k.traceId}/${k.spanId}`)),
  };
}

export function createRunner(options: RunnerOptions): HuntRunner {
  const store = options.store;
  const now = options.now ?? Date.now;
  const settleMs = options.settleMs ?? DEFAULT_SETTLE_MS;
  const lookbackMs = options.lookbackMs ?? DEFAULT_LOOKBACK_MS;
  const tickIntervalMs = options.tickIntervalMs ?? DEFAULT_TICK_INTERVAL_MS;
  const retentionMs = options.retentionMs ?? DEFAULT_RETENTION_MS;
  const pruneIntervalMs = options.pruneIntervalMs ?? DEFAULT_PRUNE_INTERVAL_MS;
  const schedule = options.schedule ?? ((fn: () => void) => void setImmediate(fn));
  const timers: RunnerTimers = options.timers ?? { setInterval, clearInterval };
  const log = options.log ?? console;
  const huntStartMs = options.huntStartMs ?? -Infinity;

  let checks: CompiledCheck[] = [];
  let byId = new Map<string, CompiledCheck>();
  let dirty = new Set<string>();
  let drainScheduled = false;
  // A drain scheduled before stop() must not run queued work afterwards.
  let generation = 0;
  let tickTimer: ReturnType<typeof setInterval> | undefined;
  let pruneTimer: ReturnType<typeof setInterval> | undefined;

  function evaluateCheck(check: CompiledCheck): void {
    let openedViolationId: number | undefined;
    try {
      const t = now() - settleMs;
      // The evaluator counts only spans matching a binding, so reading only the bound names changes no result.
      const loaded = store.spansByNameAndEndTime(boundSpanNames(check), windowRange(check, t, lookbackMs));
      const traces = selectWindowSpans(check, t, lookbackMs, loaded, huntStartMs);
      const result = evaluate({ check, traces });
      const open = store.openViolation(check.id);
      const action = nextViolationAction(open === undefined ? undefined : openView(open), result);
      openedViolationId = store.applyEvaluation(check.id, t, result.status, action).openedViolationId;
    } catch (error) {
      log.error(`check ${check.id}: ${errorMessage(error)}`);
    }
    if (openedViolationId === undefined || options.onViolationOpened === undefined) return;
    try {
      options.onViolationOpened(openedViolationId);
    } catch (error) {
      log.error(`check ${check.id}: violation ${openedViolationId} opened callback: ${errorMessage(error)}`);
    }
  }

  function drain(): void {
    drainScheduled = false;
    const snapshot = dirty;
    dirty = new Set();
    for (const id of snapshot) {
      const check = byId.get(id);
      if (check !== undefined) evaluateCheck(check);
    }
  }

  function markDirty(ids: Iterable<string>): void {
    for (const id of ids) dirty.add(id);
    if (drainScheduled || dirty.size === 0) return;
    drainScheduled = true;
    const scheduledIn = generation;
    schedule(() => {
      if (scheduledIn === generation) drain();
    });
  }

  function prune(): void {
    try {
      const retention = effectiveRetentionMs(retentionMs, settleMs, lookbackMs, checks);
      const counts = store.prune(now(), retention);
      const vacuum = counts.vacuum === 'full' ? '; switched the file to incremental auto-vacuum' : '';
      log.info(`pruned ${counts.spans} spans and ${counts.results} check results${vacuum}`);
    } catch (error) {
      log.error(`prune: ${errorMessage(error)}`);
    }
  }

  return {
    setChecks(next) {
      checks = [...next];
      byId = new Map(checks.map((check) => [check.id, check]));
      store.saveChecks(checks);
    },
    spansStored(spanNames) {
      markDirty(affectedChecks(checks, spanNames).map((check) => check.id));
    },
    evaluateNow(checkId) {
      const check = byId.get(checkId);
      if (check !== undefined) evaluateCheck(check);
    },
    start() {
      if (tickTimer !== undefined) return;
      tickTimer = timers.setInterval(() => markDirty(byId.keys()), tickIntervalMs);
      pruneTimer = timers.setInterval(prune, pruneIntervalMs);
    },
    stop() {
      if (tickTimer !== undefined) timers.clearInterval(tickTimer);
      if (pruneTimer !== undefined) timers.clearInterval(pruneTimer);
      tickTimer = undefined;
      pruneTimer = undefined;
      generation += 1;
      dirty = new Set();
      drainScheduled = false;
    },
  };
}
