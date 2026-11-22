import { describe, it, expect } from 'vitest';
import { prettyPrint, prettyPrintAll, formatClauses } from '../../src/ears/pretty-printer.js';
import type { Requirement, RequirementClauses } from '../../src/ears/types.js';

describe('Pretty Printer', () => {
  describe('formatClauses', () => {
    it('should format ubiquitous pattern', () => {
      const clauses: RequirementClauses = {
        system: 'system',
        response: 'respond',
      };
      const result = formatClauses(clauses, 'ubiquitous');
      expect(result).toBe('THE system SHALL respond');
    });

    it('should format event-driven pattern', () => {
      const clauses: RequirementClauses = {
        when: 'a user logs in',
        system: 'system',
        response: 'authenticate',
      };
      const result = formatClauses(clauses, 'event-driven');
      expect(result).toBe('WHEN a user logs in, THE system SHALL authenticate');
    });

    it('should format state-driven pattern', () => {
      const clauses: RequirementClauses = {
        while: 'in maintenance mode',
        system: 'system',
        response: 'reject requests',
      };
      const result = formatClauses(clauses, 'state-driven');
      expect(result).toBe('WHILE in maintenance mode, THE system SHALL reject requests');
    });

    it('should format unwanted-event pattern', () => {
      const clauses: RequirementClauses = {
        if: 'authentication fails',
        system: 'system',
        response: 'log the attempt',
      };
      const result = formatClauses(clauses, 'unwanted-event');
      expect(result).toBe('IF authentication fails, THEN, THE system SHALL log the attempt');
    });

    it('should format optional-feature pattern', () => {
      const clauses: RequirementClauses = {
        where: 'admin mode is enabled',
        system: 'system',
        response: 'show debug info',
      };
      const result = formatClauses(clauses, 'optional-feature');
      expect(result).toBe('WHERE admin mode is enabled, THE system SHALL show debug info');
    });

    it('should format complex pattern with correct clause order', () => {
      const clauses: RequirementClauses = {
        where: 'feature flag is on',
        when: 'a user submits data',
        system: 'system',
        response: 'validate',
      };
      const result = formatClauses(clauses, 'complex');
      expect(result).toBe('WHERE feature flag is on, WHEN a user submits data, THE system SHALL validate');
    });

    it('should preserve timing constraints in response', () => {
      const clauses: RequirementClauses = {
        when: 'a user logs in',
        system: 'system',
        response: 'respond within 2 seconds',
        timingConstraint: { value: 2, unit: 's', rawText: 'within 2 seconds' },
      };
      const result = formatClauses(clauses, 'event-driven');
      expect(result).toContain('within 2 seconds');
    });
  });

  describe('prettyPrint', () => {
    it('should format a complete requirement', () => {
      const requirement: Requirement = {
        id: 'req-1',
        pattern: 'ubiquitous',
        clauses: {
          system: 'system',
          response: 'respond',
        },
        metadata: {
          lineNumber: 1,
        },
      };
      const result = prettyPrint(requirement);
      expect(result).toBe('THE system SHALL respond');
    });
  });

  describe('prettyPrintAll', () => {
    it('should format multiple requirements with numbering', () => {
      const requirements: Requirement[] = [
        {
          id: 'req-1',
          pattern: 'ubiquitous',
          clauses: { system: 'system', response: 'respond' },
          metadata: { lineNumber: 1 },
        },
        {
          id: 'req-2',
          pattern: 'event-driven',
          clauses: { when: 'triggered', system: 'system', response: 'act' },
          metadata: { lineNumber: 2 },
        },
      ];
      const result = prettyPrintAll(requirements);
      expect(result).toContain('1. THE system SHALL respond');
      expect(result).toContain('2. WHEN triggered, THE system SHALL act');
    });
  });
});
