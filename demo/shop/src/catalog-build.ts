/** One Open Prices record, reduced to the Parquet columns the Catalog_Builder reads. */
export interface PriceRecord {
  productCode: string | null;
  categoryTag: string | null;
  price: number | null;
  priceWithoutDiscount: number | null;
  pricePer: string | null;
  currency: string | null;
  /** ISO date, UTC. */
  date: string;
}

export interface CatalogProduct {
  /** Category tag without the `en:` prefix, e.g. `yellow-onions`. */
  id: string;
  name: string;
  /** Median price of the Sold_Quantity, rounded to the cent. */
  priceCents: number;
  currency: 'EUR';
  unit: 'kg' | 'item';
  recordCount: number;
  firstDate: string;
  lastDate: string;
}

export interface ExcludedCategory {
  readonly tag: string;
  readonly reason: string;
}

export interface BuildCatalogOptions {
  size: number;
  minRecords: number;
  exclude: readonly ExcludedCategory[];
}

export const EXCLUDED_CATEGORIES = [
  { tag: 'en:allium-neapolitanum', reason: 'likely mis-tagged garlic' },
] as const;

type Unit = 'KILOGRAM' | 'UNIT';

interface KeptRecord {
  categoryTag: string;
  unit: Unit;
  price: number;
  date: string;
}

const TAG_PREFIX = 'en:';

function isPositive(value: number | null): value is number {
  return value !== null && Number.isFinite(value) && value > 0;
}

function keep(record: PriceRecord): KeptRecord | undefined {
  if (record.productCode !== null) return undefined;
  if (record.categoryTag === null || !record.categoryTag.startsWith(TAG_PREFIX)) return undefined;
  if (record.currency !== 'EUR') return undefined;
  if (!isPositive(record.price)) return undefined;
  if (record.pricePer !== 'KILOGRAM' && record.pricePer !== 'UNIT') return undefined;
  const price = isPositive(record.priceWithoutDiscount) ? record.priceWithoutDiscount : record.price;
  return { categoryTag: record.categoryTag, unit: record.pricePer, price, date: record.date };
}

function median(sorted: readonly number[]): number {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function nameFromTag(tag: string): string {
  const words = tag.slice(TAG_PREFIX.length).replace(/-/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function buildProduct(tag: string, records: readonly KeptRecord[]): CatalogProduct {
  let kilograms = 0;
  let units = 0;
  for (const record of records) {
    if (record.unit === 'KILOGRAM') kilograms++;
    else units++;
  }
  const unit: Unit = kilograms >= units ? 'KILOGRAM' : 'UNIT';
  const behind = records.filter((record) => record.unit === unit);
  const prices = behind.map((record) => record.price).sort((a, b) => a - b);
  let firstDate = behind[0]!.date;
  let lastDate = firstDate;
  for (const record of behind) {
    if (record.date < firstDate) firstDate = record.date;
    if (record.date > lastDate) lastDate = record.date;
  }
  return {
    id: tag.slice(TAG_PREFIX.length),
    name: nameFromTag(tag),
    priceCents: Math.round(median(prices) * 100),
    currency: 'EUR',
    unit: unit === 'KILOGRAM' ? 'kg' : 'item',
    recordCount: behind.length,
    firstDate,
    lastDate,
  };
}

/**
 * Builds the Catalog from Open Prices records: one product per unbranded `en:` category, priced at the median of
 * its EUR records in the category's most common unit. Pure, so the seed file can be rebuilt and property-tested.
 */
export function buildCatalog(records: readonly PriceRecord[], options: BuildCatalogOptions): CatalogProduct[] {
  const excluded = new Set(options.exclude.map((category) => category.tag));
  const groups = new Map<string, KeptRecord[]>();
  for (const record of records) {
    const kept = keep(record);
    if (kept === undefined || excluded.has(kept.categoryTag)) continue;
    const group = groups.get(kept.categoryTag);
    if (group === undefined) groups.set(kept.categoryTag, [kept]);
    else group.push(kept);
  }

  const products: CatalogProduct[] = [];
  for (const [tag, group] of groups) {
    const product = buildProduct(tag, group);
    if (product.recordCount >= options.minRecords) products.push(product);
  }
  products.sort((a, b) => b.recordCount - a.recordCount || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return products.slice(0, Math.max(0, options.size));
}
