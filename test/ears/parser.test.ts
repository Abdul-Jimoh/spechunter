import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseRequirements, parseRequirementStatement, extractTimingConstraint, determinePattern } from '../../src/ears/parser.js';
import type { RequirementClauses } from '../../src/ears/types.js';

describe('EARS Parser', () => {
  describe('parseRequirementStatement', () => {
    it('should parse ubiquitous pattern', () => {
      const result = parseRequirementStatement('THE system SHALL respond', 1);
      expect('pattern' in result).toBe(true);
      if ('pattern' in result) {
        expect(result.pattern).toBe('ubiquitous');
        expect(result.clauses.system).toBe('system');
        expect(result.clauses.response).toBe('respond');
      }
    });

    it('treats EARS keywords inside double quotes as literal text', () => {
      const text =
        'WHEN a requirement follows the pattern "IF <condition>, THEN THE <system> SHALL <response>", THE EARS_Parser SHALL parse it';
      const result = parseRequirementStatement(text, 1);
      if ('type' in result) throw new Error(result.message);
      expect(result.pattern).toBe('event-driven');
      expect(result.clauses).toEqual({
        when: 'a requirement follows the pattern "IF <condition>, THEN THE <system> SHALL <response>"',
        system: 'EARS_Parser',
        response: 'parse it',
      });
    });

    it('should parse event-driven pattern', () => {
      const result = parseRequirementStatement('WHEN a user logs in, THE system SHALL authenticate', 1);
      expect('pattern' in result).toBe(true);
      if ('pattern' in result) {
        expect(result.pattern).toBe('event-driven');
        expect(result.clauses.when).toBe('a user logs in');
        expect(result.clauses.system).toBe('system');
        expect(result.clauses.response).toBe('authenticate');
      }
    });

    it('should parse state-driven pattern', () => {
      const result = parseRequirementStatement('WHILE in maintenance mode, THE system SHALL reject requests', 1);
      expect('pattern' in result).toBe(true);
      if ('pattern' in result) {
        expect(result.pattern).toBe('state-driven');
        expect(result.clauses.while).toBe('in maintenance mode');
      }
    });

    it('reads lowercase "where" and "while" inside a sentence as text, not as keywords', () => {
      for (const [text, when] of [
        ['WHEN a user saves a draft while offline, THE app SHALL keep it', 'a user saves a draft while offline'],
        ['WHEN a user opens a page where ads are shown, THE app SHALL hide them', 'a user opens a page where ads are shown'],
      ]) {
        const result = parseRequirementStatement(text, 1);
        if ('type' in result) throw new Error(result.message);
        expect(result.pattern, text).toBe('event-driven');
        expect(result.clauses, text).toEqual({ when, system: 'app', response: text.split(' SHALL ')[1] });
      }

      const lower = parseRequirementStatement('where admin mode is on, THE system SHALL show debug info', 1);
      if ('type' in lower) throw new Error(lower.message);
      expect(lower.pattern).toBe('ubiquitous');
      expect(lower.clauses.where).toBeUndefined();
    });

    it('still reads capitalised WHERE and WHILE together as keywords', () => {
      const result = parseRequirementStatement(
        'WHERE sync is enabled, WHILE the device is online, THE app SHALL upload drafts',
        1,
      );
      if ('type' in result) throw new Error(result.message);
      expect(result.pattern).toBe('complex');
      expect(result.clauses).toMatchObject({ where: 'sync is enabled', while: 'the device is online', system: 'app' });
    });

    it('should parse unwanted-event pattern', () => {
      const result = parseRequirementStatement('IF authentication fails, THEN THE system SHALL log the attempt', 1);
      expect('pattern' in result).toBe(true);
      if ('pattern' in result) {
        expect(result.pattern).toBe('unwanted-event');
        expect(result.clauses.if).toBe('authentication fails');
      }
    });

    it('should parse optional-feature pattern', () => {
      const result = parseRequirementStatement('WHERE admin mode is enabled, THE system SHALL show debug info', 1);
      expect('pattern' in result).toBe(true);
      if ('pattern' in result) {
        expect(result.pattern).toBe('optional-feature');
        expect(result.clauses.where).toBe('admin mode is enabled');
      }
    });

    it('should parse complex pattern', () => {
      const result = parseRequirementStatement(
        'WHERE feature flag is on, WHEN a user submits data, THE system SHALL validate',
        1
      );
      expect('pattern' in result).toBe(true);
      if ('pattern' in result) {
        expect(result.pattern).toBe('complex');
        expect(result.clauses.where).toBe('feature flag is on');
        expect(result.clauses.when).toBe('a user submits data');
      }
    });

    it('should return error for missing SHALL keyword', () => {
      const result = parseRequirementStatement('THE system responds', 1);
      expect('type' in result && result.type === 'parse').toBe(true);
      if ('type' in result && result.type === 'parse') {
        expect(result.message).toContain('SHALL');
      }
    });

    it('should extract timing constraints', () => {
      const result = parseRequirementStatement(
        'WHEN a user logs in, THE system SHALL respond within 2 seconds',
        1
      );
      expect('pattern' in result).toBe(true);
      if ('pattern' in result) {
        expect(result.clauses.timingConstraint).toBeDefined();
        expect(result.clauses.timingConstraint?.value).toBe(2);
        expect(result.clauses.timingConstraint?.unit).toBe('s');
      }
    });
  });

  describe('IF without THEN', () => {
    it('returns a parse error with the line number and "requires THEN"', () => {
      const line = 'IF the gateway is down, THE system SHALL retry';
      const result = parseRequirementStatement(line, 7);
      expect(result).toMatchObject({ type: 'parse', lineNumber: 7, context: line });
      if ('type' in result) {
        expect(result.message).toContain('requires THEN');
      }
    });

    it('parses the same line with ", THEN THE" as unwanted-event', () => {
      const result = parseRequirementStatement('IF the gateway is down, THEN THE system SHALL retry', 1);
      expect(result).toMatchObject({
        pattern: 'unwanted-event',
        clauses: { if: 'the gateway is down', system: 'system', response: 'retry' },
      });
    });

    it('does not count a THEN that is only inside double quotes', () => {
      const result = parseRequirementStatement('IF the log says "THEN", THE system SHALL retry', 3);
      expect(result).toMatchObject({ type: 'parse', lineNumber: 3 });
      if ('type' in result) {
        expect(result.message).toContain('requires THEN');
      }
    });

    it('leaves a lowercase leading "if" parsing as before', () => {
      const result = parseRequirementStatement('if the gateway is down, THE system SHALL retry', 1);
      expect(result).toMatchObject({
        pattern: 'ubiquitous',
        clauses: { system: 'system', response: 'retry' },
      });
    });

    it('collects the error in a batch and still parses later lines', () => {
      const markdown = [
        '1. IF the gateway is down, THE system SHALL retry',
        '2. WHEN a user logs in, THE system SHALL greet the user',
      ].join('\n');
      const result = parseRequirements({ markdown });
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toMatchObject({ type: 'parse', lineNumber: 1 });
      expect(result.errors[0].message).toContain('requires THEN');
      expect(result.requirements).toHaveLength(1);
      expect(result.requirements[0]).toMatchObject({ pattern: 'event-driven', metadata: { lineNumber: 2 } });
    });
  });

  describe('extractTimingConstraint', () => {
    it('should extract seconds', () => {
      const constraint = extractTimingConstraint('SHALL respond within 2 seconds');
      expect(constraint).not.toBeNull();
      expect(constraint?.value).toBe(2);
      expect(constraint?.unit).toBe('s');
    });

    it('should extract milliseconds', () => {
      const constraint = extractTimingConstraint('SHALL respond within 500 milliseconds');
      expect(constraint).not.toBeNull();
      expect(constraint?.value).toBe(500);
      expect(constraint?.unit).toBe('ms');
    });

    it('should extract abbreviated units', () => {
      const constraint = extractTimingConstraint('SHALL respond within 100ms');
      expect(constraint).not.toBeNull();
      expect(constraint?.value).toBe(100);
      expect(constraint?.unit).toBe('ms');
    });

    it('should return null for no timing constraint', () => {
      const constraint = extractTimingConstraint('SHALL respond quickly');
      expect(constraint).toBeNull();
    });

    // **Validates: Requirements 1.18**
    it('ignores a timing phrase inside double quotes', () => {
      expect(extractTimingConstraint('SHALL accept phrases like "within 2 seconds"')).toBeNull();
    });

    it('still extracts the same phrase when unquoted', () => {
      expect(extractTimingConstraint('SHALL accept phrases like within 2 seconds')).toEqual({
        value: 2,
        unit: 's',
        rawText: 'within 2 seconds',
      });
    });

    it('picks the unquoted constraint when a quoted example comes first', () => {
      expect(
        extractTimingConstraint('WHEN a phrase like "within 2 seconds" is read, THE parser SHALL respond within 500 ms'),
      ).toEqual({ value: 500, unit: 'ms', rawText: 'within 500 ms' });
    });
  });

  describe('determinePattern', () => {
    it('should identify ubiquitous pattern', () => {
      const clauses: RequirementClauses = {
        system: 'system',
        response: 'respond',
      };
      expect(determinePattern(clauses)).toBe('ubiquitous');
    });

    it('should identify event-driven pattern', () => {
      const clauses: RequirementClauses = {
        when: 'trigger',
        system: 'system',
        response: 'respond',
      };
      expect(determinePattern(clauses)).toBe('event-driven');
    });

    it('should identify complex pattern with multiple clauses', () => {
      const clauses: RequirementClauses = {
        where: 'option',
        when: 'trigger',
        system: 'system',
        response: 'respond',
      };
      expect(determinePattern(clauses)).toBe('complex');
    });
  });

  describe('parseRequirements', () => {
    it('should parse multiple requirements from markdown', () => {
      const markdown = `
# Requirements
1. THE system SHALL respond
2. WHEN a user logs in, THE system SHALL authenticate
`;
      const result = parseRequirements({ markdown });
      expect(result.requirements.length).toBe(2);
      expect(result.errors.length).toBe(0);
    });

    it('should collect errors without stopping', () => {
      const markdown = `
1. THE system SHALL respond
2. THE system responds
3. WHEN triggered, THE system SHALL act
`;
      const result = parseRequirements({ markdown });
      expect(result.requirements.length).toBe(2);
      expect(result.errors.length).toBe(1);
    });

    // Regression: ids came from a module-level counter, so a second parse gave req-3, req-4.
    it('gives the same result, ids included, when the same markdown is parsed twice', () => {
      const markdown = [
        '1. THE system SHALL respond',
        '2. THE system responds',
        '3. FOR ALL inputs, parsing SHALL succeed',
        '4. WHEN triggered, THE system SHALL act within 2 seconds',
      ].join('\n');
      const first = parseRequirements({ markdown, filePath: 'specs/a/requirements.md' });
      const second = parseRequirements({ markdown, filePath: 'specs/a/requirements.md' });
      expect(second).toEqual(first);
      expect(first.requirements.map((r) => r.id)).toEqual(['req-1', 'req-2']);
    });

    it('names a standalone statement by an explicit id, or by its line number', () => {
      expect(parseRequirementStatement('THE system SHALL respond', 7)).toMatchObject({ id: 'req-7' });
      expect(parseRequirementStatement('THE system SHALL respond', 7, 'custom')).toMatchObject({ id: 'custom' });
    });
  });

  // **Validates: Requirements 1.16, 1.17**
  describe('criterion numbers from requirement headings', () => {
    const numbers = (markdown: string) =>
      parseRequirements({ markdown }).requirements.map((r) => [
        r.metadata.lineNumber,
        r.metadata.requirementNumber,
        r.metadata.parentRequirement,
      ]);

    it('numbers criteria under "### Requirement 3: X" as 3.1, 3.2 with parent 3', () => {
      const markdown = [
        '### Requirement 3: X',
        '1. THE system SHALL respond',
        '2. WHEN triggered, THE system SHALL act',
      ].join('\n');
      expect(numbers(markdown)).toEqual([
        [2, '3.1', '3'],
        [3, '3.2', '3'],
      ]);
    });

    it('switches N at the next requirement heading and keeps it across "#### Acceptance Criteria"', () => {
      const markdown = [
        '### Requirement 1: First',
        '#### Acceptance Criteria',
        '1. THE system SHALL respond',
        '### Requirement 2: Second',
        '**User Story:** As a user, I want things.',
        '#### Acceptance Criteria',
        '1. THE system SHALL act',
        '2. THE system SHALL log',
      ].join('\n');
      expect(numbers(markdown)).toEqual([
        [3, '1.1', '1'],
        [7, '2.1', '2'],
        [8, '2.2', '2'],
      ]);
    });

    it('leaves criteria before any requirement heading and after "## Glossary" unnumbered', () => {
      const markdown = [
        '1. THE system SHALL respond',
        '### Requirement 4: Numbered',
        '1. THE system SHALL act',
        '## Glossary',
        '2. THE system SHALL log',
      ].join('\n');
      const { requirements } = parseRequirements({ markdown });
      expect(numbers(markdown)).toEqual([
        [1, undefined, undefined],
        [3, '4.1', '4'],
        [5, undefined, undefined],
      ]);
      expect('requirementNumber' in requirements[0].metadata).toBe(false);
      expect('parentRequirement' in requirements[2].metadata).toBe(false);
    });

    it('does not number parse errors or skipped lines', () => {
      const markdown = [
        '### Requirement 5: Mixed',
        '1. THE system responds',
        '2. FOR ALL inputs, parsing SHALL succeed',
        '3. THE system SHALL act',
      ].join('\n');
      const result = parseRequirements({ markdown });
      expect(result.errors).toEqual([
        { type: 'parse', message: "Missing required keyword 'SHALL'", lineNumber: 2, context: '1. THE system responds' },
      ]);
      expect(result.skipped).toEqual([
        { lineNumber: 3, text: '2. FOR ALL inputs, parsing SHALL succeed', reason: 'property' },
      ]);
      expect(numbers(markdown)).toEqual([[4, '5.3', '5']]);
    });
  });

  describe('property lines (FOR ALL … SHALL …)', () => {
    it('skips a single FOR ALL line with reason "property"', () => {
      const markdown = '1. FOR ALL inputs, parsing SHALL succeed';
      const result = parseRequirements({ markdown });
      expect(result.requirements).toEqual([]);
      expect(result.errors).toEqual([]);
      expect(result.skipped).toEqual([
        { lineNumber: 1, text: '1. FOR ALL inputs, parsing SHALL succeed', reason: 'property' },
      ]);
    });

    it('skips FOR ALL lines between normal requirements, including one with a THE clause', () => {
      const markdown = [
        '1. THE system SHALL respond',
        '2. FOR ALL valid objects, printing then parsing SHALL give an equal object',
        '3. WHEN a user logs in, THE system SHALL authenticate',
        '4. FOR ALL specs in this repository, THE EARS_Parser SHALL parse them',
      ].join('\n');
      const result = parseRequirements({ markdown });
      expect(result.errors).toEqual([]);
      expect(result.requirements.map((r) => [r.pattern, r.metadata.lineNumber, r.clauses.response])).toEqual([
        ['ubiquitous', 1, 'respond'],
        ['event-driven', 3, 'authenticate'],
      ]);
      expect(result.skipped.map((s) => s.lineNumber)).toEqual([2, 4]);
    });

    it('records the 1-based source line and the trimmed text', () => {
      const markdown = [
        '# Requirements',
        '',
        '### Requirement 3',
        '',
        '#### Acceptance Criteria',
        '',
        '   1. FOR ALL traces, evaluation SHALL be deterministic   ',
        '2. THE system SHALL respond',
      ].join('\n');
      const result = parseRequirements({ markdown });
      expect(result.skipped).toEqual([
        { lineNumber: 7, text: '1. FOR ALL traces, evaluation SHALL be deterministic', reason: 'property' },
      ]);
      expect(result.requirements.map((r) => r.metadata.lineNumber)).toEqual([8]);
    });

    it('keeps a FOR ALL line without SHALL as a parse error', () => {
      const result = parseRequirements({ markdown: '1. FOR ALL inputs, parsing succeeds' });
      expect(result.skipped).toEqual([]);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toMatchObject({ lineNumber: 1, message: "Missing required keyword 'SHALL'" });
    });

    it('does not treat lowercase "for all" as a property line', () => {
      const result = parseRequirements({ markdown: '1. for all inputs, THE system SHALL respond' });
      expect(result.skipped).toEqual([]);
      expect(result.requirements).toHaveLength(1);
    });

    it('returns an empty skipped list when there are no property lines', () => {
      const result = parseRequirements({ markdown: '1. THE system SHALL respond\n2. THE system responds' });
      expect(result.skipped).toEqual([]);
    });

    it("parses this spec's own requirements.md with 0 errors and 12 skipped property lines", () => {
      const path = fileURLToPath(new URL('../../.kiro/specs/ears-compiler/requirements.md', import.meta.url));
      const markdown = readFileSync(path, 'utf8');
      const result = parseRequirements({ markdown, filePath: path });
      const sourceLines = markdown.split('\n');

      expect(result.errors).toEqual([]);
      expect(result.skipped).toHaveLength(12);
      for (const entry of result.skipped) {
        expect(entry.reason).toBe('property');
        expect(sourceLines[entry.lineNumber - 1].trim()).toBe(entry.text);
      }
      // 3.1–3.3, 6.9, 8.1–8.7, 13.1 in list-number order.
      expect(result.skipped.map((s) => s.text.match(/^(\d+)\./)?.[1])).toEqual([
        '1', '2', '3', '9', '1', '2', '3', '4', '5', '6', '7', '1',
      ]);
    });
  });

  describe('demo shop sentences with lowercase "the" inside clauses', () => {
    it('product page load: the WHEN clause keeps "the product page"', () => {
      const result = parseRequirementStatement(
        'WHEN a customer loads the product page, THE system SHALL respond within 2 seconds',
        1
      );
      expect(result).toMatchObject({
        pattern: 'event-driven',
        clauses: {
          when: 'a customer loads the product page',
          system: 'system',
          response: 'respond within 2 seconds',
          timingConstraint: { value: 2, unit: 's' },
        },
      });
    });

    it('failing payment: lowercase "the" in the response does not move the system name', () => {
      const result = parseRequirementStatement(
        'THE payment service SHALL keep the failure rate of payment requests below 1% over any 5-minute window',
        1
      );
      expect(result).toMatchObject({
        pattern: 'ubiquitous',
        clauses: {
          system: 'payment service',
          response: 'keep the failure rate of payment requests below 1% over any 5-minute window',
        },
      });
    });

    it('failing payment: an IF clause starting with "the" keeps it', () => {
      const result = parseRequirementStatement(
        'IF the payment provider rejects the card, THEN THE system SHALL show the error within 1 second',
        1
      );
      expect(result).toMatchObject({
        pattern: 'unwanted-event',
        clauses: {
          if: 'the payment provider rejects the card',
          system: 'system',
          response: 'show the error within 1 second',
        },
      });
    });

    it('confirmation email: "the" in the WHEN clause and the response', () => {
      const result = parseRequirementStatement(
        'WHEN the customer places an order, THE system SHALL send a confirmation email to the customer within 5 seconds',
        1
      );
      expect(result).toMatchObject({
        pattern: 'event-driven',
        clauses: {
          when: 'the customer places an order',
          system: 'system',
          response: 'send a confirmation email to the customer within 5 seconds',
          timingConstraint: { value: 5, unit: 's' },
        },
      });
    });

    it('rejects a blank system name or response', () => {
      expect(parseRequirementStatement('THE   SHALL respond', 3)).toMatchObject({
        type: 'parse',
        lineNumber: 3,
        message: expect.stringContaining('system'),
      });
      expect(parseRequirementStatement('WHEN an order is placed, THE system SHALL ', 4)).toMatchObject({
        type: 'parse',
        lineNumber: 4,
        message: expect.stringContaining('response'),
      });
    });
  });
});
