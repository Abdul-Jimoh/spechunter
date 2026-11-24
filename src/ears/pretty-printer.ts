import type { Requirement, RequirementClauses } from './types.js';

export function prettyPrint(requirement: Requirement): string {
  return formatClauses(requirement.clauses);
}

export function prettyPrintAll(requirements: Requirement[]): string {
  return requirements.map((req, index) => `${index + 1}. ${prettyPrint(req)}`).join('\n');
}

export function formatClauses(clauses: RequirementClauses): string {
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
    parts.push(`IF ${clauses.if}`);
  }
  
  parts.push(`${clauses.if ? 'THEN ' : ''}THE ${clauses.system} SHALL ${clauses.response}`);
  
  const formatted = parts.join(', ').replace(', , ', ', ');
  
  return formatted;
}
