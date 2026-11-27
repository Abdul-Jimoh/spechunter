import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  adminRequestFromHttp,
  createAdminHandler,
  isAdminPath,
  isAuthorized,
  writeAdminResponse,
  type AdminRequest,
  type BodyResult,
} from '../src/admin.js';
import { openShopDatabase, type ShopDatabase } from '../src/db.js';
import { openFaultStore, type FaultStore } from '../src/faults.js';
import type { Logger } from '../src/logger.js';

const SEED = fileURLToPath(new URL('../data/catalog.json', import.meta.url));
const TOKEN = 'test-admin-token-123';
const AUTH = `Bearer ${TOKEN}`;
const ALL_OFF = { 'slow-db': false, 'payment-failure': false, 'skip-email': false };

describe('admin endpoint', () => {
  let db: ShopDatabase;
  let faults: FaultStore;
  let lines: string[];
  let logger: Logger;

  beforeEach(() => {
    db = openShopDatabase(':memory:', SEED);
    faults = openFaultStore(db);
    lines = [];
    logger = { info: (m) => lines.push(m), error: (m) => lines.push(m) };
  });
  afterEach(() => {
    if (db.isOpen) db.close();
  });

  function request(overrides: Partial<AdminRequest> & { body?: string } = {}) {
    let bodyRead = false;
    const { body = '', ...rest } = overrides;
    const req: AdminRequest = {
      method: 'GET',
      path: '/admin/faults',
      authorization: AUTH,
      readBody: async (max): Promise<BodyResult> => {
        bodyRead = true;
        return Buffer.byteLength(body) > max ? { ok: false, reason: 'too-large' } : { ok: true, text: body };
      },
      ...rest,
    };
    return { req, wasBodyRead: () => bodyRead };
  }

  const handler = (...args: [token?: string | undefined]) =>
    createAdminHandler({ faults, token: args.length === 0 ? TOKEN : args[0], logger });

  it('returns the full Fault_State on an authorized GET', async () => {
    const res = await handler()(request().req);
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ faults: ALL_OFF });
  });

  it('turns a switch on and responds with the full state, already stored', async () => {
    const res = await handler()(request({ method: 'PUT', path: '/admin/faults/slow-db', body: '{"enabled":true}' }).req);
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ faults: { ...ALL_OFF, 'slow-db': true } });
    expect(openFaultStore(db).current()).toEqual({ ...ALL_OFF, 'slow-db': true });
  });

  it('refuses every request with 403 when no token is configured, without reading the body', async () => {
    for (const token of [undefined, '']) {
      const put = request({ method: 'PUT', path: '/admin/faults/slow-db', body: '{"enabled":true}', authorization: 'Bearer ' });
      const res = await handler(token)(put.req);
      expect(res.status).toBe(403);
      expect(put.wasBodyRead()).toBe(false);
    }
    expect(faults.current()).toEqual(ALL_OFF);
  });

  it('answers 401 with WWW-Authenticate for a missing or wrong token, without reading the body', async () => {
    for (const authorization of [undefined, `Bearer ${TOKEN}x`, TOKEN, `bearer ${TOKEN}`]) {
      const put = request({ method: 'PUT', path: '/admin/faults/slow-db', body: '{"enabled":true}', authorization });
      const res = await handler()(put.req);
      expect(res.status).toBe(401);
      expect(res.headers['www-authenticate']).toBe('Bearer');
      expect(put.wasBodyRead()).toBe(false);
    }
    expect(faults.current()).toEqual(ALL_OFF);
  });

  it('answers 400 for an unknown switch or a malformed body and leaves the state unchanged', async () => {
    const cases = [
      { path: '/admin/faults/slow-cpu', body: '{"enabled":true}' },
      { path: '/admin/faults/slow-db', body: 'not json' },
      { path: '/admin/faults/slow-db', body: '{"enabled":"true"}' },
      { path: '/admin/faults/slow-db', body: '{"enabled":true,"extra":1}' },
      { path: '/admin/faults/slow-db', body: '[true]' },
      { path: '/admin/faults/slow-db', body: '' },
    ];
    for (const c of cases) {
      const res = await handler()(request({ method: 'PUT', ...c }).req);
      expect(res.status, c.body).toBe(400);
    }
    expect(faults.current()).toEqual(ALL_OFF);
  });

  it('answers 413 for a body over 1 KiB', async () => {
    const body = JSON.stringify({ enabled: true, pad: 'x'.repeat(1100) });
    const res = await handler()(request({ method: 'PUT', path: '/admin/faults/slow-db', body }).req);
    expect(res.status).toBe(413);
    expect(faults.current()).toEqual(ALL_OFF);
  });

  it('answers 405 for other methods and 404 for other admin paths', async () => {
    expect((await handler()(request({ method: 'POST' }).req)).status).toBe(405);
    expect((await handler()(request({ method: 'GET', path: '/admin/faults/slow-db' }).req)).status).toBe(405);
    expect((await handler()(request({ path: '/admin/other' }).req)).status).toBe(404);
  });

  it('answers 500 and keeps the state when the write fails', async () => {
    db.close();
    const res = await handler()(request({ method: 'PUT', path: '/admin/faults/skip-email', body: '{"enabled":true}' }).req);
    expect(res.status).toBe(500);
    expect(faults.current()).toEqual(ALL_OFF);
  });

  it('never logs the token', async () => {
    const h = handler();
    await h(request({ method: 'PUT', path: '/admin/faults/skip-email', body: '{"enabled":true}' }).req);
    await h(request({ authorization: 'Bearer wrong' }).req);
    db.close();
    await h(request({ method: 'PUT', path: '/admin/faults/skip-email', body: '{"enabled":false}' }).req);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).not.toContain(TOKEN);
  });

  it('isAuthorized matches exactly Bearer followed by the token', () => {
    expect(isAuthorized(AUTH, TOKEN)).toBe(true);
    expect(isAuthorized(`${AUTH} `, TOKEN)).toBe(false);
    expect(isAuthorized(undefined, TOKEN)).toBe(false);
    expect(isAuthorized('Bearer ', '')).toBe(false);
    expect(isAuthorized('Bearer x', undefined)).toBe(false);
  });

  it('recognises admin paths', () => {
    expect(isAdminPath('/admin/faults')).toBe(true);
    expect(isAdminPath('/admin/faults/slow-db')).toBe(true);
    expect(isAdminPath('/admin/faultsx')).toBe(false);
    expect(isAdminPath('/products/x')).toBe(false);
  });

  describe('over HTTP', () => {
    let server: Server;
    let base: string;

    beforeEach(async () => {
      const h = handler();
      server = createServer((req, res) => {
        const path = new URL(req.url ?? '/', 'http://localhost').pathname;
        h(adminRequestFromHttp(req, path)).then(
          (r) => writeAdminResponse(res, r),
          () => {
            res.statusCode = 500;
            res.end();
          },
        );
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterEach(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it('sets a switch from a real request body', async () => {
      const res = await fetch(`${base}/admin/faults/payment-failure`, {
        method: 'PUT',
        headers: { authorization: AUTH, 'content-type': 'application/json' },
        body: '{"enabled": true}',
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ faults: { ...ALL_OFF, 'payment-failure': true } });
    });

    it('rejects a body over 1 KiB with 413', async () => {
      const res = await fetch(`${base}/admin/faults/payment-failure`, {
        method: 'PUT',
        headers: { authorization: AUTH },
        body: `{"enabled": true, "pad": "${'x'.repeat(2000)}"}`,
      });
      expect(res.status).toBe(413);
      expect(faults.current()).toEqual(ALL_OFF);
    });
  });
});
