import type { ServerResponse } from 'node:http';

export const SITE_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; " +
  "connect-src 'self'; frame-ancestors 'none'";

export const SITE_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': SITE_CSP,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

/** Sets the security headers every Site response carries (interface 1.7). */
export function applySiteHeaders(res: Pick<ServerResponse, 'setHeader'>): void {
  for (const [name, value] of Object.entries(SITE_HEADERS)) res.setHeader(name, value);
}
