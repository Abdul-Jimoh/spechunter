/** A rejected query or path parameter; the handler answers 400 naming `parameter` (4.6, 4.12, 8.5). */
export class ParamError {
  constructor(
    readonly parameter: string,
    readonly message: string,
  ) {}
}

export function isParamError(value: unknown): value is ParamError {
  return value instanceof ParamError;
}

export type ViolationStatus = 'open' | 'closed' | 'all';

const DIGITS = /^[0-9]+$/;
const CRITERION = /^[0-9]+(\.[0-9]+)*$/;
const TRACE_ID = /^[0-9a-f]{32}$/;
export const SPEC_MAX_LENGTH = 200;

/**
 * Keeps the parameters in `allowed`, each at most once. The first unknown or repeated parameter,
 * in query-string order, is the error.
 */
export function parseQuery<K extends string>(
  search: URLSearchParams,
  allowed: readonly K[],
): Partial<Record<K, string>> | ParamError {
  const known = new Set<string>(allowed);
  const result: Partial<Record<K, string>> = {};
  const seen = new Set<string>();
  for (const [name, value] of search) {
    if (!known.has(name)) return new ParamError(name, `unknown parameter ${name}`);
    if (seen.has(name)) return new ParamError(name, `${name} is given more than once`);
    seen.add(name);
    result[name as K] = value;
  }
  return result;
}

/** `limit`: decimal digits only, 1..max; `fallback` when unset. */
export function parseLimit(raw: string | undefined, max: number, fallback: number): number | ParamError {
  if (raw === undefined) return fallback;
  const n = DIGITS.test(raw) ? Number(raw) : NaN;
  if (!(n >= 1 && n <= max)) return new ParamError('limit', `limit must be an integer from 1 to ${max}`);
  return n;
}

/** `since`: Unix time in milliseconds, a safe non-negative integer in decimal digits. */
export function parseSince(raw: string | undefined): number | undefined | ParamError {
  if (raw === undefined) return undefined;
  const n = DIGITS.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(n)) {
    return new ParamError('since', 'since must be a Unix time in milliseconds, written in decimal digits');
  }
  return n;
}

/** `criterion`: dotted decimal numbers such as `6.2`. */
export function parseCriterion(raw: string | undefined): string | undefined | ParamError {
  if (raw === undefined) return undefined;
  if (!CRITERION.test(raw)) return new ParamError('criterion', 'criterion must be dotted decimal numbers such as 6.2');
  return raw;
}

/** `spec`: a Spec_Name of 1 to 200 characters (code points). */
export function parseSpec(raw: string | undefined): string | undefined | ParamError {
  if (raw === undefined) return undefined;
  const length = Array.from(raw).length;
  if (length < 1 || length > SPEC_MAX_LENGTH) {
    return new ParamError('spec', `spec must be 1 to ${SPEC_MAX_LENGTH} characters`);
  }
  return raw;
}

/** `status`: `open`, `closed` or `all`; unset means `all`. */
export function parseStatus(raw: string | undefined): ViolationStatus | ParamError {
  if (raw === undefined) return 'all';
  if (raw === 'open' || raw === 'closed' || raw === 'all') return raw;
  return new ParamError('status', 'status must be open, closed or all');
}

/** The `{id}` path segment: a positive safe integer in decimal digits. */
export function parseViolationId(raw: string): number | ParamError {
  const n = DIGITS.test(raw) ? Number(raw) : NaN;
  if (!(Number.isSafeInteger(n) && n >= 1)) return new ParamError('id', 'id must be a positive integer');
  return n;
}

/** The `{traceId}` path segment: 32 lowercase hexadecimal characters. */
export function parseTraceId(raw: string): string | ParamError {
  if (!TRACE_ID.test(raw)) return new ParamError('traceId', 'traceId must be 32 lowercase hexadecimal characters');
  return raw;
}
