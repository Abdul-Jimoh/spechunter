import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readShopConfig } from '../src/config.js';
import type { Logger } from '../src/logger.js';
import { findPackageDir, startShop, type RunningShop } from '../src/main.js';

const PACKAGE_DIR = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');

describe('readShopConfig', () => {
  it('uses defaults under the package directory', () => {
    expect(readShopConfig({}, '/pkg')).toEqual({
      port: 3000,
      host: '127.0.0.1',
      dbPath: '/pkg/var/shop.db',
      seedPath: '/pkg/data/catalog.json',
      adminToken: undefined,
    });
  });

  it('opens SHOP_DB_PATH instead of the default and reads the other variables', () => {
    const config = readShopConfig(
      { SHOP_DB_PATH: '/tmp/other.db', SHOP_PORT: '0', SHOP_HOST: '0.0.0.0', SHOP_ADMIN_TOKEN: 'secret' },
      '/pkg',
    );
    expect(config).toMatchObject({ dbPath: '/tmp/other.db', port: 0, host: '0.0.0.0', adminToken: 'secret' });
  });

  it('treats an empty admin token as unset', () => {
    expect(readShopConfig({ SHOP_ADMIN_TOKEN: '' }, '/pkg').adminToken).toBeUndefined();
  });

  it.each(['abc', '-1', '65536', '3.5', ' 80', '0x50'])('rejects SHOP_PORT=%j naming the variable', (port) => {
    expect(() => readShopConfig({ SHOP_PORT: port }, '/pkg')).toThrow(/SHOP_PORT/);
  });

  it('rejects a host with spaces naming the variable', () => {
    expect(() => readShopConfig({ SHOP_HOST: 'local host' }, '/pkg')).toThrow(/SHOP_HOST/);
  });
});

describe('findPackageDir', () => {
  it('finds demo/shop from a source module', () => {
    expect(findPackageDir(new URL('../src/main.ts', import.meta.url).href)).toBe(PACKAGE_DIR);
  });
});

describe('startShop with an unreachable Hunt_Server', () => {
  const TOKEN = 'never-log-this-admin-token';
  const logs: string[] = [];
  const logger: Logger = { info: (m) => logs.push(m), error: (m) => logs.push(m) };
  let dir: string;
  let dbPath: string;
  let shop: RunningShop;
  let previousEndpoint: string | undefined;

  beforeAll(async () => {
    previousEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    // Port 1 refuses connections, so every export fails.
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = 'http://127.0.0.1:1';
    dir = mkdtempSync(join(tmpdir(), 'shop-main-'));
    dbPath = join(dir, 'nested', 'shop.db');
    const config = readShopConfig(
      { SHOP_PORT: '0', SHOP_DB_PATH: dbPath, SHOP_ADMIN_TOKEN: TOKEN },
      PACKAGE_DIR,
    );
    shop = await startShop(config, { logger, flushTimeoutMs: 2000 });
  });

  afterAll(async () => {
    await shop?.stop();
    if (previousEndpoint === undefined) delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    else process.env.OTEL_EXPORTER_OTLP_ENDPOINT = previousEndpoint;
    rmSync(dir, { recursive: true, force: true });
  });

  it('creates the database directory and still serves product pages', async () => {
    expect(existsSync(dbPath)).toBe(true);
    const first = await fetch(`${shop.url}/products/bananas`);
    expect(first.status).toBe(200);
    expect(await first.text()).toContain('Bananas');
    // Spans from the first request have been handed to the failing exporter by now.
    await new Promise((resolve) => setTimeout(resolve, 100));
    const second = await fetch(`${shop.url}/`);
    expect(second.status).toBe(200);
    await second.text();
  });

  it('logs the listening address and whether a token is set, never the token', async () => {
    const admin = await fetch(`${shop.url}/admin/faults`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(admin.status).toBe(200);
    await admin.text();
    const wrong = await fetch(`${shop.url}/admin/faults`, { headers: { Authorization: 'Bearer wrong' } });
    expect(wrong.status).toBe(401);
    await wrong.text();
    const started = Date.now();
    await shop.stop();
    // The flush to the unreachable endpoint is bounded by flushTimeoutMs.
    expect(Date.now() - started).toBeLessThan(3000);
    expect(logs).toContain(`shop listening on 127.0.0.1:${shop.port}`);
    expect(logs).toContain('admin token: set');
    expect(logs.some((line) => line.includes(TOKEN))).toBe(false);
  });
});
