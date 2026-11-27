import { fileURLToPath } from 'node:url';
import { context, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createCatalog, SLOW_DB_DELAY_MS } from '../src/catalog.js';
import { openShopDatabase, type ShopDatabase } from '../src/db.js';
import { openFaultStore, type FaultStore } from '../src/faults.js';

const SEED = fileURLToPath(new URL('../data/catalog.json', import.meta.url));
const exporter = new InMemorySpanExporter();

beforeAll(() => {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  trace.setGlobalTracerProvider(new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] }));
});

function addProduct(db: ShopDatabase, id: string, name: string): void {
  db.prepare(
    `INSERT INTO products (id, name, price_cents, currency, unit, record_count, first_date, last_date)
     VALUES (?, ?, 100, 'EUR', 'item', 1, '2024-01-01', '2024-01-02')`,
  ).run(id, name);
}

describe('catalog repository', () => {
  let db: ShopDatabase;
  let faults: FaultStore;
  let sleeps: number[];
  let sleptInSpan: boolean[];
  const sleep = async (ms: number): Promise<void> => {
    sleeps.push(ms);
    sleptInSpan.push(trace.getActiveSpan() !== undefined);
  };

  beforeEach(() => {
    db = openShopDatabase(':memory:', SEED);
    faults = openFaultStore(db);
    sleeps = [];
    sleptInSpan = [];
    exporter.reset();
  });
  afterEach(() => db.close());

  it('gets a seeded product and returns undefined for an unknown id', async () => {
    const catalog = createCatalog(db, faults, sleep);
    expect(await catalog.get('bananas')).toMatchObject({ id: 'bananas', name: 'Bananas', currency: 'EUR' });
    expect(await catalog.get('no-such-product')).toBeUndefined();
  });

  it('lists every product in the database', async () => {
    const catalog = createCatalog(db, faults, sleep);
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM products').get() as { n: number };
    expect((await catalog.list()).length).toBe(n);
  });

  it('reads the database on every call', async () => {
    const catalog = createCatalog(db, faults, sleep);
    expect(await catalog.get('late-addition')).toBeUndefined();
    addProduct(db, 'late-addition', 'Late addition');
    expect((await catalog.get('late-addition'))?.name).toBe('Late addition');
  });

  it('searches names ignoring case', async () => {
    const catalog = createCatalog(db, faults, sleep);
    const ids = (await catalog.search('BaNaN')).map((p) => p.id);
    expect(ids).toContain('bananas');
    for (const p of await catalog.search('BaNaN')) expect(p.name.toLowerCase()).toContain('banan');
  });

  it('treats % and _ in the query literally', async () => {
    addProduct(db, 'percent', '50% rye');
    addProduct(db, 'underscore', 'rye_bread');
    const catalog = createCatalog(db, faults, sleep);
    expect((await catalog.search('%')).map((p) => p.id)).toEqual(['percent']);
    expect((await catalog.search('_')).map((p) => p.id)).toEqual(['underscore']);
    expect(await catalog.search('5_%')).toEqual([]);
  });

  it('records one catalog.query span per call with the SQLite attributes', async () => {
    const catalog = createCatalog(db, faults, sleep);
    await catalog.get('bananas');
    await catalog.list();
    await catalog.search('a');
    const spans = exporter.getFinishedSpans();
    expect(spans.map((s) => s.name)).toEqual(['catalog.query', 'catalog.query', 'catalog.query']);
    for (const s of spans) {
      expect(s.attributes).toMatchObject({ 'db.system.name': 'sqlite', 'db.operation.name': 'SELECT' });
    }
  });

  it('does not sleep while slow-db is off', async () => {
    const catalog = createCatalog(db, faults, sleep);
    await catalog.get('bananas');
    await catalog.list();
    await catalog.search('a');
    expect(sleeps).toEqual([]);
  });

  it('sleeps 2500 ms inside the span on every query while slow-db is on', async () => {
    const catalog = createCatalog(db, faults, sleep);
    faults.set('slow-db', true);
    await catalog.get('bananas');
    await catalog.list();
    await catalog.search('a');
    expect(SLOW_DB_DELAY_MS).toBe(2500);
    expect(sleeps).toEqual([2500, 2500, 2500]);
    expect(sleptInSpan).toEqual([true, true, true]);

    faults.set('slow-db', false);
    await catalog.get('bananas');
    expect(sleeps).toHaveLength(3);
  });
});
