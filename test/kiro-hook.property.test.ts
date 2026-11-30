import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const hookFile = fileURLToPath(new URL('../.kiro/hooks/recompile-on-save.json', import.meta.url));
const hookJson = JSON.parse(readFileSync(hookFile, 'utf8')) as { hooks: Array<{ matcher?: string }> };
const matcherSource = hookJson.hooks[0]?.matcher;
if (matcherSource === undefined) throw new Error('recompile-on-save.json has no matcher');
const matcher = new RegExp(matcherSource);

const SPECS = '.kiro/specs/';
const SUFFIX = '/requirements.md';

// Oracle written without regular expressions: some `.kiro/specs/` occurrence is followed by one or more
// non-empty folders and then `/requirements.md` at the very end, and the path holds no single quote.
function isRequirementsPath(path: string): boolean {
  if (path.includes("'")) return false;
  if (!path.endsWith(SUFFIX)) return false;
  const end = path.length - SUFFIX.length;
  for (let at = path.indexOf(SPECS); at !== -1; at = path.indexOf(SPECS, at + 1)) {
    const start = at + SPECS.length;
    if (start > end) break;
    const folders = path.slice(start, end).split('/');
    if (folders.every((f) => f.length > 0)) return true;
  }
  return false;
}

const segmentChar = fc.constantFrom('a', 'b', 'z', 'A', '0', '-', '_', '.', ' ', '$', "'");
const segment = fc.string({ unit: segmentChar, minLength: 0, maxLength: 6 });
const quoteFreeSegment = fc.string({
  unit: fc.constantFrom('a', 'b', 'z', 'A', '0', '-', '_', '.', ' ', '$'),
  minLength: 1,
  maxLength: 6,
});
const prefix = fc.array(segment, { maxLength: 3 }).map((s) => (s.length === 0 ? '' : s.join('/') + '/'));
const specsDir = fc.constantFrom('.kiro/specs', 'kiro/specs', '.kiro/spec', '.kiro', 'specs', 'x.kiro/specs');
const fileName = fc.oneof(
  fc.constantFrom(
    'requirements.md',
    'requirements.md.bak',
    'Requirements.md',
    'requirements.mdx',
    'requirements',
    'design.md',
    'tasks.md',
    "requirements'.md",
  ),
  segment,
);
const mixedPath = fc
  .tuple(prefix, specsDir, fc.array(segment, { maxLength: 4 }), fileName)
  .map(([p, d, folders, name]) => [p + d, ...folders, name].join('/'));

describe('Recompile_Hook matcher', () => {
  // Feature: bugfix-and-mcp, Property 2: The recompile matcher matches exactly the requirements paths
  // **Validates: Requirements 2.1**
  it('matches a path exactly when the oracle accepts it', () => {
    fc.assert(
      fc.property(mixedPath, (path) => {
        expect(matcher.test(path)).toBe(isRequirementsPath(path));
      }),
      { numRuns: 300 },
    );
  });

  // Feature: bugfix-and-mcp, Property 2: The recompile matcher matches exactly the requirements paths
  // **Validates: Requirements 2.1**
  it('matches every quote-free requirements path at any folder depth, and none once a quote is added', () => {
    fc.assert(
      fc.property(
        fc.array(quoteFreeSegment, { maxLength: 3 }),
        fc.array(quoteFreeSegment, { minLength: 1, maxLength: 4 }),
        fc.nat(),
        (pre, folders, quoteAt) => {
          const path = [...pre, '.kiro', 'specs', ...folders, 'requirements.md'].join('/');
          expect(isRequirementsPath(path)).toBe(true);
          expect(matcher.test(path)).toBe(true);
          const i = quoteAt % (path.length + 1);
          const quoted = path.slice(0, i) + "'" + path.slice(i);
          expect(matcher.test(quoted)).toBe(false);
        },
      ),
      { numRuns: 200 },
    );
  });
});
