import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseRequirements } from '../src/ears/parser.js';
import { loadBindings } from '../src/checks/bindings.js';
import { compileRequirements } from '../src/checks/compiler.js';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const specFile = join(repoRoot, '.kiro', 'specs', 'demo-shop', 'requirements.md');
const bindingsFile = join(repoRoot, 'demo', 'shop', 'bindings.json');

// **Validates: Requirements 9.1, 9.2, 9.3** (demo-shop spec)
describe('The demo shop hunts its own spec', () => {
  const parsed = parseRequirements({ markdown: readFileSync(specFile, 'utf8'), filePath: specFile });
  const bindings = loadBindings(readFileSync(bindingsFile, 'utf8'));
  if ('type' in bindings) throw new Error(`bindings.json: ${bindings.message}`);
  const compiled = compileRequirements({ requirements: parsed.requirements, bindings });

  it('parses the spec with no parse errors', () => {
    expect(parsed.errors).toEqual([]);
    expect(parsed.requirements.length).toBeGreaterThan(3);
  });

  it('compiles exactly three checks, one per hunted criterion, with the right shapes', () => {
    const shapes = compiled.checks
      .map(check => [check.metadata.criterionNumber, check.type])
      .sort(([a], [b]) => String(a).localeCompare(String(b)));
    expect(shapes).toEqual([
      ['6.1', 'latency'],
      ['6.2', 'error-rate'],
      ['6.3', 'sequence'],
    ]);
  });

  it('reports every other criterion as unobservable, with none unbound and no compile errors', () => {
    expect(compiled.unbound).toEqual([]);
    expect(compiled.errors).toEqual([]);
    expect(compiled.unobservable.length + compiled.checks.length).toBe(parsed.requirements.length);
    const hunted = new Set(['6.1', '6.2', '6.3']);
    for (const { requirement } of compiled.unobservable) {
      expect(hunted.has(requirement.metadata.requirementNumber ?? '')).toBe(false);
    }
  });
});
