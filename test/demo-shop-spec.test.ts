import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseRequirements } from '../src/ears/parser.js';
import { loadBindings } from '../src/checks/bindings.js';
import { compileRequirements } from '../src/checks/compiler.js';
import { FAULT_MAP_FILE, FAULT_NAMES, loadFaultMap } from '../src/site/faults.js';
import { specNameOf } from '../src/spec-name.js';
import { FAULT_NAMES as SHOP_FAULT_NAMES } from '../demo/shop/src/faults.js';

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

  // **Validates: Requirements 11.14** (interface spec)
  it('maps each fault switch in the Fault_Map to a Held_Check of the matching shape', () => {
    const faultMap = loadFaultMap(join(repoRoot, FAULT_MAP_FILE));
    const expectedShape = { 'slow-db': 'latency', 'payment-failure': 'error-rate', 'skip-email': 'sequence' } as const;
    expect(Object.keys(faultMap).sort()).toEqual([...SHOP_FAULT_NAMES].sort());
    expect([...FAULT_NAMES].sort()).toEqual([...SHOP_FAULT_NAMES].sort());
    for (const name of SHOP_FAULT_NAMES) {
      const { spec, criterion } = faultMap[name]!;
      const held = compiled.checks.filter(
        check => specNameOf(check.metadata.filePath ?? '') === spec && check.metadata.criterionNumber === criterion,
      );
      expect(held.map(check => check.type), name).toEqual([expectedShape[name]]);
    }
  });

  it('gives each fault in the Fault_Map its requirement title and switch label', () => {
    const faultMap = loadFaultMap(join(repoRoot, FAULT_MAP_FILE));
    expect(
      Object.fromEntries(Object.entries(faultMap).map(([name, e]) => [name, [e.criterion, e.title, e.switchLabel]])),
    ).toEqual({
      'slow-db': ['6.1', 'Product page speed', 'Slow down the database'],
      'payment-failure': ['6.2', 'Card payments', 'Make payments fail'],
      'skip-email': ['6.3', 'Order confirmation email', 'Stop sending emails'],
    });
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
