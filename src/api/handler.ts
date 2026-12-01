import type { CompiledCheck } from '../checks/types.js';
import type { TraceSpan } from '../evaluator/types.js';
import { evidenceJson, evidenceString, type EvidenceValue } from '../evidence/literal.js';
import type { Logger } from '../logger.js';
import type { HuntReader, ViolationRow, ViolationSnapshot } from '../store/reader.js';
import { tokenMatches } from './auth.js';
import { cursorMatches, decodeCursor, encodeCursor, type CursorBody, type CursorEndpoint } from './cursor.js';
import { fitPage } from './paging.js';
import {
  ParamError,
  parseCriterion,
  parseLimit,
  parseQuery,
  parseSince,
  parseSpec,
  parseStatus,
  parseTraceId,
  parseViolationId,
  type ViolationStatus,
} from './query.js';
import type { CheckItem, SpanView, ViolationItem } from './types.js';
import {
  checkItem,
  checkOrderKey,
  compareChecks,
  heldIndex,
  spanView,
  traceAllowedAttributes,
  violationDetail,
  violationItem,
  type CheckOrderKey,
  type ViewContext,
} from './views.js';

export interface ApiRequest {
  method: string;
  /** Path and query string, as received. */
  url: string;
  authorization?: string;
}

export interface ApiResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface ApiDeps {
  reader: HuntReader;
  heldChecks: () => readonly CompiledCheck[];
  /** Undefined when SPECHUNTER_API_TOKEN is unset or empty (5.3). */
  apiToken?: string;
  /** The directory Spec_Paths are shown relative to. */
  cwd: string;
  /** Largest body in bytes; default RESPONSE_CAP. */
  responseCap?: number;
  log: Logger;
}

export const PAGE_LIMIT = 50;
export const MAX_PAGE_LIMIT = 200;
export const TRACE_PAGE_LIMIT = 200;
export const MAX_TRACE_PAGE_LIMIT = 500;
export const RESPONSE_CAP = 1_048_576;

export const API_PREFIX = '/api/v1';
const DISABLED_MESSAGE = 'the Hunt API is disabled because SPECHUNTER_API_TOKEN is not set';
// Log lines carry the path only; a very long one is cut so a request cannot flood the log.
const LOGGED_PATH_LIMIT = 200;

class NotFound {
  constructor(readonly message: string) {}
}

type Route =
  | { kind: 'checks' }
  | { kind: 'violations' }
  | { kind: 'violation'; segment: string }
  | { kind: 'trace'; segment: string };

function matchRoute(path: string): Route | undefined {
  if (path === `${API_PREFIX}/checks`) return { kind: 'checks' };
  if (path === `${API_PREFIX}/violations`) return { kind: 'violations' };
  const violation = /^\/api\/v1\/violations\/([^/]*)$/.exec(path);
  if (violation) return { kind: 'violation', segment: violation[1]! };
  const trace = /^\/api\/v1\/traces\/([^/]*)$/.exec(path);
  if (trace) return { kind: 'trace', segment: trace[1]! };
  return undefined;
}

function json(status: number, value: EvidenceValue, extraHeaders: Record<string, string> = {}): ApiResponse {
  return { status, headers: { 'Content-Type': 'application/json', ...extraHeaders }, body: evidenceJson(value) };
}

function errorBody(message: string): EvidenceValue {
  return { error: { message } };
}

function paramErrorResponse(error: ParamError): ApiResponse {
  return json(400, { error: { parameter: error.parameter, message: error.message } });
}

export function splitUrl(url: string): { path: string; search: URLSearchParams } {
  const q = url.indexOf('?');
  return q === -1
    ? { path: url, search: new URLSearchParams() }
    : { path: url.slice(0, q), search: new URLSearchParams(url.slice(q + 1)) };
}

interface HeldState {
  held: ReadonlyMap<string, CompiledCheck>;
  traceAllowed: ReadonlySet<string>;
}

// The held list changes only when the server reloads its checks, so derived state is kept per list.
const heldStates = new WeakMap<readonly CompiledCheck[], HeldState>();

function heldState(checks: readonly CompiledCheck[]): HeldState {
  let state = heldStates.get(checks);
  if (state === undefined) {
    state = { held: heldIndex(checks), traceAllowed: traceAllowedAttributes(checks) };
    heldStates.set(checks, state);
  }
  return state;
}

/** A well-formed cursor for this endpoint and filters, undefined when unset, or a 400 naming `cursor`. */
export function readCursor<E extends CursorEndpoint>(
  raw: string | undefined,
  endpoint: E,
  filters: object,
  traceId?: string,
): Extract<CursorBody, { e: E }> | undefined | ParamError {
  if (raw === undefined) return undefined;
  const body = decodeCursor(raw);
  if (body === 'malformed') return new ParamError('cursor', 'cursor is not a cursor issued by this API');
  if (!cursorMatches(body, endpoint, filters, traceId)) {
    return new ParamError('cursor', 'cursor was issued for a different endpoint, filters or trace');
  }
  return body as Extract<CursorBody, { e: E }>;
}

export function pageEnvelope(prefix = ''): (items: string, nextCursor: string | undefined) => string {
  return (items, nextCursor) =>
    `{${prefix}"items":[${items}]` + (nextCursor === undefined ? '' : `,"nextCursor":${evidenceString(nextCursor)}`) + '}';
}

function okBody(body: string): ApiResponse {
  return { status: 200, headers: { 'Content-Type': 'application/json' }, body };
}

// ---------------------------------------------------------------------------
// Endpoints. Each validates its parameters before touching the reader.
// ---------------------------------------------------------------------------

type Handler = () => ApiResponse;

function checksEndpoint(search: URLSearchParams, deps: ApiDeps, cap: number): Handler | ParamError {
  const q = parseQuery(search, ['spec', 'criterion', 'limit', 'cursor'] as const);
  if (q instanceof ParamError) return q;
  const spec = parseSpec(q.spec);
  if (spec instanceof ParamError) return spec;
  const criterion = parseCriterion(q.criterion);
  if (criterion instanceof ParamError) return criterion;
  const limit = parseLimit(q.limit, MAX_PAGE_LIMIT, PAGE_LIMIT);
  if (limit instanceof ParamError) return limit;
  const filters = { ...(spec !== undefined && { spec }), ...(criterion !== undefined && { criterion }) };
  const cursor = readCursor(q.cursor, 'checks', filters);
  if (cursor instanceof ParamError) return cursor;

  return () => {
    const after: CheckOrderKey | undefined =
      cursor === undefined
        ? undefined
        : {
            checkId: cursor.k.id,
            ...(cursor.k.spec !== null && { specName: cursor.k.spec }),
            ...(cursor.k.crit !== null && { criterion: cursor.k.crit }),
          };
    const matching = deps
      .heldChecks()
      .map((check) => ({ check, key: checkOrderKey(check) }))
      .filter(({ key }) => (spec === undefined || key.specName === spec) && (criterion === undefined || key.criterion === criterion))
      .filter(({ key }) => after === undefined || compareChecks(key, after) > 0)
      .sort((a, b) => compareChecks(a.key, b.key))
      .slice(0, limit + 1);
    const candidates = matching.map(({ check }) => checkItem(check, deps.reader, deps.cwd));
    const page = fitPage<CheckItem>({
      candidates,
      limit,
      envelope: pageEnvelope(),
      serialise: (item) => evidenceJson(item),
      cursorFor: (item) =>
        encodeCursor({
          v: 1,
          e: 'checks',
          f: filters,
          k: { spec: item.specName ?? null, crit: item.criterion ?? null, id: item.checkId },
        }),
      cap,
    });
    return okBody(page.body);
  };
}

/** The ids of every known check (held, else stored) whose Spec_Name and criterion match. */
function matchingCheckIds(spec: string | undefined, criterion: string | undefined, deps: ApiDeps, held: ReadonlyMap<string, CompiledCheck>): string[] {
  const all = new Map<string, CompiledCheck>();
  for (const check of deps.reader.storedChecks()) all.set(check.id, check);
  for (const [id, check] of held) all.set(id, check);
  const ids: string[] = [];
  for (const check of all.values()) {
    const key = checkOrderKey(check);
    if ((spec === undefined || key.specName === spec) && (criterion === undefined || key.criterion === criterion)) {
      ids.push(check.id);
    }
  }
  return ids.sort();
}

function violationsEndpoint(search: URLSearchParams, deps: ApiDeps, cap: number): Handler | ParamError {
  const q = parseQuery(search, ['status', 'since', 'spec', 'criterion', 'limit', 'cursor'] as const);
  if (q instanceof ParamError) return q;
  const status: ViolationStatus | ParamError = parseStatus(q.status);
  if (status instanceof ParamError) return status;
  const since = parseSince(q.since);
  if (since instanceof ParamError) return since;
  const spec = parseSpec(q.spec);
  if (spec instanceof ParamError) return spec;
  const criterion = parseCriterion(q.criterion);
  if (criterion instanceof ParamError) return criterion;
  const limit = parseLimit(q.limit, MAX_PAGE_LIMIT, PAGE_LIMIT);
  if (limit instanceof ParamError) return limit;
  const filters = {
    status,
    ...(since !== undefined && { since }),
    ...(spec !== undefined && { spec }),
    ...(criterion !== undefined && { criterion }),
  };
  const cursor = readCursor(q.cursor, 'violations', filters);
  if (cursor instanceof ParamError) return cursor;

  return () => {
    const { held } = heldState(deps.heldChecks());
    const ctx: ViewContext = { reader: deps.reader, held, cwd: deps.cwd };
    const snapshot: ViolationSnapshot = cursor?.s ?? deps.reader.violationSnapshot();
    const checkIds = spec === undefined && criterion === undefined ? undefined : matchingCheckIds(spec, criterion, deps, held);
    const rows = deps.reader.violationsPage({
      snapshot,
      status,
      ...(since !== undefined && { since }),
      ...(checkIds !== undefined && { checkIds }),
      ...(cursor !== undefined && { after: cursor.k }),
      limit: limit + 1,
    });
    const candidates = rows.map((row: ViolationRow) => violationItem(row, ctx));
    const page = fitPage<ViolationItem>({
      candidates,
      limit,
      envelope: pageEnvelope(),
      serialise: (item) => evidenceJson(item),
      cursorFor: (item) =>
        encodeCursor({
          v: 1,
          e: 'violations',
          f: filters,
          s: { maxId: snapshot.maxId, closeSeq: snapshot.closeSeq },
          k: { openedAt: item.openedAt, id: item.violationId },
        }),
      cap,
    });
    return okBody(page.body);
  };
}

function violationEndpoint(segment: string, search: URLSearchParams, deps: ApiDeps): Handler | ParamError {
  const id = parseViolationId(segment);
  if (id instanceof ParamError) return id;
  const q = parseQuery(search, [] as const);
  if (q instanceof ParamError) return q;

  return () => {
    const row = deps.reader.violation(id);
    if (row === undefined) throw new NotFound(`violation ${id} not found`);
    const { held } = heldState(deps.heldChecks());
    // One item: its body may exceed the Response_Cap only as that item alone (4.19).
    return okBody(evidenceJson(violationDetail(row, { reader: deps.reader, held, cwd: deps.cwd })));
  };
}

function traceEndpoint(segment: string, search: URLSearchParams, deps: ApiDeps, cap: number): Handler | ParamError {
  const traceId = parseTraceId(segment);
  if (traceId instanceof ParamError) return traceId;
  const q = parseQuery(search, ['limit', 'cursor'] as const);
  if (q instanceof ParamError) return q;
  const limit = parseLimit(q.limit, MAX_TRACE_PAGE_LIMIT, TRACE_PAGE_LIMIT);
  if (limit instanceof ParamError) return limit;
  const cursor = readCursor(q.cursor, 'trace', {}, traceId);
  if (cursor instanceof ParamError) return cursor;

  return () => {
    if (!deps.reader.traceExists(traceId)) throw new NotFound(`trace ${traceId} not found`);
    const { traceAllowed } = heldState(deps.heldChecks());
    const spans = deps.reader.traceSpansPage(traceId, cursor?.k, limit + 1);
    const candidates = spans.map((span) => ({ span, view: spanView(span, traceAllowed) }));
    const page = fitPage<{ span: TraceSpan; view: SpanView }>({
      candidates,
      limit,
      envelope: pageEnvelope(`"traceId":${evidenceString(traceId)},`),
      serialise: (c) => evidenceJson(c.view),
      cursorFor: (c) =>
        encodeCursor({ v: 1, e: 'trace', t: traceId, k: { startTime: c.span.startTime, spanId: c.span.spanId } }),
      cap,
    });
    return okBody(page.body);
  };
}

// ---------------------------------------------------------------------------

function logFailure(deps: ApiDeps, response: ApiResponse, method: string, path: string, detail?: string): void {
  const shownPath = path.length > LOGGED_PATH_LIMIT ? `${path.slice(0, LOGGED_PATH_LIMIT)}...` : path;
  const line = `hunt api ${response.status} ${method} ${shownPath}${detail === undefined ? '' : `: ${detail}`}`;
  if (response.status >= 500) deps.log.error(line);
  else deps.log.info(line);
}

/**
 * Answers one Hunt_API request. The first failing step answers, in this order: no API_Token (503),
 * wrong token (401), method (405), route (404), parameters (400), missing violation or trace (404),
 * reader failure (503). Nothing is read before the token is checked (5.1, 5.7).
 */
export function handleApiRequest(req: ApiRequest, deps: ApiDeps): ApiResponse {
  const { path, search } = splitUrl(req.url);
  const respond = (response: ApiResponse, detail?: string): ApiResponse => {
    if (response.status >= 400) logFailure(deps, response, req.method, path, detail);
    return response;
  };

  if (deps.apiToken === undefined) return respond(json(503, errorBody(DISABLED_MESSAGE)));
  if (!tokenMatches(req.authorization, deps.apiToken)) {
    return respond(json(401, errorBody('missing or wrong bearer token')));
  }
  if (req.method !== 'GET') return respond(json(405, errorBody('only GET is allowed'), { Allow: 'GET' }));

  const route = matchRoute(path);
  if (route === undefined) return respond(json(404, errorBody('no such Hunt API route')));

  const cap = deps.responseCap ?? RESPONSE_CAP;
  let handler: Handler | ParamError;
  switch (route.kind) {
    case 'checks':
      handler = checksEndpoint(search, deps, cap);
      break;
    case 'violations':
      handler = violationsEndpoint(search, deps, cap);
      break;
    case 'violation':
      handler = violationEndpoint(route.segment, search, deps);
      break;
    case 'trace':
      handler = traceEndpoint(route.segment, search, deps, cap);
      break;
  }
  if (handler instanceof ParamError) return respond(paramErrorResponse(handler));

  try {
    return handler();
  } catch (error) {
    if (error instanceof NotFound) return respond(json(404, errorBody(error.message)));
    const message = error instanceof Error ? error.message : String(error);
    return respond(json(503, errorBody('the Hunt store could not answer')), message);
  }
}
