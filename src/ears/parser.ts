import type {
  ParseInput,
  ParseResult,
  Requirement,
  ParseError,
  SkippedLine,
  EARSPattern,
  RequirementClauses,
  TimingConstraint,
  TimeUnit,
} from './types.js';

export function parseRequirements(input: ParseInput): ParseResult {
  const requirements: Requirement[] = [];
  const errors: ParseError[] = [];
  const skipped: SkippedLine[] = [];
  
  const lines = input.markdown.split('\n');
  let currentLineNumber = 0;
  // "N" from the enclosing "### Requirement N" heading, if any.
  let currentRequirement: string | undefined;
  
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    currentLineNumber = i + 1;
    
    if (line.startsWith('#')) {
      const heading = line.match(/^#{1,6}\s+Requirement\s+(\d+)\b/);
      if (heading) {
        currentRequirement = heading[1];
      } else if (/^#{1,3}\s/.test(line)) {
        // Level 4-6 headings such as "#### Acceptance Criteria" sit inside a
        // requirement, so only level 1-3 headings end it.
        currentRequirement = undefined;
      }
      continue;
    }

    if (line.length === 0) {
      continue;
    }
    
    const listNumber = line.match(/^(\d+)\./);
    if (listNumber) {
      // Correctness properties are not EARS; skip them here rather than in
      // parseRequirementStatement so single-statement parsing stays unchanged.
      const statement = line.replace(/^\d+\.\s*/, '');
      if (/^FOR ALL\s/.test(statement) && /\bSHALL\b/.test(statement)) {
        skipped.push({ lineNumber: currentLineNumber, text: line, reason: 'property' });
        continue;
      }

      // Numbered per call so the same markdown always yields the same ids.
      const result = parseRequirementStatement(line, currentLineNumber, `req-${requirements.length + 1}`);
      if ('type' in result) {
        errors.push(result);
      } else {
        if (input.filePath) {
          result.metadata.filePath = input.filePath;
        }
        if (currentRequirement !== undefined) {
          result.metadata.requirementNumber = `${currentRequirement}.${listNumber[1]}`;
          result.metadata.parentRequirement = currentRequirement;
        }
        requirements.push(result);
      }
    }
  }
  
  return { requirements, errors, skipped };
}

export function parseRequirementStatement(
  text: string,
  lineNumber: number,
  id: string = `req-${lineNumber}`
): Requirement | ParseError {
  const trimmed = text.replace(/^\d+\.\s*/, '');
  
  if (!trimmed.includes('SHALL')) {
    return {
      type: 'parse',
      message: "Missing required keyword 'SHALL'",
      lineNumber,
      context: text,
    };
  }

  // Without this, the IF clause regex fails silently and the line parses as
  // ubiquitous with its condition dropped.
  const masked = maskQuoted(trimmed).text;
  if (/^IF\s/.test(masked) && !/\bTHEN\b/.test(masked)) {
    return {
      type: 'parse',
      message: 'Unwanted-event requirement starting with IF requires THEN: expected "IF <condition>, THEN THE <system> SHALL <response>"',
      lineNumber,
      context: text,
    };
  }
  
  try {
    const clauses = extractClauses(trimmed);
    const pattern = determinePattern(clauses);
    const timingConstraint = extractTimingConstraint(trimmed);
    
    if (timingConstraint) {
      clauses.timingConstraint = timingConstraint;
    }
    
    const requirement: Requirement = {
      id,
      pattern,
      clauses,
      metadata: {
        lineNumber,
        sourceText: trimmed,
      },
    };
    
    return requirement;
  } catch (error) {
    return {
      type: 'parse',
      message: error instanceof Error ? error.message : 'Parse error',
      lineNumber,
      context: text,
    };
  }
}

export interface MaskedText {
  text: string;
  restore: (s: string) => string;
}

// Double-quoted text is literal: specs quote EARS templates such as
// "IF <condition>, THEN THE <system> SHALL <response>", and their keywords
// must not count. Quotes are swapped for placeholders while matching;
// `restore` puts them back.
export function maskQuoted(source: string): MaskedText {
  const quoted: string[] = [];
  const text = source.replace(/"[^"]*"/g, match => `\u0000${quoted.push(match) - 1}\u0000`);
  const restore = (s: string): string => s.replace(/\u0000(\d+)\u0000/g, (_, i: string) => quoted[Number(i)]);
  return { text, restore };
}

function extractClauses(source: string): RequirementClauses {
  const { text, restore } = maskQuoted(source);
  const clauses = extractMaskedClauses(text);
  for (const key of ['where', 'while', 'when', 'if', 'system', 'response'] as const) {
    const value = clauses[key];
    if (value !== undefined) {
      clauses[key] = restore(value);
    }
  }
  return clauses;
}

function extractMaskedClauses(text: string): RequirementClauses {
  const clauses: Partial<RequirementClauses> = {};
  
  // Keywords count in capitals only, as for WHEN, IF and THE, so "where" or "while" inside a sentence is text.
  const whereMatch = text.match(/\bWHERE\s+(.+?),\s*(WHILE|WHEN|IF|THE)/);
  if (whereMatch) {
    clauses.where = whereMatch[1].trim();
  }
  
  const whileMatch = text.match(/\bWHILE\s+(.+?),\s*(WHEN|IF|THE)/);
  if (whileMatch) {
    clauses.while = whileMatch[1].trim();
  }
  
  const whenMatch = text.match(/\bWHEN\s+(.+?),\s*THE\s/);
  if (whenMatch) {
    clauses.when = whenMatch[1].trim();
  }
  
  const ifMatch = text.match(/\bIF\s+(.+?),\s*THEN\s*,?\s*THE\s/);
  if (ifMatch) {
    clauses.if = ifMatch[1].trim();
  }
  
  // Case-sensitive on purpose: only uppercase THE, at the start or after a
  // clause comma, opens the system name, so a lowercase "the" inside a
  // WHEN/IF clause stays part of that clause.
  const theMatch = text.match(/(?:^|,\s*(?:THEN\s*,?\s*)?)THE\s(.*?)\bSHALL\b(.*)$/);
  if (!theMatch) {
    throw new Error('Could not extract system from THE clause');
  }
  clauses.system = theMatch[1].trim();
  if (clauses.system.length === 0) {
    throw new Error('Missing system name between THE and SHALL');
  }

  clauses.response = theMatch[2].trim();
  if (clauses.response.length === 0) {
    throw new Error('Missing response after SHALL');
  }
  
  return clauses as RequirementClauses;
}

export function extractTimingConstraint(text: string): TimingConstraint | null {
  // A quoted timing phrase is an example, not a constraint (requirement 1.18).
  const match = maskQuoted(text).text.match(/within\s+(\d+(?:\.\d+)?)\s*(milliseconds?|seconds?|minutes?|ms|s|m)\b/i);
  
  if (!match) {
    return null;
  }
  
  const value = parseFloat(match[1]);
  const unitText = match[2].toLowerCase();
  let unit: TimeUnit;
  
  if (unitText === 'ms' || unitText === 'millisecond' || unitText === 'milliseconds') {
    unit = 'ms';
  } else if (unitText === 's' || unitText === 'second' || unitText === 'seconds') {
    unit = 's';
  } else if (unitText === 'm' || unitText === 'minute' || unitText === 'minutes') {
    unit = 'm';
  } else {
    return null;
  }
  
  return {
    value,
    unit,
    rawText: match[0],
  };
}

export function determinePattern(clauses: RequirementClauses): EARSPattern {
  const hasWhere = !!clauses.where;
  const hasWhile = !!clauses.while;
  const hasWhen = !!clauses.when;
  const hasIf = !!clauses.if;
  
  const clauseCount = [hasWhere, hasWhile, hasWhen, hasIf].filter(Boolean).length;
  
  if (clauseCount > 1) {
    return 'complex';
  }
  
  if (hasWhere) {
    return 'optional-feature';
  }
  
  if (hasWhile) {
    return 'state-driven';
  }
  
  if (hasWhen) {
    return 'event-driven';
  }
  
  if (hasIf) {
    return 'unwanted-event';
  }
  
  return 'ubiquitous';
}
