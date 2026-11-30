import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { runChecksCli, type ChecksIo } from '../../src/cli/checks.js';

// Feature: bugfix-and-mcp, Property 1: Compile summary reflects the compile result
// **Validates: Requirements 1.2, 1.5, 1.6**

const ROOT = '/repo';
const FILE = '.kiro/specs/shop/requirements.md';
const BINDINGS_PATH = 'shop/bindings.json';

type Kind =
  | 'latency'
  | 'error-rate'
  | 'sequence'
  | 'unbound-latency'
  | 'unbound-sequence'
  | 'unobservable'
  | 'parse-error'
  | 'ambiguous'
  | 'no-window';

interface Item {
  kind: Kind;
  seconds: number;
  percent: number;
}

interface Expected {
  latency: string[];
  errorRate: string[];
  sequence: string[];
  unobservable: number;
  unbound: { criterion: string; phrase: string }[];
  parseLines: number[];
  compileLines: number[];
}

// Every key is "kx" plus four letters, so all keys normalise to the same length: a clause holding two bound
// keys is ambiguous, and a clause holding one is bound to exactly that key.
const keyArb = fc.stringMatching(/^kx[a-z]{4}$/);

const itemArb: fc.Arbitrary<Item> = fc.record({
  kind: fc.constantFrom<Kind>(
    'latency',
    'error-rate',
    'sequence',
    'unbound-latency',
    'unbound-sequence',
    'unobservable',
    'parse-error',
    'ambiguous',
    'no-window',
  ),
  seconds: fc.integer({ min: 1, max: 600 }),
  percent: fc.integer({ min: 1, max: 50 }),
});

const scenarioArb = fc
  .array(fc.array(itemArb, { minLength: 1, maxLength: 6 }), { minLength: 1, maxLength: 4 })
  .chain((groups) => {
    const count = groups.reduce((n, g) => n + g.length, 0);
    return fc
      .uniqueArray(keyArb, { minLength: 2 * count + 2, maxLength: 2 * count + 2 })
      .map((keys) => ({ groups, keys }));
  });

function build(groups: Item[][], keys: string[]) {
  const lines = ['# Requirements Document', '', '## Requirements', ''];
  const bindings: Record<string, { spanName: string }> = {};
  const bind = (key: string) => (bindings[key] = { spanName: `span.${key}` });
  const expected: Expected = {
    latency: [],
    errorRate: [],
    sequence: [],
    unobservable: 0,
    unbound: [],
    parseLines: [],
    compileLines: [],
  };
  let k = 0;
  const nextKey = () => keys[k++] as string;
  // An unused binding keeps the binding file non-trivial without matching any clause.
  bind(nextKey());

  groups.forEach((items, g) => {
    lines.push(`### Requirement ${g + 1}: Group ${g + 1}`, '', '#### Acceptance Criteria', '');
    items.forEach((item, i) => {
      const criterion = `${g + 1}.${i + 1}`;
      const line = lines.length + 1;
      const a = nextKey();
      const b = nextKey();
      let text: string;
      switch (item.kind) {
        case 'latency':
          bind(a);
          text = `WHEN a shopper opens the ${a}, THE system SHALL respond within ${item.seconds} seconds`;
          expected.latency.push(criterion);
          break;
        case 'error-rate':
          bind(a);
          text = `THE ${a} SHALL keep the failure rate of ${a} calls below ${item.percent}% over any ${item.seconds}-second window`;
          expected.errorRate.push(criterion);
          break;
        case 'sequence':
          bind(a);
          bind(b);
          text = `WHEN an ${a} is placed, THE system SHALL send a ${b} within ${item.seconds} seconds`;
          expected.sequence.push(criterion);
          break;
        case 'unbound-latency':
          text = `WHEN a shopper opens the ${a}, THE system SHALL respond within ${item.seconds} seconds`;
          expected.unbound.push({ criterion, phrase: `a shopper opens the ${a}` });
          break;
        case 'unbound-sequence':
          bind(a);
          text = `WHEN an ${a} is placed, THE system SHALL send a ${b} within ${item.seconds} seconds`;
          expected.unbound.push({ criterion, phrase: `send a ${b}` });
          break;
        case 'unobservable':
          text = 'THE system SHALL show the product name on every page';
          expected.unobservable += 1;
          break;
        case 'parse-error':
          bind(a);
          text = `WHEN a shopper opens the ${a}, THE system respond quickly`;
          expected.parseLines.push(line);
          break;
        case 'ambiguous':
          bind(a);
          bind(b);
          text = `WHEN a shopper opens the ${a} ${b}, THE system SHALL respond within ${item.seconds} seconds`;
          expected.compileLines.push(line);
          break;
        case 'no-window':
          bind(a);
          text = `THE ${a} SHALL keep the failure rate of ${a} calls below ${item.percent}% per minute`;
          expected.compileLines.push(line);
          break;
      }
      lines.push(`${i + 1}. ${text}`, '');
    });
  });

  return {
    markdown: lines.join('\n'),
    bindingsJson: JSON.stringify({ version: '1.0', bindings }),
    expected,
  };
}

function memoryIo(files: Record<string, string>): ChecksIo {
  return {
    cwd: ROOT,
    repoRoot: ROOT,
    readFile(path) {
      const text = files[path];
      if (text === undefined) throw new Error(`ENOENT: no such file or directory, open '${path}'`);
      return text;
    },
    isFile: (path) => Object.hasOwn(files, path),
  };
}

const listed = (criteria: string[]) => (criteria.length === 0 ? 'none' : criteria.join(', '));

describe('Property 1: Compile summary reflects the compile result', () => {
  it('lists every check, the unobservable count, every unbound phrase and error, and exits 1 only on errors', () => {
    fc.assert(
      fc.property(scenarioArb, ({ groups, keys }) => {
        const { markdown, bindingsJson, expected } = build(groups, keys);
        const outcome = runChecksCli(
          [FILE],
          memoryIo({
            [`${ROOT}/${FILE}`]: markdown,
            [`${ROOT}/spec-bindings.json`]: JSON.stringify({ shop: BINDINGS_PATH }),
            [`${ROOT}/${BINDINGS_PATH}`]: bindingsJson,
          }),
        );
        const out = outcome.stdout;

        expect(outcome.stderr).toEqual([]);
        expect(out[0]).toBe(`compiled ${FILE} with ${BINDINGS_PATH}`);
        expect(out).toContain(`latency checks: ${listed(expected.latency)}`);
        expect(out).toContain(`error-rate checks: ${listed(expected.errorRate)}`);
        expect(out).toContain(`sequence checks: ${listed(expected.sequence)}`);
        expect(out).toContain(`unobservable requirements: ${expected.unobservable}`);

        if (expected.unbound.length === 0) {
          expect(out).toContain('unbound phrases: none');
        } else {
          const start = out.indexOf('unbound phrases:');
          expect(start).toBeGreaterThan(0);
          const phraseLines = out.slice(start + 1, start + 1 + expected.unbound.length);
          expect(phraseLines).toEqual(
            expected.unbound.map((u) => `  ${JSON.stringify(u.phrase)} (criterion ${u.criterion})`),
          );
        }

        const parseAt = out.indexOf(`parse errors: ${expected.parseLines.length}`);
        const compileAt = out.indexOf(`compile errors: ${expected.compileLines.length}`);
        expect(parseAt).toBeGreaterThan(0);
        expect(compileAt).toBe(parseAt + 1 + expected.parseLines.length);
        expect(out).toHaveLength(compileAt + 1 + expected.compileLines.length);
        out.slice(parseAt + 1, compileAt).forEach((l, i) => {
          expect(l.startsWith(`  parse error in ${FILE}:${expected.parseLines[i]}: `)).toBe(true);
        });
        out.slice(compileAt + 1).forEach((l, i) => {
          expect(l.startsWith(`  compile error in ${FILE}:${expected.compileLines[i]}: `)).toBe(true);
        });

        const failed = expected.parseLines.length + expected.compileLines.length > 0;
        expect(outcome.exitCode).toBe(failed ? 1 : 0);
      }),
      { numRuns: 100 },
    );
  });
});
