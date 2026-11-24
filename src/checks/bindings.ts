import { parseErrorConditionRule } from './error-condition.js';
import type { BindingFile, BindingError, BindingResolution } from './types.js';

export const DEFAULT_COMPLETION_VERBS: readonly string[] = ['respond', 'complete', 'return', 'finish', 'load'];

export function loadBindings(json: string): BindingFile | BindingError {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to parse JSON';
    return {
      type: 'binding',
      message,
      lineNumber: syntaxErrorLine(json, message),
    };
  }

  if (!isRecord(parsed)) {
    return bindingError('Invalid binding file: expected a JSON object');
  }

  if (!parsed.version || typeof parsed.version !== 'string') {
    return bindingError('Missing or invalid version field');
  }

  if (!isRecord(parsed.bindings)) {
    return bindingError('Missing or invalid bindings field: expected an object');
  }

  for (const [phrase, binding] of Object.entries(parsed.bindings)) {
    const problem = bindingProblem(phrase, binding);
    if (problem !== undefined) return bindingError(problem);
  }

  if (parsed.completionVerbs !== undefined) {
    if (!Array.isArray(parsed.completionVerbs)) {
      return bindingError('completionVerbs must be an array of single words');
    }
    for (const verb of parsed.completionVerbs) {
      if (typeof verb !== 'string' || !/^[\p{L}\p{N}_]+$/u.test(verb)) {
        return bindingError(
          `Invalid completion verb ${JSON.stringify(verb)}: each entry must be a non-empty single word`
        );
      }
    }
  }

  // Every field BindingFile declares has been checked above.
  return parsed as unknown as BindingFile;
}

function bindingError(message: string): BindingError {
  return { type: 'binding', message };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function bindingProblem(phrase: string, binding: unknown): string | undefined {
  if (!isRecord(binding)) return `Invalid binding for phrase "${phrase}"`;

  if (!binding.spanName || typeof binding.spanName !== 'string') {
    return `Missing or invalid spanName for phrase "${phrase}"`;
  }

  if (binding.attributes !== undefined) {
    if (!Array.isArray(binding.attributes)) {
      return `Invalid attributes for phrase "${phrase}": expected an array`;
    }
    for (const [index, filter] of binding.attributes.entries()) {
      const field = `attributes[${index}]`;
      if (!isRecord(filter)) return `Invalid ${field} for phrase "${phrase}": expected an object`;
      if (typeof filter.key !== 'string' || filter.key.length === 0) {
        return `Missing or invalid ${field}.key for phrase "${phrase}": expected a non-empty string`;
      }
      const value = filter.value;
      if (value !== undefined && typeof value !== 'string' && !(typeof value === 'number' && Number.isFinite(value))) {
        return `Invalid ${field}.value for phrase "${phrase}": expected a string or finite number`;
      }
    }
  }

  if (binding.errorCondition !== undefined) {
    const parsed = parseErrorConditionRule(binding.errorCondition);
    if (!parsed.ok) return `Invalid errorCondition for phrase "${phrase}": ${parsed.problem}`;
  }

  if (binding.correlationAttribute !== undefined && typeof binding.correlationAttribute !== 'string') {
    return `Invalid correlationAttribute for phrase "${phrase}": expected a string`;
  }

  return undefined;
}

function lineAtOffset(text: string, offset: number): number {
  const end = Math.min(Math.max(offset, 0), text.length);
  let line = 1;
  for (let i = 0; i < end; i++) {
    if (text[i] === '\n') line++;
  }
  return line;
}

// V8's JSON.parse wording differs by error kind: some messages carry
// "position N (line L column C)", some only "position N", and end-of-input
// errors carry neither. Try each in order of reliability.
function syntaxErrorLine(json: string, message: string): number {
  // A position inside trailing whitespace means the input ended early; report
  // the last line with content rather than the empty line after a final newline.
  const contentEnd = json.trimEnd().length;

  const position = /\bposition (\d+)/.exec(message);
  if (position) return lineAtOffset(json, Math.min(Number(position[1]), contentEnd));

  const line = /\bline (\d+)/.exec(message);
  if (line) return Math.min(Number(line[1]), lineAtOffset(json, contentEnd));

  return lineAtOffset(json, contentEnd);
}

export function normalizePhrase(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

const WORD_CHAR = /[\p{L}\p{N}_]/u;

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && WORD_CHAR.test(ch);
}

// Plain indexOf scanning instead of a regex built from the key, so keys with
// regex metacharacters need no escaping.
export function containsWholeWords(clause: string, key: string): boolean {
  const haystack = normalizePhrase(clause);
  const needle = normalizePhrase(key);
  if (needle.length === 0) return false;

  let from = 0;
  while (from <= haystack.length - needle.length) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) return false;
    const before = haystack[at - 1];
    const after = haystack[at + needle.length];
    if (!isWordChar(before) && !isWordChar(after)) return true;
    from = at + 1;
  }
  return false;
}

export function resolveBinding(clause: string, bindings: BindingFile): BindingResolution {
  let bestLength = 0;
  let bestKeys: string[] = [];

  for (const key of Object.keys(bindings.bindings)) {
    if (!containsWholeWords(clause, key)) continue;
    const length = normalizePhrase(key).length;
    if (length > bestLength) {
      bestLength = length;
      bestKeys = [key];
    } else if (length === bestLength) {
      bestKeys.push(key);
    }
  }

  if (bestKeys.length === 0) return { status: 'missing' };
  if (bestKeys.length > 1) return { status: 'ambiguous', keys: [...bestKeys].sort() };
  const key = bestKeys[0];
  return { status: 'bound', key, binding: bindings.bindings[key] };
}
