import type { RequestListener } from 'node:http';
import { pageEnvelope, readCursor, RESPONSE_CAP, splitUrl } from '../api/handler.js';
import { encodeCursor } from '../api/cursor.js';
import { fitPage, utf8Length } from '../api/paging.js';
import { ParamError, parseLimit, parseQuery, parseStatus, parseTraceId, parseViolationId } from '../api/query.js';
import type { SpanView, TelemetryString, ViolationItem } from '../api/types.js';
import { describeCheck, heldIndex, spanView, violationDetail, violationItem, type ViewContext } from '../api/views.js';
import type { Requirement } from '../ears/types.js';
import { prettyPrint } from '../ears/pretty-printer.js';
import type { TraceSpan } from '../evaluator/types.js';
import { ALWAYS_ALLOWED, allowedAttributesOf } from '../evidence/guard.js';
import { evidenceJson, evidenceString, type EvidenceValue } from '../evidence/literal.js';
import type { Logger } from '../logger.js';
import { displaySpecPath, specNameOf } from '../spec-name.js';
import { measurementHeadline, type LabDeps, type LabSnapshot } from './lab.js';
import { SITE_API_PREFIX } from './listener.js';

export const SITE_PAGE_LIMIT = 20;
export const SITE_MAX_PAGE_LIMIT = 50;
export const SITE_TRACE_PAGE_LIMIT = 200;
export const SITE_MAX_TRACE_PAGE_LIMIT = 500;
export const UNAVAILABLE_MESSAGE = 'data unavailable';
const LOGGED_PATH_LIMIT = 200;

/** A Site_Views request. There is no Authorization field: the views read none (interface 2.2). */
export interface SiteRequest {
  method: string;
  /** Path and query string, as received. */
  url: string;
}

export interface SiteResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface SiteViewsDeps extends LabDeps {
  /** The shared Lab_Snapshot, normally `cachedLabSnapshot(deps)`. */
  lab: () => LabSnapshot;
  links: { githubUrl?: string; videoUrl?: string };
  /** Largest body in bytes; default 1048576. */
  responseCap?: number;
  log: Logger;
}

class NotFound {
  constructor(readonly message: string) {}
}

type Route =
  | { kind: 'lab' }
  | { kind: 'requirements' }
  | { kind: 'violations' }
  | { kind: 'violation'; id: string }
  | { kind: 'trace'; id: string; traceId: string }
  | { kind: 'config' };

function matchRoute(path: string): Route | undefined {
  if (!path.startsWith(`${SITE_API_PREFIX}/`)) return undefined;
  const rest = path.slice(SITE_API_PREFIX.length + 1);
  if (rest === 'lab') return { kind: 'lab' };
  if (rest === 'requirements') return { kind: 'requirements' };
  if (rest === 'violations') return { kind: 'violations' };
  if (rest === 'config') return { kind: 'config' };
  const violation = /^violations\/([^/]*)$/.exec(rest);
  if (violation) return { kind: 'violation', id: violation[1]! };
  const trace = /^violations\/([^/]*)\/traces\/([^/]*)$/.exec(rest);
  if (trace) return { kind: 'trace', id: trace[1]!, traceId: trace[2]! };
  return undefined;
}

const JSON_HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } as const;

function json(status: number, value: EvidenceValue, extra: Record<string, string> = {}): SiteResponse {
  return { status, headers: { ...JSON_HEADERS, ...extra }, body: evidenceJson(value) };
}

function errorBody(message: string): EvidenceValue {
  return { error: { message } };
}

type Handler = () => string;

function viewContext(deps: SiteViewsDeps): ViewContext {
  return { reader: deps.reader, held: heldIndex(deps.heldChecks()), cwd: deps.cwd };
}

function noQuery(search: URLSearchParams, then: Handler): Handler | ParamError {
  const q = parseQuery(search, [] as const);
  return q instanceof ParamError ? q : then;
}

type RequirementRef = {
  specName?: string;
  specPath?: string;
  criterion?: string;
  lineNumber: number;
  requirementText: string;
};

function requirementRef(req: Requirement, cwd: string): RequirementRef {
  const { filePath, requirementNumber, lineNumber, sourceText } = req.metadata;
  const specName = filePath === undefined ? undefined : specNameOf(filePath);
  return {
    ...(specName !== undefined && { specName }),
    ...(filePath !== undefined && { specPath: displaySpecPath(filePath, cwd) }),
    ...(requirementNumber !== undefined && { criterion: requirementNumber }),
    lineNumber,
    requirementText: sourceText ?? prettyPrint(req),
  };
}

function requirementsBody(deps: SiteViewsDeps): string {
  const { compiled, counts } = deps.load;
  return evidenceJson({
    counts: { ...counts, checks: deps.heldChecks().length },
    unobservable: compiled.unobservable.map((u) => ({ ...requirementRef(u.requirement, deps.cwd), reason: u.reason })),
    unbound: compiled.unbound.map((u) => ({
      ...requirementRef(u.requirement, deps.cwd),
      missingBindings: u.missingBindings,
    })),
    compileErrors: compiled.errors.map((e) => ({ requirementText: e.requirementText, message: e.message })),
  });
}

type SiteViolationItem = ViolationItem & { headline: TelemetryString };

function headlineOf(reason: string, checkId: string, ctx: ViewContext): TelemetryString {
  return measurementHeadline(reason, describeCheck(checkId, ctx)?.check);
}

function violationsEndpoint(search: URLSearchParams, deps: SiteViewsDeps, cap: number): Handler | ParamError {
  const q = parseQuery(search, ['status', 'limit', 'cursor'] as const);
  if (q instanceof ParamError) return q;
  const status = parseStatus(q.status);
  if (status instanceof ParamError) return status;
  const limit = parseLimit(q.limit, SITE_MAX_PAGE_LIMIT, SITE_PAGE_LIMIT);
  if (limit instanceof ParamError) return limit;
  const filters = { status };
  const cursor = readCursor(q.cursor, 'violations', filters);
  if (cursor instanceof ParamError) return cursor;

  return () => {
    const ctx = viewContext(deps);
    const snapshot = cursor?.s ?? deps.reader.violationSnapshot();
    // The same reader query, order and snapshot rule as GET /api/v1/violations.
    const rows = deps.reader.violationsPage({
      snapshot,
      status,
      ...(cursor !== undefined && { after: cursor.k }),
      limit: limit + 1,
    });
    const candidates = rows.map((row): SiteViolationItem => {
      const described = describeCheck(row.checkId, ctx);
      return { ...violationItem(row, ctx, described), headline: measurementHeadline(row.reason, described?.check) };
    });
    return fitPage<SiteViolationItem>({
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
    }).body;
  };
}

function violationEndpoint(segment: string, search: URLSearchParams, deps: SiteViewsDeps): Handler | ParamError {
  const id = parseViolationId(segment);
  if (id instanceof ParamError) return id;
  return noQuery(search, () => {
    const row = deps.reader.violation(id);
    if (row === undefined) throw new NotFound(`violation ${id} not found`);
    const ctx = viewContext(deps);
    return evidenceJson({ ...violationDetail(row, ctx), headline: headlineOf(row.reason, row.checkId, ctx) });
  });
}

function traceEndpoint(
  idSegment: string,
  traceSegment: string,
  search: URLSearchParams,
  deps: SiteViewsDeps,
  cap: number,
): Handler | ParamError {
  const id = parseViolationId(idSegment);
  if (id instanceof ParamError) return id;
  const traceId = parseTraceId(traceSegment);
  if (traceId instanceof ParamError) return traceId;
  const q = parseQuery(search, ['limit', 'cursor'] as const);
  if (q instanceof ParamError) return q;
  const limit = parseLimit(q.limit, SITE_MAX_TRACE_PAGE_LIMIT, SITE_TRACE_PAGE_LIMIT);
  if (limit instanceof ParamError) return limit;
  const cursor = readCursor(q.cursor, 'trace', {}, traceId);
  if (cursor instanceof ParamError) return cursor;

  return () => {
    const row = deps.reader.violation(id);
    if (row === undefined) throw new NotFound(`violation ${id} not found`);
    // Only traces that are evidence of this Violation are served (interface 3.8).
    if (!deps.reader.evidenceTraceIds(id).includes(traceId)) {
      throw new NotFound(`trace ${traceId} is not evidence of violation ${id}`);
    }
    if (!deps.reader.traceExists(traceId)) throw new NotFound(`trace ${traceId} is no longer stored`);
    const described = describeCheck(row.checkId, viewContext(deps));
    // The Violation's own check decides what is safe to show, as in its detail (interface 3.4).
    const allowed: ReadonlySet<string> =
      described === undefined ? new Set(ALWAYS_ALLOWED) : allowedAttributesOf(described.check);
    const spans = deps.reader.traceSpansPage(traceId, cursor?.k, limit + 1);
    const candidates = spans.map((span) => ({ span, view: spanView(span, allowed) }));
    return fitPage<{ span: TraceSpan; view: SpanView }>({
      candidates,
      limit,
      envelope: pageEnvelope(`"violationId":${id},"traceId":${evidenceString(traceId)},`),
      serialise: (c) => evidenceJson(c.view),
      cursorFor: (c) =>
        encodeCursor({ v: 1, e: 'trace', t: traceId, k: { startTime: c.span.startTime, spanId: c.span.spanId } }),
      cap,
    }).body;
  };
}

function configBody(deps: SiteViewsDeps): string {
  return evidenceJson({
    publicDemo: deps.publicDemo,
    ...(deps.links.githubUrl !== undefined && { githubUrl: deps.links.githubUrl }),
    ...(deps.links.videoUrl !== undefined && { videoUrl: deps.links.videoUrl }),
  });
}

function logFailure(deps: SiteViewsDeps, status: number, method: string, path: string, detail?: string): void {
  const shownPath = path.length > LOGGED_PATH_LIMIT ? `${path.slice(0, LOGGED_PATH_LIMIT)}...` : path;
  const line = `site views ${status} ${method.slice(0, 10)} ${shownPath}${detail === undefined ? '' : `: ${detail}`}`;
  if (status >= 500) deps.log.error(line);
  else deps.log.info(line);
}

/**
 * Answers one Site_Views request, with no token. The first failing step answers, in this order: route (404),
 * method (405), parameters (400 naming the parameter), missing Violation or trace (404), store failure or a
 * body over the cap (503). Every JSON body is Site_JSON with `Cache-Control: no-store`.
 */
export function handleSiteRequest(req: SiteRequest, deps: SiteViewsDeps): SiteResponse {
  const { path, search } = splitUrl(req.url);
  const respond = (response: SiteResponse, detail?: string): SiteResponse => {
    if (response.status >= 400) logFailure(deps, response.status, req.method, path, detail);
    return response;
  };

  const route = matchRoute(path);
  if (route === undefined) return respond(json(404, errorBody('no such Site view')));
  if (req.method !== 'GET') return respond(json(405, errorBody('only GET is allowed'), { Allow: 'GET' }));

  const cap = deps.responseCap ?? RESPONSE_CAP;
  let handler: Handler | ParamError;
  switch (route.kind) {
    case 'lab':
      handler = noQuery(search, () => evidenceJson(deps.lab()));
      break;
    case 'requirements':
      handler = noQuery(search, () => requirementsBody(deps));
      break;
    case 'violations':
      handler = violationsEndpoint(search, deps, cap);
      break;
    case 'violation':
      handler = violationEndpoint(route.id, search, deps);
      break;
    case 'trace':
      handler = traceEndpoint(route.id, route.traceId, search, deps, cap);
      break;
    case 'config':
      handler = noQuery(search, () => configBody(deps));
      break;
  }
  if (handler instanceof ParamError) {
    return respond(json(400, { error: { parameter: handler.parameter, message: handler.message } }));
  }

  let body: string;
  try {
    body = handler();
  } catch (error) {
    if (error instanceof NotFound) return respond(json(404, errorBody(error.message)));
    return respond(json(503, errorBody(UNAVAILABLE_MESSAGE)), error instanceof Error ? error.message : String(error));
  }
  // A paged body already fits; a single-object body that does not is refused rather than sent over the cap.
  if (utf8Length(body) > cap) {
    return respond(json(503, errorBody(UNAVAILABLE_MESSAGE)), `body of ${utf8Length(body)} bytes exceeds the cap`);
  }
  return { status: 200, headers: { ...JSON_HEADERS }, body };
}

/** The Site_Views as the `views` part of `createSiteListener`. */
export function createSiteViewsListener(deps: SiteViewsDeps): RequestListener {
  return (req, res) => {
    const response = handleSiteRequest({ method: req.method ?? '', url: req.url ?? '' }, deps);
    res.statusCode = response.status;
    for (const [name, value] of Object.entries(response.headers)) res.setHeader(name, value);
    res.setHeader('Content-Length', Buffer.byteLength(response.body));
    res.end(response.body);
  };
}
