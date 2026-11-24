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
  
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    currentLineNumber = i + 1;
    
    if (line.length === 0 || line.startsWith('#')) {
      continue;
    }
    
    if (line.match(/^\d+\./)) {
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

function extractClauses(source: string): RequirementClauses {
  // Double-quoted text is literal: specs quote EARS templates such as
  // "IF <condition>, THEN THE <system> SHALL <response>", and their keywords
  // must not open clauses. Quotes are swapped for placeholders while matching
  // and put back in every extracted clause.
  const quoted: string[] = [];
  const text = source.replace(/"[^"]*"/g, match => `\u0000${quoted.push(match) - 1}\u0000`);
  const clauses = extractMaskedClauses(text);
  const restore = (s: string): string => s.replace(/\u0000(\d+)\u0000/g, (_, i: string) => quoted[Number(i)]);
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
  
  const whereMatch = text.match(/WHERE\s+(.+?),\s*(WHILE|WHEN|IF|THE)/i);
  if (whereMatch) {
    clauses.where = whereMatch[1].trim();
  }
  
  const whileMatch = text.match(/WHILE\s+(.+?),\s*(WHEN|IF|THE)/i);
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
  const match = text.match(/within\s+(\d+(?:\.\d+)?)\s*(milliseconds?|seconds?|minutes?|ms|s|m)\b/i);
  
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
