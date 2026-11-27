import { SpanStatusCode, trace } from '@opentelemetry/api';
import type { CatalogProduct } from './catalog-build.js';
import type { ShopDatabase } from './db.js';
import type { FaultReader } from './faults.js';

export interface Catalog {
  get(id: string): Promise<CatalogProduct | undefined>;
  list(): Promise<CatalogProduct[]>;
  /** Products whose name contains `q`, ignoring case; `%` and `_` are literal. */
  search(q: string): Promise<CatalogProduct[]>;
}

export const SLOW_DB_DELAY_MS = 2500;

const tracer = trace.getTracer('demo-shop');

const COLUMNS = 'id, name, price_cents, currency, unit, record_count, first_date, last_date';
const ORDER = 'ORDER BY record_count DESC, id';

interface ProductRow {
  id: string;
  name: string;
  price_cents: number;
  currency: 'EUR';
  unit: 'kg' | 'item';
  record_count: number;
  first_date: string;
  last_date: string;
}

function toProduct(row: ProductRow): CatalogProduct {
  return {
    id: row.id,
    name: row.name,
    priceCents: row.price_cents,
    currency: row.currency,
    unit: row.unit,
    recordCount: row.record_count,
    firstDate: row.first_date,
    lastDate: row.last_date,
  };
}

/** Catalog reads go to the Shop_Database on every call, so the `slow-db` delay sits in the request path. */
export function createCatalog(db: ShopDatabase, faults: FaultReader, sleep: (ms: number) => Promise<void>): Catalog {
  const byId = db.prepare(`SELECT ${COLUMNS} FROM products WHERE id = ?`);
  const all = db.prepare(`SELECT ${COLUMNS} FROM products ${ORDER}`);
  // instr instead of LIKE so `%` and `_` in the query match themselves.
  const matching = db.prepare(`SELECT ${COLUMNS} FROM products WHERE instr(lower(name), lower(?)) > 0 ${ORDER}`);

  function query<T>(run: () => T): Promise<T> {
    return tracer.startActiveSpan(
      'catalog.query',
      { attributes: { 'db.system.name': 'sqlite', 'db.operation.name': 'SELECT' } },
      async (span) => {
        try {
          if (faults.isOn('slow-db')) await sleep(SLOW_DB_DELAY_MS);
          return run();
        } catch (err) {
          span.recordException(err instanceof Error ? err : String(err));
          span.setStatus({ code: SpanStatusCode.ERROR });
          throw err;
        } finally {
          span.end();
        }
      },
    );
  }

  return {
    get: (id) =>
      query(() => {
        const row = byId.get(id) as ProductRow | undefined;
        return row === undefined ? undefined : toProduct(row);
      }),
    list: () => query(() => (all.all() as unknown as ProductRow[]).map(toProduct)),
    search: (q) => query(() => (matching.all(q) as unknown as ProductRow[]).map(toProduct)),
  };
}
