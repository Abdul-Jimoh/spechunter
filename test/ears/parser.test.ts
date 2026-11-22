import { describe, it, expect } from 'vitest';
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
  });
});
