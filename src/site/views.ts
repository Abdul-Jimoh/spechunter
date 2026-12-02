import type { RequestListener } from 'node:http';
import { pageEnvelope, readCursor, RESPONSE_CAP, splitUrl } from '../api/handler.js';
import { viewReportSource } from '../api/report-source.js';
import { renderBugfixFor } from '../bugfix/generate.js';
import { UnknownCheckError } from '../bugfix/report.js';
import type { RenderedBugfixSpec } from '../bugfix/writer.js';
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
import { zipArchive } from './archive.js';
import { faultRequestFromHttp, isFaultsPath, type FaultProxy } from './faults.js';
import { clientAddress, createRateLimiter, RENDER_LIMIT, type RateLimiter } from './ratelimit.js';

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
  /** The Client_Address the Render_Limit counts against; default `unknown`. */
  clientAddress?: string;
}

export interface SiteResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/** A Site_Views answer that may be a binary download (the Spec_Archive). */
export type SiteAnswer = Omit<SiteResponse, 'body'> & { body: string | Buffer };

export interface SiteViewsDeps extends LabDeps {
  /** The shared Lab_Snapshot, normally `cachedLabSnapshot(deps)`. */
  lab: () => LabSnapshot;
  links: { githubUrl?: string; videoUrl?: string };
  /** Largest body in bytes; default 1048576. */
  responseCap?: number;
  /** Guards the Rendered_Spec downloads, normally `createRenderLimiter()`, one per process. */
  renderLimiter: RateLimiter;
  /** Searched for the Suspected_Area, as `generateBugfixSpec` does; unset skips the search. */
  repoDir?: string;
  /** True when `SPECHUNTER_TRUST_PROXY` is `1`: the Client_Address is the last `X-Forwarded-For` entry. */
  trustProxy?: boolean;
  /** The Fault_Proxy; served only when `publicDemo` is also on, else its paths are 404 (interface 11.1). */
  faults?: FaultProxy;
  log: Logger;
}

/** The Render_Limit: 20 Rendered_Spec downloads per Client_Address in any 60000 ms (interface 9.11). */
export function createRenderLimiter(now?: () => number): RateLimiter {
  return createRateLimiter({ perAddress: RENDER_LIMIT, ...(now !== undefined && { now }) });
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

type UnobservableGroup = { reason: string; count: number; items: RequirementRef[] };

/** Unobservable requirements grouped by Unobservable_Reason, largest group first, then by reason. */
export function unobservableGroups(
  unobservable: readonly { requirement: Requirement; reason: string }[],
  cwd: string,
): UnobservableGroup[] {
  const groups = new Map<string, RequirementRef[]>();
  for (const u of unobservable) {
    const items = groups.get(u.reason) ?? [];
    items.push(requirementRef(u.requirement, cwd));
    groups.set(u.reason, items);
  }
  return [...groups]
    .map(([reason, items]) => ({ reason, count: items.length, items }))
    .sort((a, b) => b.count - a.count || (a.reason < b.reason ? -1 : a.reason > b.reason ? 1 : 0));
}

function requirementsBody(deps: SiteViewsDeps): string {
  const { compiled, counts } = deps.load;
  return evidenceJson({
    counts: { ...counts, checks: deps.heldChecks().length },
    unobservable: compiled.unobservable.map((u) => ({ ...requirementRef(u.requirement, deps.cwd), reason: u.reason })),
    unobservableGroups: unobservableGroups(compiled.unobservable, deps.cwd),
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
    const total = deps.reader.traceSpanCount(traceId);
    const candidates = spans.map((span) => ({ span, view: spanView(span, allowed) }));
    return fitPage<{ span: TraceSpan; view: SpanView }>({
      candidates,
      limit,
      envelope: pageEnvelope(`"violationId":${id},"traceId":${evidenceString(traceId)},"total":${total},`),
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
 * body over the cap (503). Every JSON body is Site_JSON with `Cache-Control: no-store`. The Rendered_Spec
 * downloads are asynchronous and answered by `answerSiteRequest`, which sends every other path here.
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

type BugfixFormat = 'md' | 'zip';

function matchBugfixRoute(path: string): { id: string; format: BugfixFormat } | undefined {
  if (!path.startsWith(`${SITE_API_PREFIX}/`)) return undefined;
  const match = /^violations\/([^/]*)\/bugfix\.(md|zip)$/.exec(path.slice(SITE_API_PREFIX.length + 1));
  return match ? { id: match[1]!, format: match[2] as BugfixFormat } : undefined;
}

// The same check as the Bugfix_Writer's, so a Content-Disposition file name is always one plain token.
const SAFE_FOLDER = /^[a-z0-9][a-z0-9-]*$/;

function download(rendered: RenderedBugfixSpec, format: BugfixFormat): SiteAnswer {
  if (!SAFE_FOLDER.test(rendered.folder)) throw new Error('unsafe bugfix folder name');
  const headers = { 'Cache-Control': 'no-store' };
  if (format === 'md') {
    const md = rendered.files.find((file) => file.name === 'bugfix.md')!;
    return {
      status: 200,
      headers: {
        ...headers,
        'Content-Type': 'text/markdown; charset=utf-8',
        'Content-Disposition': `attachment; filename="${rendered.folder}-bugfix.md"`,
      },
      body: md.content,
    };
  }
  const entries = rendered.files.map((file) => ({
    name: `.kiro/specs/${rendered.folder}/${file.name}`,
    data: Buffer.from(file.content, 'utf8'),
  }));
  return {
    status: 200,
    headers: {
      ...headers,
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${rendered.folder}.zip"`,
    },
    body: zipArchive(entries),
  };
}

/**
 * Answers a Rendered_Spec request: `bugfix.md` alone or the Spec_Archive, rendered from the Violation_Report
 * `generateBugfixSpec` builds, with no file written. The Render_Limit is counted before the parameters are read.
 */
async function bugfixAnswer(
  req: SiteRequest,
  route: { id: string; format: BugfixFormat },
  search: URLSearchParams,
  deps: SiteViewsDeps,
): Promise<SiteAnswer> {
  if (req.method !== 'GET') return json(405, errorBody('only GET is allowed'), { Allow: 'GET' });
  const decision = deps.renderLimiter.take(req.clientAddress ?? 'unknown');
  if (!decision.allowed) {
    return json(429, errorBody('too many bugfix spec downloads; try again later'), {
      'Retry-After': String(decision.retryAfterSeconds),
    });
  }
  const id = parseViolationId(route.id);
  if (id instanceof ParamError) return json(400, { error: { parameter: id.parameter, message: id.message } });
  const q = parseQuery(search, [] as const);
  if (q instanceof ParamError) return json(400, { error: { parameter: q.parameter, message: q.message } });

  try {
    if (deps.reader.violation(id) === undefined) return json(404, errorBody(`violation ${id} not found`));
    const source = viewReportSource(() => ({ ...viewContext(deps), checks: deps.heldChecks() }));
    const { rendered } = await renderBugfixFor(id, source, deps.repoDir);
    return download(rendered, route.format);
  } catch (error) {
    if (error instanceof UnknownCheckError) return json(409, errorBody(error.message));
    const answer = json(503, errorBody(UNAVAILABLE_MESSAGE));
    logFailure(deps, 503, req.method, splitUrl(req.url).path, error instanceof Error ? error.message : String(error));
    return answer;
  }
}

/** Answers any Site_Views request: the Rendered_Spec downloads here, every JSON view through `handleSiteRequest`. */
export async function answerSiteRequest(req: SiteRequest, deps: SiteViewsDeps): Promise<SiteAnswer> {
  const { path, search } = splitUrl(req.url);
  const bugfix = matchBugfixRoute(path);
  if (bugfix === undefined) return handleSiteRequest(req, deps);
  const answer = await bugfixAnswer(req, bugfix, search, deps);
  if (answer.status >= 400 && answer.status < 500) logFailure(deps, answer.status, req.method, path);
  return answer;
}

/** The Site_Views as the `views` part of `createSiteListener`. */
export function createSiteViewsListener(deps: SiteViewsDeps): RequestListener {
  const faults = deps.publicDemo ? deps.faults : undefined;
  return (req, res) => {
    const request = {
      method: req.method ?? '',
      url: req.url ?? '',
      clientAddress: clientAddress(req, deps.trustProxy ?? false),
    };
    // Without the proxy the fault paths fall through to the views, which answer 404 for them.
    const answer: Promise<SiteAnswer> =
      faults !== undefined && isFaultsPath(splitUrl(request.url).path)
        ? faults.answer(faultRequestFromHttp(req, deps.trustProxy ?? false))
        : answerSiteRequest(request, deps);
    answer.then(
      (response) => {
        res.statusCode = response.status;
        for (const [name, value] of Object.entries(response.headers)) res.setHeader(name, value);
        res.setHeader('Content-Length', Buffer.byteLength(response.body));
        res.end(response.body);
      },
      (error: unknown) => {
        logFailure(deps, 500, request.method, splitUrl(request.url).path, error instanceof Error ? error.message : String(error));
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json');
        res.end('{"error":{"message":"internal error"}}');
      },
    );
  };
}
