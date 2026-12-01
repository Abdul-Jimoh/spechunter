import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { zipArchive } from '../../src/site/archive.js';
import { readZip } from './zip-reader.js';

const FOLDER = 'fix-demo-shop-6-2-violation-7';
const MD = `# Bugfix Requirements Document\n\n${'The shop SHALL charge the card. '.repeat(40)}\n`;
const CONFIG = '{"specId": "x", "workflowType": "requirements-first", "specType": "bugfix"}\n';

function specArchive(): Buffer {
  return zipArchive([
    { name: `.kiro/specs/${FOLDER}/bugfix.md`, data: Buffer.from(MD) },
    { name: `.kiro/specs/${FOLDER}/.config.kiro`, data: Buffer.from(CONFIG) },
  ]);
}

function hasUnzip(): boolean {
  try {
    execFileSync('unzip', ['-v'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe('zipArchive', () => {
  it('holds exactly the given paths with their bytes (9.8)', () => {
    const files = readZip(specArchive());
    expect(files.map((f) => f.name)).toEqual([`.kiro/specs/${FOLDER}/bugfix.md`, `.kiro/specs/${FOLDER}/.config.kiro`]);
    expect(files[0]!.data.toString()).toBe(MD);
    expect(files[1]!.data.toString()).toBe(CONFIG);
    // The repetitive markdown shrinks, so it is deflated.
    expect(files[0]!.method).toBe(8);
  });

  it('stores data that deflating would not shrink', () => {
    const noise = randomBytes(256);
    const [file] = readZip(zipArchive([{ name: 'noise.bin', data: noise }]));
    expect(file!.method).toBe(0);
    expect(file!.data.equals(noise)).toBe(true);
  });

  it('writes an empty archive and an empty file', () => {
    expect(readZip(zipArchive([]))).toEqual([]);
    const [file] = readZip(zipArchive([{ name: 'empty', data: Buffer.alloc(0) }]));
    expect(file!.data.length).toBe(0);
  });

  it.skipIf(!hasUnzip())('passes the system unzip test and lists the two paths', () => {
    const dir = mkdtempSync(join(tmpdir(), 'site-archive-'));
    try {
      const path = join(dir, `${FOLDER}.zip`);
      writeFileSync(path, specArchive());
      execFileSync('unzip', ['-tq', path]);
      const listed = execFileSync('unzip', ['-Z1', path], { encoding: 'utf8' }).trim().split('\n');
      expect(listed).toEqual([`.kiro/specs/${FOLDER}/bugfix.md`, `.kiro/specs/${FOLDER}/.config.kiro`]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
