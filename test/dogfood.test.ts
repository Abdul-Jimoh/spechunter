import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseRequirements, parseRequirementStatement } from '../src/ears/parser.js';
import { prettyPrint } from '../src/ears/pretty-printer.js';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const specsDir = join(repoRoot, '.kiro', 'specs');

// Bugfix specs keep their EARS in bugfix.md, whose "current behaviour" lines are deliberately
// not SHALL statements, so only requirements.md files are held to the dogfooding property.
const specFiles = readdirSync(specsDir, { recursive: true, encoding: 'utf8' })
  .filter(path => path.split(/[\\/]/).pop() === 'requirements.md')
  .map(path => join(specsDir, path))
  .sort();

describe('Dogfooding: this repository\'s own specs', () => {
  it('finds at least one requirements.md', () => {
    expect(specFiles.length).toBeGreaterThan(0);
  });

  describe.each(specFiles.map(file => [relative(repoRoot, file), file]))('%s', (_name, file) => {
    const markdown = readFileSync(file, 'utf8');
    const result = parseRequirements({ markdown, filePath: file });

    // **Validates: Requirements 3.2**
    it('parses every requirement without errors', () => {
      expect(result.errors).toEqual([]);
      expect(result.requirements.length).toBeGreaterThan(0);
    });

    it('sends FOR ALL property lines to skipped, not errors', () => {
      const lines = markdown.split('\n');
      const propertyLines = lines
        .map((line, i) => ({ lineNumber: i + 1, text: line.trim() }))
        .filter(({ text }) => /^\d+\.\s*FOR ALL\s/.test(text) && /\bSHALL\b/.test(text));
      expect(result.skipped).toEqual(propertyLines.map(l => ({ ...l, reason: 'property' })));
    });

    // **Validates: Requirements 3.3**
    it('round-trips every parsed requirement', () => {
      for (const req of result.requirements) {
        const printed = prettyPrint(req);
        const reparsed = parseRequirementStatement(printed, req.metadata.lineNumber);
        const where = `line ${req.metadata.lineNumber}: ${req.metadata.sourceText}\nprinted: ${printed}`;
        if ('type' in reparsed) {
          throw new Error(`${where}\nreparse failed: ${reparsed.message}`);
        }
        expect(reparsed.pattern, where).toBe(req.pattern);
        expect(reparsed.clauses, where).toEqual(req.clauses);
      }
    });
  });
});
