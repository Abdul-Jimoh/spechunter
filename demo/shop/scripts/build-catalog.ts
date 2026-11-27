import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { asyncBufferFromFile, parquetReadObjects } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';
import { buildCatalog, EXCLUDED_CATEGORIES, type CatalogProduct, type PriceRecord } from '../src/catalog-build.js';

export const SNAPSHOT_REVISION = 'b243714295718f14e339e347734459650cdef0e3';
export const SNAPSHOT_SHA256 = '7090383c19fb274a99de160d5d2cbf65777fc84705407cd6fb78d5113fb9a8cc';
export const SNAPSHOT_URL =
  `https://huggingface.co/datasets/openfoodfacts/open-prices/resolve/${SNAPSHOT_REVISION}/prices.parquet`;

export const CATALOG_SIZE = 50;
export const MIN_RECORDS = 20;

const COLUMNS = [
  'product_code',
  'category_tag',
  'price',
  'price_without_discount',
  'price_per',
  'currency',
  'date',
] as const;

export interface SeedFile {
  source: {
    dataset: string;
    url: string;
    revision: string;
    snapshotDate: string;
    sha256: string;
    licence: string;
    excludedCategories: { tag: string; reason: string }[];
  };
  products: CatalogProduct[];
}

export class DigestMismatchError extends Error {
  constructor(
    readonly path: string,
    readonly expected: string,
    readonly actual: string,
  ) {
    super(`SHA-256 of ${path} is ${actual}, expected ${expected}`);
    this.name = 'DigestMismatchError';
  }
}

/** Walks up from this module to the shop package, so paths work from `scripts/` and from `dist/scripts/`. */
export function shopRoot(from: string = dirname(fileURLToPath(import.meta.url))): string {
  let dir = from;
  while (!existsSync(join(dir, 'package.json'))) {
    const parent = dirname(dir);
    if (parent === dir) throw new Error(`no package.json above ${from}`);
    dir = parent;
  }
  return dir;
}

export async function sha256OfFile(path: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

/** Throws DigestMismatchError unless the file's SHA-256 equals `expected`. */
export async function verifyDigest(path: string, expected: string): Promise<void> {
  const actual = await sha256OfFile(path);
  if (actual !== expected.toLowerCase()) throw new DigestMismatchError(path, expected, actual);
}

function toStringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function toNumberOrNull(value: unknown): number | null {
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string' && value.trim() !== '') return Number(value);
  return null;
}

function toIsoDate(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

export function toPriceRecord(row: Record<string, unknown>): PriceRecord {
  return {
    productCode: toStringOrNull(row['product_code']),
    categoryTag: toStringOrNull(row['category_tag']),
    price: toNumberOrNull(row['price']),
    priceWithoutDiscount: toNumberOrNull(row['price_without_discount']),
    pricePer: toStringOrNull(row['price_per']),
    currency: toStringOrNull(row['currency']),
    date: toIsoDate(row['date']),
  };
}

export async function readPriceRecords(snapshotPath: string): Promise<PriceRecord[]> {
  const file = await asyncBufferFromFile(snapshotPath);
  const rows = await parquetReadObjects({ file, columns: [...COLUMNS], compressors });
  return rows.map(toPriceRecord);
}

export function seedFile(products: CatalogProduct[], sha256: string = SNAPSHOT_SHA256): SeedFile {
  return {
    source: {
      dataset: 'Open Prices (openfoodfacts/open-prices)',
      url: 'https://huggingface.co/datasets/openfoodfacts/open-prices',
      revision: SNAPSHOT_REVISION,
      snapshotDate: '2026-11-23',
      sha256,
      licence: 'ODbL-1.0',
      excludedCategories: EXCLUDED_CATEGORIES.map(({ tag, reason }) => ({ tag, reason })),
    },
    products,
  };
}

/**
 * Checks the snapshot's digest before parsing it, then writes the seed file. On a mismatch it throws before
 * anything is written. The seed file is written to a temporary name and renamed, so a failed parse leaves no
 * partial file either.
 */
export async function buildSeedFile(options: {
  snapshotPath: string;
  outputPath: string;
  expectedSha256?: string;
}): Promise<SeedFile> {
  const expected = options.expectedSha256 ?? SNAPSHOT_SHA256;
  await verifyDigest(options.snapshotPath, expected);
  const records = await readPriceRecords(options.snapshotPath);
  const products = buildCatalog(records, {
    size: CATALOG_SIZE,
    minRecords: MIN_RECORDS,
    exclude: EXCLUDED_CATEGORIES,
  });
  const seed = seedFile(products, expected);
  await mkdir(dirname(options.outputPath), { recursive: true });
  const partial = `${options.outputPath}.part`;
  await writeFile(partial, `${JSON.stringify(seed, null, 2)}\n`);
  await rename(partial, options.outputPath);
  return seed;
}

/** Downloads the snapshot unless a cached copy exists. The digest is checked afterwards, by `buildSeedFile`. */
export async function ensureSnapshot(cachePath: string, url: string = SNAPSHOT_URL): Promise<void> {
  if (existsSync(cachePath)) return;
  await mkdir(dirname(cachePath), { recursive: true });
  const response = await fetch(url);
  if (!response.ok || response.body === null) {
    throw new Error(`download of ${url} failed with status ${response.status}`);
  }
  const partial = `${cachePath}.part`;
  try {
    await pipeline(Readable.fromWeb(response.body as WebReadableStream<Uint8Array>), createWriteStream(partial));
    await rename(partial, cachePath);
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }
}

async function main(): Promise<void> {
  const root = shopRoot();
  const cachePath = join(root, 'var', 'cache', `prices-${SNAPSHOT_REVISION}.parquet`);
  const outputPath = join(root, 'data', 'catalog.json');
  console.log(`snapshot: ${cachePath}`);
  await ensureSnapshot(cachePath);
  try {
    const seed = await buildSeedFile({ snapshotPath: cachePath, outputPath });
    console.log(`wrote ${seed.products.length} products to ${outputPath}`);
  } catch (error) {
    if (error instanceof DigestMismatchError) {
      console.error(`${error.message}; no seed file written. Delete the cached file to download it again.`);
      process.exitCode = 1;
      return;
    }
    throw error;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
