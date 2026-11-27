import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openShopDatabase, type ShopDatabase } from '../src/db.js';

const SEED = fileURLToPath(new URL('../data/catalog.json', import.meta.url));

describe('Shop_Database', () => {
  let dir: string;
  let opened: ShopDatabase[];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'shop-db-'));
    opened = [];
  });
  afterEach(async () => {
    for (const db of opened) {
      try {
        db.close();
      } catch {
        // already closed by the test
      }
    }
    await rm(dir, { recursive: true, force: true });
  });

  function open(path: string, seed = SEED): ShopDatabase {
    const db = openShopDatabase(path, seed);
    opened.push(db);
    return db;
  }

  it('seeds an empty database with the 50 catalog products and all faults off', () => {
    const db = open(join(dir, 'shop.db'));
    const rows = db.prepare('SELECT * FROM products ORDER BY id').all();
    expect(rows).toHaveLength(50);
    expect(db.prepare('SELECT * FROM products WHERE id = ?').get('bananas')).toMatchObject({
      name: 'Bananas',
      currency: 'EUR',
      unit: 'kg',
    });
    expect(db.prepare('SELECT name, enabled FROM fault_state ORDER BY name').all()).toEqual([
      { name: 'payment-failure', enabled: 0 },
      { name: 'skip-email', enabled: 0 },
      { name: 'slow-db', enabled: 0 },
    ]);
    expect(db.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
  });

  it('keeps the rows of a database that already holds products, and its fault state', () => {
    const path = join(dir, 'shop.db');
    const first = open(path);
    first.prepare('DELETE FROM products WHERE id != ?').run('bananas');
    first.prepare('UPDATE products SET price_cents = ? WHERE id = ?').run(1, 'bananas');
    first.prepare('UPDATE fault_state SET enabled = 1 WHERE name = ?').run('slow-db');
    first.close();

    // The seed file is not read when products exist, so a missing one is fine.
    const second = open(path, join(dir, 'missing.json'));
    expect(second.prepare('SELECT id, price_cents FROM products').all()).toEqual([
      { id: 'bananas', price_cents: 1 },
    ]);
    expect(second.prepare('SELECT enabled FROM fault_state WHERE name = ?').get('slow-db')).toEqual({ enabled: 1 });
  });

  it('has no card column in the orders table', () => {
    const db = open(':memory:');
    const columns = (db.prepare('PRAGMA table_info(orders)').all() as { name: string }[]).map((c) => c.name);
    expect(columns).toEqual(['id', 'product_id', 'quantity_label', 'amount_cents', 'currency', 'placed_at']);
    expect(columns.some((c) => /card|pan/i.test(c))).toBe(false);
  });

  it('names the seed file when it is missing on an empty database', () => {
    const missing = join(dir, 'missing.json');
    expect(() => open(join(dir, 'shop.db'), missing)).toThrow(missing);
  });

  it('names the seed file when it is invalid, and seeds nothing', async () => {
    const bad = join(dir, 'bad.json');
    await writeFile(bad, JSON.stringify({ products: [{ id: 'x', name: 'X', priceCents: -1 }] }));
    const path = join(dir, 'shop.db');
    expect(() => open(path, bad)).toThrow(bad);
    expect(open(path).prepare('SELECT COUNT(*) AS n FROM products').get()).toEqual({ n: 50 });
  });
});
