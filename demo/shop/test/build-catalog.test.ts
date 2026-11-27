import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildSeedFile,
  DigestMismatchError,
  seedFile,
  SNAPSHOT_SHA256,
  verifyDigest,
} from '../scripts/build-catalog.js';
import { EXCLUDED_CATEGORIES } from '../src/catalog-build.js';

describe('catalog builder digest check', () => {
  let dir: string;
  let snapshotPath: string;
  let digest: string;
  const bytes = Buffer.from('PAR1 stand-in snapshot bytes PAR1');

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'build-catalog-'));
    snapshotPath = join(dir, 'prices.parquet');
    await writeFile(snapshotPath, bytes);
    digest = createHash('sha256').update(bytes).digest('hex');
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('accepts a file whose SHA-256 matches', async () => {
    await expect(verifyDigest(snapshotPath, digest)).resolves.toBeUndefined();
  });

  it('stops the build and writes no seed file when one byte changes', async () => {
    const changed = Buffer.from(bytes);
    changed[5] = changed[5]! ^ 0xff;
    await writeFile(snapshotPath, changed);
    const outputPath = join(dir, 'data', 'catalog.json');

    await expect(buildSeedFile({ snapshotPath, outputPath, expectedSha256: digest })).rejects.toBeInstanceOf(
      DigestMismatchError,
    );
    expect(existsSync(outputPath)).toBe(false);
    expect(existsSync(`${outputPath}.part`)).toBe(false);
  });

  it('rejects the stand-in file against the pinned snapshot digest', async () => {
    const outputPath = join(dir, 'catalog.json');
    await expect(buildSeedFile({ snapshotPath, outputPath })).rejects.toThrow(SNAPSHOT_SHA256);
    expect(existsSync(outputPath)).toBe(false);
  });
});

describe('seed file source block', () => {
  it('lists every excluded category with its reason', () => {
    const seed = seedFile([]);
    expect(seed.source.excludedCategories).toEqual(EXCLUDED_CATEGORIES.map(({ tag, reason }) => ({ tag, reason })));
    expect(seed.source.licence).toBe('ODbL-1.0');
    expect(seed.source.sha256).toBe(SNAPSHOT_SHA256);
  });
});

describe('NOTICE.txt', () => {
  it('states the ODbL derivative and carries the attribution text', async () => {
    const notice = await readFile(new URL('../data/NOTICE.txt', import.meta.url), 'utf8');
    expect(notice).toContain('derivative database');
    expect(notice).toContain(
      'Contains data from Open Prices (https://prices.openfoodfacts.org), a project of Open Food Facts, available ' +
        'under the Open Database License (ODbL) 1.0 (https://opendatacommons.org/licenses/odbl/1.0/).',
    );
  });
});
