import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isFaultName, type FaultState, type FaultStore } from './faults.js';
import type { Logger } from './logger.js';

export const ADMIN_FAULTS_PATH = '/admin/faults';
export const MAX_ADMIN_BODY_BYTES = 1024;

export type BodyResult = { ok: true; text: string } | { ok: false; reason: 'too-large' | 'not-utf8' };

/** The parts of an admin request the handler needs, so tests can drive it without a socket. */
export interface AdminRequest {
  method: string;
  /** Path without the query string. */
  path: string;
  authorization: string | undefined;
  /** Called only after authorization succeeds. */
  readBody(maxBytes: number): Promise<BodyResult>;
}

export interface AdminResponse {
  status: number;
  headers: Readonly<Record<string, string>>;
  body: string;
}

export interface AdminOptions {
  faults: FaultStore;
  /** Unset or empty disables the admin endpoint. */
  token: string | undefined;
  logger: Logger;
}

export type AdminHandler = (request: AdminRequest) => Promise<AdminResponse>;

export function isAdminPath(path: string): boolean {
  return path === ADMIN_FAULTS_PATH || path.startsWith(`${ADMIN_FAULTS_PATH}/`);
}

const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest();

/**
 * True exactly when the header equals `Bearer <token>`. Comparing fixed-length digests keeps the time
 * independent of where or whether the lengths differ.
 */
export function isAuthorized(header: string | undefined, token: string | undefined): boolean {
  if (token === undefined || token === '' || header === undefined) return false;
  return timingSafeEqual(digest(header), digest(`Bearer ${token}`));
}

function text(status: number, body: string, headers: Record<string, string> = {}): AdminResponse {
  return { status, headers: { 'content-type': 'text/plain; charset=utf-8', ...headers }, body: `${body}\n` };
}

function stateResponse(state: FaultState): AdminResponse {
  return {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    body: JSON.stringify({ faults: state }),
  };
}

/** Accepts exactly `{"enabled": <boolean>}`. */
function parseEnabled(body: string): boolean | undefined {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const keys = Object.keys(value);
  if (keys.length !== 1 || keys[0] !== 'enabled') return undefined;
  const enabled = (value as { enabled: unknown }).enabled;
  return typeof enabled === 'boolean' ? enabled : undefined;
}

export function createAdminHandler(options: AdminOptions): AdminHandler {
  const { faults, logger } = options;
  const token = options.token === '' ? undefined : options.token;

  return async (request) => {
    if (token === undefined) return text(403, 'admin disabled');
    if (!isAuthorized(request.authorization, token)) {
      return text(401, 'unauthorized', { 'www-authenticate': 'Bearer' });
    }

    if (request.path === ADMIN_FAULTS_PATH) {
      if (request.method !== 'GET') return text(405, 'method not allowed', { allow: 'GET' });
      return stateResponse(faults.current());
    }
    if (!request.path.startsWith(`${ADMIN_FAULTS_PATH}/`)) return text(404, 'not found');

    if (request.method !== 'PUT') return text(405, 'method not allowed', { allow: 'PUT' });
    const name = request.path.slice(ADMIN_FAULTS_PATH.length + 1);
    if (!isFaultName(name)) return text(400, 'unknown fault switch');

    const body = await request.readBody(MAX_ADMIN_BODY_BYTES);
    if (!body.ok) {
      return body.reason === 'too-large' ? text(413, 'body too large') : text(400, 'malformed body');
    }
    const enabled = parseEnabled(body.text);
    if (enabled === undefined) return text(400, 'body must be {"enabled": true} or {"enabled": false}');

    let state: FaultState;
    try {
      state = faults.set(name, enabled);
    } catch (err) {
      logger.error(`fault switch ${name} could not be stored: ${err instanceof Error ? err.message : String(err)}`);
      return text(500, 'fault state could not be stored');
    }
    logger.info(`fault switch ${name} turned ${enabled ? 'on' : 'off'}`);
    return stateResponse(state);
  };
}

/** Reads at most `maxBytes` of the body; past the limit it drains the rest and reports `too-large`. */
export function readLimitedBody(req: IncomingMessage, maxBytes: number): Promise<BodyResult> {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) {
    req.resume();
    return Promise.resolve({ ok: false, reason: 'too-large' });
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk: Buffer) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return resolve({ ok: false, reason: 'too-large' });
      try {
        resolve({ ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)) });
      } catch {
        resolve({ ok: false, reason: 'not-utf8' });
      }
    });
    req.on('error', reject);
  });
}

export function adminRequestFromHttp(req: IncomingMessage, path: string): AdminRequest {
  return {
    method: req.method ?? 'GET',
    path,
    authorization: req.headers.authorization,
    readBody: (maxBytes) => readLimitedBody(req, maxBytes),
  };
}

export function writeAdminResponse(res: ServerResponse, response: AdminResponse): void {
  res.writeHead(response.status, { ...response.headers, 'content-length': Buffer.byteLength(response.body) });
  res.end(response.body);
}
