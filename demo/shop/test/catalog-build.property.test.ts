import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { buildCatalog, type CatalogProduct, type PriceRecord } from '../src/catalog-build.js';

const priceArb = fc.oneof(
  fc.integer({ min: 1, max: 2_000 }).map((cents) => cents / 100),
  fc.double({ min: 0.001, max: 50, noNaN: true }),
  fc.constantFrom(0, -1.5, Number.NaN, Number.POSITIVE_INFINITY),
);

const recordArb: fc.Arbitrary<PriceRecord> = fc.record({
  productCode: fc.constantFrom<string | null>(null, null, null, '', '3017620422003'),
  categoryTag: fc.constantFrom<string | null>(
    'en:bananas',
    'en:apples',
    'en:yellow-onions',
    'en:leeks',
    'fr:pommes',
    'bananas',
    null,
  ),
  price: fc.option(priceArb, { freq: 8 }),
  priceWithoutDiscount: fc.option(priceArb, { freq: 1 }),
  pricePer: fc.constantFrom<string | null>('KILOGRAM', 'UNIT', 'KILOGRAM', 'UNIT', 'LITER', null),
  currency: fc.constantFrom<string | null>('EUR', 'EUR', 'EUR', 'USD', 'eur', null),
  date: fc
    .integer({ min: Date.UTC(2023, 0, 1), max: Date.UTC(2026, 10, 22) })
    .map((ms) => new Date(ms).toISOString().slice(0, 10)),
});

const optionsArb = fc.record({
  size: fc.integer({ min: 0, max: 6 }),
  minRecords: fc.integer({ min: 0, max: 4 }),
});

function positive(value: number | null): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** Records Requirement 2.2 allows: unbranded, `en:` tag, EUR, positive price, per kilogram or per item. */
function allowed(record: PriceRecord): boolean {
  return (
    record.productCode === null &&
    typeof record.categoryTag === 'string' &&
    record.categoryTag.startsWith('en:') &&
    record.currency === 'EUR' &&
    positive(record.price) &&
    (record.pricePer === 'KILOGRAM' || record.pricePer === 'UNIT')
  );
}

function effectivePrice(record: PriceRecord): number {
  return positive(record.priceWithoutDiscount) ? record.priceWithoutDiscount : (record.price as number);
}

interface Expected {
  unit: 'kg' | 'item';
  priceCents: number;
  recordCount: number;
  firstDate: string;
  lastDate: string;
}

function expectedFor(records: readonly PriceRecord[], tag: string): Expected {
  const inCategory = records.filter((r) => allowed(r) && r.categoryTag === tag);
  const kg = inCategory.filter((r) => r.pricePer === 'KILOGRAM');
  const items = inCategory.filter((r) => r.pricePer === 'UNIT');
  const behind = kg.length >= items.length ? kg : items;
  const prices = behind.map(effectivePrice).sort((a, b) => a - b);
  const n = prices.length;
  const median = n % 2 === 1 ? prices[(n - 1) / 2]! : (prices[n / 2 - 1]! + prices[n / 2]!) / 2;
  const dates = behind.map((r) => r.date).sort();
  return {
    unit: behind === kg ? 'kg' : 'item',
    priceCents: Math.round(median * 100),
    recordCount: n,
    firstDate: dates[0]!,
    lastDate: dates[n - 1]!,
  };
}

function expectedIds(records: readonly PriceRecord[], size: number, minRecords: number): string[] {
  const tags = [...new Set(records.filter(allowed).map((r) => r.categoryTag as string))];
  return tags
    .map((tag) => ({ id: tag.slice(3), count: expectedFor(records, tag).recordCount }))
    .filter((c) => c.count >= minRecords)
    .sort((a, b) => b.count - a.count || (a.id < b.id ? -1 : 1))
    .slice(0, size)
    .map((c) => c.id);
}

// Feature: demo-shop, Property 1: The catalog is exactly the median of the right records
// **Validates: Requirements 2.2, 2.3, 2.4, 2.5**
describe('Property 1: The catalog is exactly the median of the right records', () => {
  it('prices each product at the median of its kept records in the most common unit', () => {
    fc.assert(
      fc.property(fc.array(recordArb, { maxLength: 60 }), optionsArb, (records, { size, minRecords }) => {
        const catalog = buildCatalog(records, { size, minRecords, exclude: [] });

        expect(catalog.map((p) => p.id)).toEqual(expectedIds(records, size, minRecords));

        for (const product of catalog) {
          const tag = `en:${product.id}`;
          const sources = records.filter((r) => r.categoryTag === tag);
          // A product only exists if at least one allowed record backs it.
          expect(sources.some(allowed)).toBe(true);

          const expected = expectedFor(records, tag);
          expect(product).toEqual<CatalogProduct>({
            id: product.id,
            name: product.name,
            currency: 'EUR',
            ...expected,
          });
          expect(product.recordCount).toBeGreaterThanOrEqual(minRecords);
        }
      }),
      { numRuns: 200 },
    );
  });
});

// Feature: demo-shop, Property 2: The catalog does not depend on record order
// **Validates: Requirements 2.4, 2.5**
describe('Property 2: The catalog does not depend on record order', () => {
  it('returns the same products in the same order for any permutation of the records', () => {
    const recordsAndPermutationArb = fc
      .array(recordArb, { maxLength: 60 })
      .chain((records) =>
        fc.tuple(
          fc.constant(records),
          fc.shuffledSubarray(records, { minLength: records.length, maxLength: records.length }),
        ),
      );
    fc.assert(
      fc.property(recordsAndPermutationArb, optionsArb, ([records, permuted], { size, minRecords }) => {
        const options = { size, minRecords, exclude: [] };
        expect(buildCatalog(permuted, options)).toEqual(buildCatalog(records, options));
      }),
      { numRuns: 200 },
    );
  });
});

const EXCLUDABLE_TAGS = ['en:allium-neapolitanum', 'en:bananas', 'en:apples', 'en:leeks'] as const;
const ABSENT_TAGS = ['en:not-in-records', 'fr:pommes', 'allium-neapolitanum'] as const;

/** Allowed records for one tag, enough of them that the category ranks near the top by record count. */
function heavyCategoryArb(tag: string): fc.Arbitrary<PriceRecord[]> {
  return fc.array(
    fc.record({
      productCode: fc.constant(null),
      categoryTag: fc.constant(tag),
      price: fc.integer({ min: 1, max: 2_000 }).map((cents) => cents / 100),
      priceWithoutDiscount: fc.option(fc.integer({ min: 1, max: 2_000 }).map((cents) => cents / 100), { freq: 4 }),
      pricePer: fc.constantFrom<string | null>('KILOGRAM', 'UNIT'),
      currency: fc.constant<string | null>('EUR'),
      date: fc
        .integer({ min: Date.UTC(2023, 0, 1), max: Date.UTC(2026, 10, 22) })
        .map((ms) => new Date(ms).toISOString().slice(0, 10)),
    }),
    { minLength: 10, maxLength: 30 },
  );
}

const recordsWithExclusionArb = fc
  .tuple(
    fc.array(recordArb, { maxLength: 60 }),
    fc.subarray([...EXCLUDABLE_TAGS]),
    fc.subarray([...EXCLUDABLE_TAGS, ...ABSENT_TAGS]),
  )
  .chain(([base, heavyTags, excludeTags]) =>
    fc
      .tuple(fc.constant(base), ...heavyTags.map(heavyCategoryArb))
      .chain(([b, ...heavy]) =>
        fc.tuple(
          fc.shuffledSubarray([...b, ...heavy.flat()], {
            minLength: b.length + heavy.flat().length,
            maxLength: b.length + heavy.flat().length,
          }),
          fc.constant(excludeTags.map((tag) => ({ tag, reason: 'test exclusion' }))),
        ),
      ),
  );

// Feature: demo-shop, Property 10: Excluded categories never appear
// **Validates: Requirements 2.13**
describe('Property 10: Excluded categories never appear', () => {
  it('drops excluded categories before ranking, as if their records were never there', () => {
    fc.assert(
      fc.property(recordsWithExclusionArb, optionsArb, ([records, exclude], { size, minRecords }) => {
        const catalog = buildCatalog(records, { size, minRecords, exclude });
        const excludedTags = new Set<string>(exclude.map((category) => category.tag));

        for (const product of catalog) {
          expect(excludedTags.has(`en:${product.id}`)).toBe(false);
        }

        const prefiltered = records.filter((r) => r.categoryTag === null || !excludedTags.has(r.categoryTag));
        expect(catalog).toEqual(buildCatalog(prefiltered, { size, minRecords, exclude: [] }));
      }),
      { numRuns: 200 },
    );
  });

  it('keeps an excluded category out even when it would rank first', () => {
    const heavy: PriceRecord[] = Array.from({ length: 30 }, (_, i) => ({
      productCode: null,
      categoryTag: 'en:allium-neapolitanum',
      price: 1 + i / 100,
      priceWithoutDiscount: null,
      pricePer: 'KILOGRAM',
      currency: 'EUR',
      date: '2026-01-01',
    }));
    const other: PriceRecord = { ...heavy[0]!, categoryTag: 'en:garlic' };
    const catalog = buildCatalog([...heavy, other], {
      size: 1,
      minRecords: 1,
      exclude: [{ tag: 'en:allium-neapolitanum', reason: 'likely mis-tagged garlic' }],
    });
    expect(catalog.map((p) => p.id)).toEqual(['garlic']);
  });
});
