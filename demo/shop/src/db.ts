import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { DatabaseSync } from 'node:sqlite';
import type { CatalogProduct } from './catalog-build.js';

export type ShopDatabase = DatabaseSync;

export const FAULT_NAMES = ['slow-db', 'payment-failure', 'skip-email'] as const;

const SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, name TEXT NOT NULL, price_cents INTEGER NOT NULL,
  currency TEXT NOT NULL, unit TEXT NOT NULL, record_count INTEGER NOT NULL, first_date TEXT NOT NULL,
  last_date TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, product_id TEXT NOT NULL REFERENCES products (id),
  quantity_label TEXT NOT NULL, amount_cents INTEGER NOT NULL, currency TEXT NOT NULL,
  placed_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS fault_state (name TEXT PRIMARY KEY, enabled INTEGER NOT NULL);
`;

// Loaded through require because Vitest's resolver does not know the prefix-only `node:sqlite` builtin.
function loadSqlite(): typeof import('node:sqlite') {
  return createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isProduct(value: unknown): value is CatalogProduct {
  if (typeof value !== 'object' || value === null) return false;
  const p = value as Record<string, unknown>;
  return (
    typeof p.id === 'string' &&
    p.id !== '' &&
    typeof p.name === 'string' &&
    p.name !== '' &&
    Number.isSafeInteger(p.priceCents) &&
    (p.priceCents as number) > 0 &&
    p.currency === 'EUR' &&
    (p.unit === 'kg' || p.unit === 'item') &&
    Number.isSafeInteger(p.recordCount) &&
    (p.recordCount as number) > 0 &&
    typeof p.firstDate === 'string' &&
    ISO_DATE.test(p.firstDate) &&
    typeof p.lastDate === 'string' &&
    ISO_DATE.test(p.lastDate)
  );
}

/** Reads and validates the seed file; every failure names the file. */
export function readSeedProducts(seedPath: string): CatalogProduct[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(seedPath, 'utf8'));
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`cannot read seed file ${seedPath}: ${detail}`);
  }
  const products = (parsed as { products?: unknown } | null)?.products;
  if (!Array.isArray(products) || products.length === 0) {
    throw new Error(`invalid seed file ${seedPath}: expected a non-empty "products" array`);
  }
  const ids = new Set<string>();
  products.forEach((product, index) => {
    if (!isProduct(product)) throw new Error(`invalid seed file ${seedPath}: product ${index} is malformed`);
    if (ids.has(product.id)) throw new Error(`invalid seed file ${seedPath}: duplicate product id ${product.id}`);
    ids.add(product.id);
  });
  return products as CatalogProduct[];
}

/**
 * Opens the Shop_Database, creating its tables. Products are seeded from `seedPath` only when the table is empty,
 * so existing rows are kept; the seed file is not read at all in that case.
 */
export function openShopDatabase(path: string, seedPath: string): ShopDatabase {
  const { DatabaseSync: Database } = loadSqlite();
  const db = new Database(path);
  try {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA foreign_keys = ON');
    db.exec(SCHEMA_DDL);

    const insertFault = db.prepare('INSERT OR IGNORE INTO fault_state (name, enabled) VALUES (?, 0)');
    for (const name of FAULT_NAMES) insertFault.run(name);

    const { n } = db.prepare('SELECT COUNT(*) AS n FROM products').get() as { n: number };
    if (n === 0) {
      const products = readSeedProducts(seedPath);
      const insert = db.prepare(
        `INSERT INTO products (id, name, price_cents, currency, unit, record_count, first_date, last_date)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      db.exec('BEGIN');
      try {
        for (const p of products) {
          insert.run(p.id, p.name, p.priceCents, p.currency, p.unit, p.recordCount, p.firstDate, p.lastDate);
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}
