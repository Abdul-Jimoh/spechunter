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

/** A numbered line the parser recognised and deliberately did not parse. */
export interface SkippedLine {
  /** 1-based line in the markdown input. */
  lineNumber: number;
  /** The trimmed line, list number included. */
  text: string;
  reason: 'property';
}

export interface ParseResult {
  requirements: Requirement[];
  errors: ParseError[];
  /** FOR ALL … SHALL … property lines; empty when there are none. */
  skipped: SkippedLine[];
}
