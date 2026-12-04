import type { CheckShape } from '../api/types.js';

export type ParsedReason =
  | { shape: 'latency'; slowCount: number; slowestMs: number }
  | { shape: 'error-rate'; errorCount: number; total: number; percentage: number; windowMs: number }
  | { shape: 'sequence'; unansweredCount: number; windowMs: number }
  | { shape: 'unknown' };

// The number forms String(number) can print: span times, thresholds and windows may be fractional,
// and very large or small values print with an exponent.
const NUM = String.raw`-?\d+(?:\.\d+)?(?:e[+-]\d+)?`;
// formatDuration's two forms, `<n> ms` and `<n> s`.
const DURATION = String.raw`(${NUM}) (ms|s)`;

// The quoted span names come from the bindings and may hold any character, quotes included. The
// greedy `.*` takes the last possible quote, which is the real closing one because the fixed text
// after each name has no quote in it. The regexes mirror the reason formats of
// src/evaluator/reference.ts; test/bugfix/reason.test.ts pins them to evaluate() output.
const LATENCY = new RegExp(String.raw`^(\d+) ".*" span\(s\) exceeded ${DURATION}; slowest took ${DURATION}$`, 's');
// formatInstant's forms: ISO 8601 UTC, or the plain number outside Date's range. Reasons stored before the ISO
// form print span ends as Unix ms, which the number form also reads.
const INSTANT = String.raw`(?:[+-]?\d{4,6}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z|${NUM})`;
const ERROR_RATE = new RegExp(
  String.raw`^(\d+) of (\d+) ".*" spans failed \((${NUM})%\) in a ${DURATION} window ` +
    String.raw`covering span ends ${INSTANT} to ${INSTANT}, above the ${NUM}% ceiling$`,
  's',
);
const SEQUENCE = new RegExp(
  String.raw`^(\d+) ".*" span\(s\) had no ".*" span within ${DURATION}(?: in the same trace| sharing .+)$`,
  's',
);
// The correlation attribute follows the window and may hold any text, so a key such as
// `k" span within 7 ms sharing z` lets the same reason split two ways with different windows.
// Every split is tried, and the window is read only when they all agree.
const SEQUENCE_WINDOW_MARK = '" span within ';
const SEQUENCE_HEAD = /^\d+ ".*" span\(s\) had no ".*$/s;
const SEQUENCE_TAIL = new RegExp(
  String.raw`^" span within ${DURATION}(?: in the same trace| sharing .+)$`,
  's',
);

const UNKNOWN: ParsedReason = { shape: 'unknown' };

/**
 * Reads the measurement back out of a Violation's reason. The Hunt_Store keeps no structured
 * measurement, so this is the only source; any text that does not match the evaluator's format for
 * the check's shape gives `unknown`.
 */
export function parseReason(reason: string, shape: CheckShape): ParsedReason {
  switch (shape) {
    case 'latency': {
      const m = LATENCY.exec(reason);
      if (m === null) return UNKNOWN;
      return finite({
        shape,
        slowCount: Number(m[1]),
        slowestMs: toMs(m[4], m[5]),
      });
    }
    case 'error-rate': {
      const m = ERROR_RATE.exec(reason);
      if (m === null) return UNKNOWN;
      return finite({
        shape,
        errorCount: Number(m[1]),
        total: Number(m[2]),
        percentage: Number(m[3]),
        windowMs: toMs(m[4], m[5]),
      });
    }
    case 'sequence': {
      const m = SEQUENCE.exec(reason);
      if (m === null) return UNKNOWN;
      const windowMs = sequenceWindow(reason);
      if (windowMs === undefined) return UNKNOWN;
      return finite({ shape, unansweredCount: Number(m[1]), windowMs });
    }
    default:
      return UNKNOWN;
  }
}

/** The window of a sequence reason, or undefined when the possible splits disagree. */
function sequenceWindow(reason: string): number | undefined {
  const windows = new Set<number>();
  for (let i = reason.indexOf(SEQUENCE_WINDOW_MARK); i !== -1; i = reason.indexOf(SEQUENCE_WINDOW_MARK, i + 1)) {
    const tail = SEQUENCE_TAIL.exec(reason.slice(i));
    if (tail !== null && SEQUENCE_HEAD.test(reason.slice(0, i))) windows.add(toMs(tail[1], tail[2]));
  }
  return windows.size === 1 ? [...windows][0] : undefined;
}

// The groups are always set when their regex matched; the Site's stricter tsconfig types them as possibly undefined.
function toMs(value: string | undefined, unit: string | undefined): number {
  const n = Number(value);
  // formatDuration prints seconds to at most three decimals, so the product is a whole number of
  // milliseconds; rounding removes the float noise of e.g. 1.005 * 1000.
  return unit === 's' ? Math.round(n * 1000) : n;
}

function finite(parsed: Exclude<ParsedReason, { shape: 'unknown' }>): ParsedReason {
  const values = Object.values(parsed).filter((v): v is number => typeof v === 'number');
  return values.every(Number.isFinite) ? parsed : UNKNOWN;
}
