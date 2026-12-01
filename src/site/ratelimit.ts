import type { IncomingMessage } from 'node:http';

export const RATE_WINDOW_MS = 60_000;
export const MAX_TRACKED_ADDRESSES = 10_000;
/** Rendered_Spec downloads accepted from one Client_Address in any 60000 ms (interface 9.11). */
export const RENDER_LIMIT = 20;

export interface RateLimiterOptions {
  /** Most requests accepted from one Client_Address in any `windowMs`. */
  perAddress: number;
  /** Most requests accepted from all clients together in any `windowMs`; unset means no global limit. */
  global?: number;
  /** Default 60000. */
  windowMs?: number;
  /** Default 10000; past it the address whose latest request is oldest is dropped. */
  maxAddresses?: number;
  /** Default `Date.now`. */
  now?: () => number;
}

export type RateDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

export interface RateLimiter {
  /** Counts one request from `address` if it is within the limits; a refused request is not counted. */
  take(address: string): RateDecision;
  /** How many addresses are tracked, for tests. */
  trackedAddresses(): number;
}

/**
 * A sliding-log limiter: each accepted request's time is kept until it is `windowMs` old, so no window of
 * `windowMs` ever holds more accepted requests than the limit, wherever it starts.
 */
export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const windowMs = options.windowMs ?? RATE_WINDOW_MS;
  const maxAddresses = options.maxAddresses ?? MAX_TRACKED_ADDRESSES;
  const now = options.now ?? Date.now;
  // Map order is the order of each address's latest request, so the first key is the one to drop.
  const byAddress = new Map<string, number[]>();
  let global: number[] = [];

  const live = (times: number[], at: number): number[] => {
    let i = 0;
    while (i < times.length && at - times[i]! >= windowMs) i += 1;
    return i === 0 ? times : times.slice(i);
  };
  const retryAfter = (oldest: number, at: number): number => Math.max(1, Math.ceil((oldest + windowMs - at) / 1000));

  return {
    take(address) {
      const at = now();
      const times = live(byAddress.get(address) ?? [], at);
      byAddress.delete(address);
      byAddress.set(address, times);
      while (byAddress.size > maxAddresses) byAddress.delete(byAddress.keys().next().value!);

      if (times.length >= options.perAddress) return { allowed: false, retryAfterSeconds: retryAfter(times[0]!, at) };
      if (options.global !== undefined) {
        global = live(global, at);
        if (global.length >= options.global) return { allowed: false, retryAfterSeconds: retryAfter(global[0]!, at) };
        global.push(at);
      }
      times.push(at);
      return { allowed: true };
    },
    trackedAddresses: () => byAddress.size,
  };
}

/**
 * The Client_Address: the socket's remote address, or the last `X-Forwarded-For` entry when `trustProxy` is on
 * and the header is present. Only the last entry is used, since the earlier ones are whatever the client sent.
 */
export function clientAddress(req: Pick<IncomingMessage, 'headers' | 'socket'>, trustProxy: boolean): string {
  if (trustProxy) {
    const header = req.headers['x-forwarded-for'];
    const joined = Array.isArray(header) ? header.join(',') : header;
    if (joined !== undefined) {
      const last = joined.split(',').map((entry) => entry.trim()).filter((entry) => entry !== '').at(-1);
      if (last !== undefined) return last;
    }
  }
  return req.socket.remoteAddress ?? 'unknown';
}
