import type { RequestListener, ServerResponse } from 'node:http';
import type { Logger } from '../logger.js';
import { applySiteHeaders } from './headers.js';
import { assetsDirExists, serveStatic } from './static.js';

export const SITE_API_PREFIX = '/site-api/v1';

export interface SiteListenerOptions {
  assetsDir: string;
  log: Logger;
  /** The Site_Views; without them every `/site-api/v1/*` path is 404. */
  views?: RequestListener;
}

function send(res: ServerResponse, status: number, headers: Record<string, string>, body: Buffer | string): void {
  res.statusCode = status;
  for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
  if (!res.hasHeader('Content-Length')) res.setHeader('Content-Length', Buffer.byteLength(body));
  res.end(body);
}

/**
 * The `site` part of the shared listener. It gets every path that is not `/v1/traces` or the Hunt_API, serves the
 * Site_Views, Site_Pages and Site_Assets, and answers anything else with the shared 404 (interface 1.4).
 */
export function createSiteListener(options: SiteListenerOptions): RequestListener {
  if (!assetsDirExists(options.assetsDir)) {
    options.log.error(
      `site assets folder ${options.assetsDir} is missing: npm run build:site has not been run; Site pages answer 503`,
    );
  }
  return (req, res) => {
    applySiteHeaders(res);
    const url = req.url ?? '';
    const path = url.split('?', 1)[0]!;
    if (path.startsWith(`${SITE_API_PREFIX}/`)) {
      if (options.views !== undefined) return options.views(req, res);
      return send(res, 404, { 'Content-Type': 'application/json' }, '{"error":{"message":"not found"}}');
    }
    serveStatic({ method: req.method ?? '', url }, options.assetsDir).then(
      (response) => send(res, response.status, response.headers, response.body),
      (error: unknown) => {
        options.log.error(
          `site 500 ${(req.method ?? '').slice(0, 10)} ${path.slice(0, 200)}: ${error instanceof Error ? error.message : String(error)}`,
        );
        send(res, 500, { 'Content-Type': 'application/json' }, '{"error":{"message":"internal error"}}');
      },
    );
  };
}
