import type { ViolationStatus } from './query.js';

/** The decoded Cursor of a Paged_Endpoint (design.md section 8). */
export type CursorBody =
  | {
      v: 1;
      e: 'checks';
      f: ChecksFilters;
      k: { spec: string | null; crit: string | null; id: string };
    }
  | {
      v: 1;
      e: 'violations';
      f: { status: ViolationStatus; since?: number; spec?: string; criterion?: string };
      s: { maxId: number; closeSeq: number };
      k: { openedAt: number; id: number };
    }
  | { v: 1; e: 'trace'; t: string; k: { startTime: number; spanId: string } };

export type CursorEndpoint = CursorBody['e'];

export interface ChecksFilters {
  spec?: string;
  criterion?: string;
}

/** The request's violation filters; an unset `status` counts as `all`. */
export interface ViolationsFilters {
  status?: ViolationStatus;
  since?: number;
  spec?: string;
  criterion?: string;
}

export const CURSOR_MAX_LENGTH = 2048;

const BASE64URL = /^[A-Za-z0-9_-]*$/;
const TRACE_ID = /^[0-9a-f]{32}$/;
const SPAN_ID = /^[0-9a-f]{16}$/;

export function encodeCursor(body: CursorBody): string {
  return Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
}

export function decodeCursor(raw: string): CursorBody | 'malformed' {
  if (raw.length === 0 || raw.length > CURSOR_MAX_LENGTH || !BASE64URL.test(raw)) return 'malformed';
  const bytes = Buffer.from(raw, 'base64url');
  // Buffer's decoder ignores stray trailing bits; only the canonical encoding is accepted.
  if (bytes.toString('base64url') !== raw) return 'malformed';
  let text: string;
  let parsed: unknown;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    parsed = JSON.parse(text);
  } catch {
    return 'malformed';
  }
  return isCursorBody(parsed) ? parsed : 'malformed';
}

/**
 * True when a well-formed cursor belongs to this endpoint, these filter values (after defaults)
 * and this traceId; otherwise it is a Foreign_Cursor.
 */
export function cursorMatches(
  body: CursorBody,
  endpoint: CursorEndpoint,
  filters: ChecksFilters | ViolationsFilters = {},
  traceId?: string,
): boolean {
  if (body.e !== endpoint) return false;
  switch (body.e) {
    case 'checks': {
      const f = filters as ChecksFilters;
      return body.f.spec === f.spec && body.f.criterion === f.criterion;
    }
    case 'violations': {
      const f = filters as ViolationsFilters;
      return (
        body.f.status === (f.status ?? 'all') &&
        body.f.since === f.since &&
        body.f.spec === f.spec &&
        body.f.criterion === f.criterion
      );
    }
    case 'trace':
      return body.t === traceId;
  }
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Exactly the `required` keys, plus any of `optional`, and nothing else. */
function hasKeys(value: Json, required: readonly string[], optional: readonly string[] = []): boolean {
  const keys = Object.keys(value);
  if (!required.every((k) => Object.hasOwn(value, k))) return false;
  return keys.every((k) => required.includes(k) || optional.includes(k));
}

const isString = (v: unknown): v is string => typeof v === 'string';
const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isSafeInt = (v: unknown): v is number => Number.isSafeInteger(v);
const isNonNegativeInt = (v: unknown): v is number => isSafeInt(v) && v >= 0;
const optional = (v: unknown, test: (x: unknown) => boolean): boolean => v === undefined || test(v);

function isCursorBody(value: unknown): value is CursorBody {
  if (!isObject(value) || value.v !== 1) return false;
  switch (value.e) {
    case 'checks': {
      if (!hasKeys(value, ['v', 'e', 'f', 'k'])) return false;
      const { f, k } = value;
      return (
        isObject(f) &&
        hasKeys(f, [], ['spec', 'criterion']) &&
        optional(f.spec, isString) &&
        optional(f.criterion, isString) &&
        isObject(k) &&
        hasKeys(k, ['spec', 'crit', 'id']) &&
        (k.spec === null || isString(k.spec)) &&
        (k.crit === null || isString(k.crit)) &&
        isString(k.id)
      );
    }
    case 'violations': {
      if (!hasKeys(value, ['v', 'e', 'f', 's', 'k'])) return false;
      const { f, s, k } = value;
      return (
        isObject(f) &&
        hasKeys(f, ['status'], ['since', 'spec', 'criterion']) &&
        (f.status === 'open' || f.status === 'closed' || f.status === 'all') &&
        optional(f.since, isNonNegativeInt) &&
        optional(f.spec, isString) &&
        optional(f.criterion, isString) &&
        isObject(s) &&
        hasKeys(s, ['maxId', 'closeSeq']) &&
        isNonNegativeInt(s.maxId) &&
        isNonNegativeInt(s.closeSeq) &&
        isObject(k) &&
        hasKeys(k, ['openedAt', 'id']) &&
        isFiniteNumber(k.openedAt) &&
        isSafeInt(k.id)
      );
    }
    case 'trace': {
      if (!hasKeys(value, ['v', 'e', 't', 'k'])) return false;
      const { t, k } = value;
      return (
        isString(t) &&
        TRACE_ID.test(t) &&
        isObject(k) &&
        hasKeys(k, ['startTime', 'spanId']) &&
        isFiniteNumber(k.startTime) &&
        isString(k.spanId) &&
        SPAN_ID.test(k.spanId)
      );
    }
    default:
      return false;
  }
}
