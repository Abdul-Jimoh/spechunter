export type EARSPattern =
  | 'ubiquitous'
  | 'event-driven'
  | 'state-driven'
  | 'unwanted-event'
  | 'optional-feature'
  | 'complex';

export type TimeUnit = 'ms' | 'milliseconds' | 's' | 'seconds' | 'm' | 'minutes';

export interface TimingConstraint {
  value: number;
  unit: TimeUnit;
  rawText: string;
}

export interface RequirementClauses {
  where?: string;
  while?: string;
  when?: string;
  if?: string;
  system: string;
  response: string;
  timingConstraint?: TimingConstraint;
}

export interface RequirementMetadata {
  filePath?: string;
  lineNumber: number;
  /** The statement exactly as written in the source, without the list number. */
  sourceText?: string;
  requirementNumber?: string;
  parentRequirement?: string;
  userStory?: string;
}

export interface Requirement {
  id: string;
  pattern: EARSPattern;
  clauses: RequirementClauses;
  metadata: RequirementMetadata;
}

export interface ParseError {
  type: 'parse';
  message: string;
  lineNumber?: number;
  position?: number;
  context?: string;
}

export interface ParseInput {
  markdown: string;
  filePath?: string;
}

export interface ParseResult {
  requirements: Requirement[];
  errors: ParseError[];
}
