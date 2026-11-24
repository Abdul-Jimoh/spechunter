import { ERROR_CONDITION_OPERATORS, type ErrorConditionRule } from './types.js';

export type ErrorConditionParse =
  | { ok: true; rule: ErrorConditionRule }
  | { ok: false; problem: string };

const ALLOWED_KEYS: readonly string[] = ['attribute', ...ERROR_CONDITION_OPERATORS];

/**
 * Validates an untrusted errorCondition value. On failure, `problem` describes what is
 * wrong without naming where the value came from; callers add the phrase or path.
 * The returned rule is a fresh object holding only the attribute and its operator.
 */
export function parseErrorConditionRule(value: unknown): ErrorConditionParse {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return fail('expected an object with an attribute and exactly one of equals, notEquals, gte, lte');
  }
  const obj = value as Record<string, unknown>;

  const unknownKey = Object.keys(obj).find((key) => !ALLOWED_KEYS.includes(key));
  if (unknownKey !== undefined) {
    return fail(`unknown key "${unknownKey}"; allowed keys are ${ALLOWED_KEYS.join(', ')}`);
  }

  const attribute = obj.attribute;
  if (typeof attribute !== 'string' || attribute.length === 0) {
    return fail('expected "attribute" to be a non-empty string');
  }

  const operators = ERROR_CONDITION_OPERATORS.filter((op) => Object.hasOwn(obj, op));
  if (operators.length !== 1) {
    const found = operators.length === 0 ? 'none' : operators.join(', ');
    return fail(`expected exactly one of ${ERROR_CONDITION_OPERATORS.join(', ')}; found ${found}`);
  }

  const operator = operators[0];
  const operand = obj[operator];
  switch (operator) {
    case 'gte':
    case 'lte':
      if (!isFiniteNumber(operand)) return fail(`expected ${operator} to be a finite number`);
      return operator === 'gte'
        ? { ok: true, rule: { attribute, gte: operand } }
        : { ok: true, rule: { attribute, lte: operand } };
    case 'equals':
    case 'notEquals':
      if (typeof operand !== 'string' && typeof operand !== 'boolean' && !isFiniteNumber(operand)) {
        return fail(`expected ${operator} to be a string, finite number or boolean`);
      }
      return operator === 'equals'
        ? { ok: true, rule: { attribute, equals: operand } }
        : { ok: true, rule: { attribute, notEquals: operand } };
  }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function fail(problem: string): ErrorConditionParse {
  return { ok: false, problem };
}
