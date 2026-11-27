import { join } from 'node:path';

export interface ShopConfig {
  port: number;
  host: string;
  dbPath: string;
  seedPath: string;
  /** Undefined when SHOP_ADMIN_TOKEN is unset or empty, which disables the admin endpoint. */
  adminToken: string | undefined;
}

export type Env = Readonly<Record<string, string | undefined>>;

const DEFAULT_PORT = 3000;
const DEFAULT_HOST = '127.0.0.1';

function readPort(env: Env): number {
  const raw = env.SHOP_PORT;
  if (raw === undefined || raw === '') return DEFAULT_PORT;
  if (!/^\d{1,5}$/.test(raw) || Number(raw) > 65535) {
    throw new Error(`SHOP_PORT must be an integer from 0 to 65535, got ${JSON.stringify(raw)}`);
  }
  return Number(raw);
}

function readHost(env: Env): string {
  const raw = env.SHOP_HOST;
  if (raw === undefined || raw === '') return DEFAULT_HOST;
  if (raw.trim() !== raw || /\s/.test(raw)) throw new Error('SHOP_HOST must be a host name or address without spaces');
  return raw;
}

/**
 * Reads the shop's settings from `env`. Default paths are under `packageDir` (the `demo/shop` directory), so they do
 * not depend on the working directory. The admin token is never part of an error message.
 */
export function readShopConfig(env: Env, packageDir: string): ShopConfig {
  const dbPath = env.SHOP_DB_PATH;
  const token = env.SHOP_ADMIN_TOKEN;
  return {
    port: readPort(env),
    host: readHost(env),
    dbPath: dbPath === undefined || dbPath === '' ? join(packageDir, 'var', 'shop.db') : dbPath,
    seedPath: join(packageDir, 'data', 'catalog.json'),
    adminToken: token === undefined || token === '' ? undefined : token,
  };
}
