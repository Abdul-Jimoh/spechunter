import type { RequestListener, ServerResponse } from 'node:http';
import { API_PREFIX, handleApiRequest, type ApiDeps, type ApiRequest } from './handler.js';

const TRACES_PATH = '/v1/traces';

function send(res: ServerResponse, status: number, headers: Record<string, string>, body: string): void {
  res.statusCode = status;
  for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
  res.setHeader('Content-Length', Buffer.byteLength(body));
  res.end(body);
}

/** Node adapter for handleApiRequest; the handler is synchronous because the reader is. */
export function createApiListener(deps: ApiDeps): RequestListener {
  return (req, res) => {
    const apiRequest: ApiRequest = { method: req.method ?? '', url: req.url ?? '' };
    const authorization = req.headers.authorization;
    if (authorization !== undefined) apiRequest.authorization = authorization;
    let response;
    try {
      response = handleApiRequest(apiRequest, deps);
    } catch (error) {
      const path = apiRequest.url.split('?', 1)[0]!.slice(0, 200);
      deps.log.error(
        `hunt api 500 ${apiRequest.method} ${path}: ${error instanceof Error ? error.message : String(error)}`,
      );
      response = {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
        body: '{"error":{"message":"internal error"}}',
      };
    }
    send(res, response.status, response.headers, response.body);
  };
}

export interface HuntListenerParts {
  receiver: RequestListener;
  api: RequestListener;
  /**
   * Present only when the Site_Flag is `1`. It receives every other path, serves the Site_Pages, Site_Assets and
   * `/site-api/v1/*`, and answers the rest with the same 404 (interface 1.1, 1.4).
   */
  site?: RequestListener;
}

/**
 * One listener for the shared port: `/v1/traces` goes to the receiver, `/api/v1` and `/api/v1/*` to the
 * Hunt_API, anything else to the Site when it is mounted and otherwise 404 (bugfix-and-mcp 4.1, 4.2; interface 1.1,
 * 1.2, 1.4). Each part checks only its own token (5.5).
 */
export function createHuntListener(parts: HuntListenerParts): RequestListener {
  return (req, res) => {
    const path = (req.url ?? '').split('?', 1)[0]!;
    if (path === TRACES_PATH) return parts.receiver(req, res);
    if (path === API_PREFIX || path.startsWith(`${API_PREFIX}/`)) return parts.api(req, res);
    if (parts.site !== undefined) return parts.site(req, res);
    send(res, 404, { 'Content-Type': 'application/json' }, '{"error":{"message":"not found"}}');
  };
}
