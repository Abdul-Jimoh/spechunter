import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openShopDatabase, type ShopDatabase } from '../src/db.js';
import { openFaultStore, type FaultName } from '../src/faults.js';

const SEED = fileURLToPath(new URL('../data/catalog.json', import.meta.url));

describe('Fault_State store', () => {
  let dir: string;
  let opened: ShopDatabase[];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'shop-faults-'));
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

  function open(path: string): ShopDatabase {
    const db = openShopDatabase(path, SEED);
    opened.push(db);
    return db;
  }

  it('starts with every switch off on a new database', () => {
    const faults = openFaultStore(open(':memory:'));
    expect(faults.current()).toEqual({ 'slow-db': false, 'payment-failure': false, 'skip-email': false });
  });

  it('applies a change at once and restores it after reopening', () => {
    const path = join(dir, 'shop.db');
    const db = open(path);
    const faults = openFaultStore(db);
    expect(faults.set('payment-failure', true)).toEqual({
      'slow-db': false,
      'payment-failure': true,
      'skip-email': false,
    });
    expect(faults.isOn('payment-failure')).toBe(true);
    expect(faults.isOn('slow-db')).toBe(false);
    db.close();

    const restored = openFaultStore(open(path));
    expect(restored.current()).toEqual({ 'slow-db': false, 'payment-failure': true, 'skip-email': false });
  });

  it('leaves the in-memory state unchanged when the write fails', () => {
    const db = open(':memory:');
    const faults = openFaultStore(db);
    const before = faults.current();
    db.exec(`CREATE TRIGGER no_writes BEFORE UPDATE ON fault_state BEGIN SELECT RAISE(ABORT, 'read-only'); END`);
    expect(() => faults.set('slow-db', true)).toThrow('read-only');
    expect(faults.current()).toBe(before);
    expect(faults.isOn('slow-db')).toBe(false);
  });

  it('rejects an unknown switch without writing', () => {
    const db = open(':memory:');
    const faults = openFaultStore(db);
    expect(() => faults.set('nope' as FaultName, true)).toThrow('unknown fault switch');
    expect(db.prepare('SELECT COUNT(*) AS n FROM fault_state').get()).toEqual({ n: 3 });
  });
});
