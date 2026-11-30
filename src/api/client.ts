import type * as z from 'zod/v4';
import type { ReportSource } from '../bugfix/generate.js';
import { checksPageSchema, errorBodySchema, tracePageSchema, violationDetailSchema, violationsPageSchema } from './schemas.js';
import type { CheckItem, Page, TracePage, ViolationDetail, ViolationItem } from './types.js';

export type ApiFailure =
  /** `message` comes from the JSON error body, capped, or says why the body was refused. */
  | { kind: 'status'; status: number; message: string }
  | { kind: 'unreachable'; message: string }
  | { kind: 'timeout' };

export interface ChecksQuery {
  spec?: string;
  criterion?: string;
  limit?: number;
  cursor?: string;
}

export interface ViolationsQuery {
  status?: 'open' | 'closed' | 'all';
  since?: number;
  spec?: string;
  criterion?: string;
  limit?: number;
  cursor?: string;
}

export interface TraceQuery {
  limit?: number;
  cursor?: string;
}

export interface HuntApiClient {
  /** The Hunt_URL without userinfo, query or fragment, for messages. */
  readonly baseUrl: string;
  readonly timeoutMs: number;
  checks(q?: ChecksQuery): Promise<Page<CheckItem> | ApiFailure>;
  violations(q?: ViolationsQuery): Promise<Page<ViolationItem> | ApiFailure>;
  violation(id: number): Promise<ViolationDetail | ApiFailure>;
  trace(traceId: string, q?: TraceQuery): Promise<TracePage | ApiFailure>;
}

export interface HuntApiClientOptions {
  baseUrl: URL;
  token: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export const CLIENT_TIMEOUT_MS = 10_000;
export const CLIENT_BODY_LIMIT = 2 * 1024 * 1024;
const ERROR_MESSAGE_LIMIT = 500;
const UNEXPECTED = 'unexpected response';
// MAX_PAGE_LIMIT in handler.ts; not imported, so the client pulls in none of the server side.
const CHECKS_PAGE_SIZE = 200;

export function isApiFailure(value: unknown): value is ApiFailure {
  if (typeof value !== 'object' || value === null || !('kind' in value)) return false;
  const kind = (value as { kind: unknown }).kind;
  // Response bodies are objects without a `kind` key, so this cannot mistake one for a failure.
  return kind === 'status' || kind === 'unreachable' || kind === 'timeout';
}

function formatTimeout(ms: number): string {
  return ms % 1000 === 0 ? `${ms / 1000} seconds` : `${ms} ms`;
}

/** The one-line text for a failure, naming the Hunt_URL (14.7, 14.9). */
export function describeApiFailure(client: Pick<HuntApiClient, 'baseUrl' | 'timeoutMs'>, failure: ApiFailure): string {
  switch (failure.kind) {
    case 'status':
      return `Hunt API at ${client.baseUrl} answered ${failure.status}: ${failure.message}`;
    case 'unreachable':
      return `Hunt API at ${client.baseUrl} could not be reached: ${failure.message}`;
    case 'timeout':
      return `Hunt API at ${client.baseUrl} did not answer within ${formatTimeout(client.timeoutMs)}`;
  }
}

/** Thrown by the ReportSource adapter, so `generateBugfixSpec` callers can tell API failures from write errors. */
export class HuntApiError extends Error {
  constructor(
    readonly failure: ApiFailure,
    client: Pick<HuntApiClient, 'baseUrl' | 'timeoutMs'>,
  ) {
    super(describeApiFailure(client, failure));
    this.name = 'HuntApiError';
  }
}

function baseOf(url: URL): string {
  // Userinfo is dropped: fetch refuses URLs with credentials, and messages must not carry them.
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`;
}

/** Settles with `promise`, or rejects with the signal's reason once it aborts, whichever comes first. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

function cap(text: string): string {
  const points = Array.from(text);
  return points.length > ERROR_MESSAGE_LIMIT ? `${points.slice(0, ERROR_MESSAGE_LIMIT).join('')}...` : text;
}

function queryString(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) if (value !== undefined) search.set(name, String(value));
  const text = search.toString();
  return text === '' ? '' : `?${text}`;
}

type BodyResult = { ok: true; text: string } | { ok: false; reason: 'too-large' | 'not-utf8' };

/** Reads at most `limit` bytes, cancelling the stream as soon as it goes past. */
async function readLimited(response: Response, limit: number, signal: AbortSignal): Promise<BodyResult> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false, reason: 'too-large' };
  }
  if (response.body === null) return { ok: true, text: '' };
  const reader = response.body.getReader();
  // A fetch implementation that ignores the signal for the body still stops here.
  const onAbort = (): void => void reader.cancel(signal.reason).catch(() => undefined);
  signal.addEventListener('abort', onAbort, { once: true });
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (signal.aborted) throw signal.reason;
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, reason: 'too-large' };
      }
      chunks.push(value);
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    return { ok: false, reason: 'not-utf8' };
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isTimeout(error: unknown, signal: AbortSignal): boolean {
  return signal.aborted || (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'));
}

function connectionMessage(error: unknown): string {
  // Node's fetch says only "fetch failed"; the cause names the socket error.
  const cause = error instanceof Error ? (error as Error & { cause?: unknown }).cause : undefined;
  const pick = (e: unknown): string | undefined =>
    e instanceof Error && e.message !== '' ? e.message : typeof e === 'string' && e !== '' ? e : undefined;
  return pick(cause) ?? pick(error) ?? 'connection failed';
}

export function createHuntApiClient(options: HuntApiClientOptions): HuntApiClient {
  const base = baseOf(options.baseUrl);
  const token = options.token;
  const doFetch = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? CLIENT_TIMEOUT_MS;
  // Never let the token into a message, whatever an error or a server echoes back.
  const scrub = (text: string): string => (token === '' ? text : text.split(token).join('[redacted]'));

  async function get<S extends z.ZodType>(path: string, schema: S): Promise<z.infer<S> | ApiFailure> {
    const signal = AbortSignal.timeout(timeoutMs);
    let response: Response;
    try {
      // Raced against the signal too, so a fetch that ignores it still times out.
      response = await untilAborted(
        doFetch(`${base}${path}`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
          signal,
          // The API never redirects; following one could carry the bearer token elsewhere.
          redirect: 'error',
        }),
        signal,
      );
    } catch (error) {
      if (isTimeout(error, signal)) return { kind: 'timeout' };
      return { kind: 'unreachable', message: scrub(cap(connectionMessage(error))) };
    }
    let body: BodyResult;
    try {
      body = await readLimited(response, CLIENT_BODY_LIMIT, signal);
    } catch (error) {
      if (isTimeout(error, signal)) return { kind: 'timeout' };
      return { kind: 'unreachable', message: scrub(cap(connectionMessage(error))) };
    }
    if (!body.ok) {
      const message = body.reason === 'too-large' ? 'response body is larger than 2 MiB' : UNEXPECTED;
      return { kind: 'status', status: response.status, message };
    }
    const json = parseJson(body.text);
    if (!response.ok) {
      const parsed = errorBodySchema.safeParse(json);
      const message = parsed.success ? parsed.data.error.message : response.statusText || 'no error message';
      return { kind: 'status', status: response.status, message: scrub(cap(message)) };
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) return { kind: 'status', status: response.status, message: UNEXPECTED };
    return parsed.data;
  }

  return {
    baseUrl: base,
    timeoutMs,
    checks: (q = {}) =>
      get(`/api/v1/checks${queryString({ spec: q.spec, criterion: q.criterion, limit: q.limit, cursor: q.cursor })}`, checksPageSchema),
    violations: (q = {}) =>
      get(
        `/api/v1/violations${queryString({
          status: q.status,
          since: q.since,
          spec: q.spec,
          criterion: q.criterion,
          limit: q.limit,
          cursor: q.cursor,
        })}`,
        violationsPageSchema,
      ),
    violation: (id) => get(`/api/v1/violations/${encodeURIComponent(String(id))}`, violationDetailSchema),
    trace: (traceId, q = {}) =>
      get(`/api/v1/traces/${encodeURIComponent(traceId)}${queryString({ limit: q.limit, cursor: q.cursor })}`, tracePageSchema),
  };
}

/**
 * A ReportSource over the client for `generateBugfixSpec`. Failures throw `HuntApiError`, whose message names
 * the Hunt_URL and never the token.
 */
export function huntApiReportSource(client: HuntApiClient): ReportSource {
  const unwrap = <T>(result: T | ApiFailure): T => {
    if (isApiFailure(result)) throw new HuntApiError(result, client);
    return result;
  };
  return {
    violationDetail: async (id) => unwrap(await client.violation(id)),
    async checksOfSpec(specName) {
      const all: CheckItem[] = [];
      let cursor: string | undefined;
      do {
        const page = unwrap(
          await client.checks({ spec: specName, limit: CHECKS_PAGE_SIZE, ...(cursor !== undefined && { cursor }) }),
        );
        all.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor !== undefined);
      return all;
    },
  };
}
