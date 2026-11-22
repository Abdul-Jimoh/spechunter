import type { Requirement, RequirementClauses, EARSPattern } from './types.js';

export function prettyPrint(requirement: Requirement): string {
  return formatClauses(requirement.clauses, requirement.pattern);
}

export function prettyPrintAll(requirements: Requirement[]): string {
  return requirements.map((req, index) => `${index + 1}. ${prettyPrint(req)}`).join('\n');
}

export function formatClauses(clauses: RequirementClauses, pattern: EARSPattern): string {
  const parts: string[] = [];
  
  if (clauses.where) {
    parts.push(`WHERE ${clauses.where}`);
  }
  
  if (clauses.while) {
    parts.push(`WHILE ${clauses.while}`);
  }
  
  if (clauses.when) {
    parts.push(`WHEN ${clauses.when}`);
  }
  
  if (clauses.if) {
    parts.push(`IF ${clauses.if}, THEN`);
  }
  
  parts.push(`THE ${clauses.system} SHALL ${clauses.response}`);
  
  const formatted = parts.join(', ').replace(', , ', ', ');
  
  return formatted;
}
