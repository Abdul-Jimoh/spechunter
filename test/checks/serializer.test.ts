import { describe, it, expect } from 'vitest';
import { serializeCheck, deserializeCheck, SERIALIZED_CHECK_VERSION } from '../../src/checks/serializer.js';
import { compileRequirements } from '../../src/checks/compiler.js';
import { parseRequirements } from '../../src/ears/parser.js';
import type {
  BindingFile,
  CompiledCheck,
  ErrorConditionRule,
  ErrorRateCheck,
  LatencyCheck,
  SequenceCheck,
} from '../../src/checks/types.js';

const latencyCheck: LatencyCheck = {
  type: 'latency',
  id: 'check-001',
  threshold: { value: 2, unit: 's', rawText: 'within 2 seconds' },
  spanBinding: { spanName: 'auth.login' },
  metadata: {
    requirementId: 'req-001',
    requirementText: 'WHEN a user authenticates, THE system SHALL respond within 2 seconds',
    filePath: '.kiro/specs/auth/requirements.md',
    lineNumber: 42,
    requirementNumber: '3',
    criterionNumber: '1',
  },
};

const errorRateCheck: ErrorRateCheck = {
  type: 'error-rate',
  id: 'check-002',
  thresholdPercentage: 1,
  timeWindow: { value: 5, unit: 'minutes', rawText: '5-minute window' },
  minRequestCount: 10,
  spanBinding: {
    spanName: 'payment.charge',
    attributes: [{ key: 'payment.provider', value: 'stripe' }, { key: 'http.status_code', value: 500 }, { key: 'retry' }],
    errorCondition: { attribute: 'http.status_code', gte: 500 },
  },
  errorCondition: { attribute: 'http.status_code', gte: 500 },
  metadata: { requirementId: 'req-002', requirementText: 'THE payment service SHALL keep failures below 1%' },
};

const sequenceCheck: SequenceCheck = {
  type: 'sequence',
  id: 'check-003',
  triggerEvent: { spanName: 'order.place', correlationAttribute: 'order.id' },
  responseEvent: { spanName: 'email.send', correlationAttribute: 'order.id' },
  timeWindow: { value: 5, unit: 'seconds', rawText: 'within 5 seconds' },
  metadata: {
    requirementId: 'req-003',
    requirementText: 'WHEN an order is placed, THE system SHALL send a confirmation email within 5 seconds',
    lineNumber: 7,
  },
};

const designExample = `{
  "version": "2.0",
  "check": {
    "type": "latency",
    "id": "check-001",
    "threshold": { "value": 2, "unit": "s", "rawText": "within 2 seconds" },
    "spanBinding": { "spanName": "auth.login" },
    "metadata": {
      "requirementId": "req-001",
      "requirementText": "WHEN a user authenticates, THE system SHALL respond within 2 seconds",
      "filePath": ".kiro/specs/auth/requirements.md",
      "lineNumber": 42,
      "requirementNumber": "3",
      "criterionNumber": "1"
    }
  }
}`;

function envelope(check: unknown, version: unknown = '2.0'): string {
  return JSON.stringify({ version, check });
}

// Builds a JSON string from a valid check with one field replaced or removed.
function withField(check: CompiledCheck, path: string[], value: unknown): string {
  const copy = JSON.parse(JSON.stringify(check)) as Record<string, unknown>;
  let target: Record<string, unknown> = copy;
  for (const key of path.slice(0, -1)) target = target[key] as Record<string, unknown>;
  const last = path[path.length - 1];
  if (value === undefined) delete target[last];
  else target[last] = value;
  return envelope(copy);
}

function expectError(result: CompiledCheck | Error, fragment: string): void {
  expect(result).toBeInstanceOf(Error);
  expect((result as Error).message).toContain(fragment);
}

describe('Check Serializer', () => {
  describe('serializeCheck', () => {
    it.each([
      ['latency', latencyCheck],
      ['error-rate', errorRateCheck],
      ['sequence', sequenceCheck],
    ] as const)('serializes a %s check with version "2.0"', (_name, check) => {
      const parsed = JSON.parse(serializeCheck(check));

      expect(SERIALIZED_CHECK_VERSION).toBe('2.0');
      expect(Object.keys(parsed)).toEqual(['version', 'check']);
      expect(parsed.version).toBe('2.0');
      expect(parsed.check).toEqual(check);
    });

    it('produces the same output regardless of key insertion order', () => {
      const reordered: LatencyCheck = {
        metadata: {
          criterionNumber: '1',
          requirementNumber: '3',
          lineNumber: 42,
          filePath: '.kiro/specs/auth/requirements.md',
          requirementText: latencyCheck.metadata.requirementText,
          requirementId: 'req-001',
        },
        spanBinding: { spanName: 'auth.login' },
        threshold: { rawText: 'within 2 seconds', unit: 's', value: 2 },
        id: 'check-001',
        type: 'latency',
      };

      expect(serializeCheck(reordered)).toBe(serializeCheck(latencyCheck));
    });

    it('omits undefined optional fields', () => {
      const check: SequenceCheck = {
        ...sequenceCheck,
        triggerEvent: { spanName: 'order.place', attributes: undefined, correlationAttribute: undefined },
        metadata: { requirementId: 'req-003', requirementText: 'text', filePath: undefined, lineNumber: undefined },
      };

      const json = serializeCheck(check);
      const parsed = JSON.parse(json);

      expect(parsed.check.triggerEvent).toEqual({ spanName: 'order.place' });
      expect(Object.keys(parsed.check.metadata)).toEqual(['requirementId', 'requirementText']);
      expect(json).not.toContain('undefined');
    });

    it('drops fields that are not part of the check schema', () => {
      const check = { ...latencyCheck, extra: 'ignored' } as LatencyCheck;

      expect(JSON.parse(serializeCheck(check)).check).not.toHaveProperty('extra');
    });
  });

  describe('deserializeCheck', () => {
    it.each([
      ['latency', latencyCheck],
      ['error-rate', errorRateCheck],
      ['sequence', sequenceCheck],
    ] as const)('round-trips a %s check', (_name, check) => {
      expect(deserializeCheck(serializeCheck(check))).toStrictEqual(check);
    });

    it.each<[string, ErrorConditionRule]>([
      ['equals with a number', { attribute: 'http.status_code', equals: 500 }],
      ['equals with a string', { attribute: 'http.status_code', equals: '500' }],
      ['equals with a boolean', { attribute: 'payment.declined', equals: true }],
      ['notEquals with a string', { attribute: 'payment.result', notEquals: 'approved' }],
      ['notEquals with a number', { attribute: 'http.status_code', notEquals: 200 }],
      ['notEquals with a boolean', { attribute: 'payment.ok', notEquals: false }],
      ['gte', { attribute: 'http.status_code', gte: 500 }],
      ['lte', { attribute: 'inventory.remaining', lte: 0 }],
    ])('round-trips an error-rate check whose rule uses %s', (_label, rule) => {
      const check: ErrorRateCheck = {
        ...errorRateCheck,
        spanBinding: { spanName: 'payment.charge', errorCondition: rule },
        errorCondition: rule,
      };
      const result = deserializeCheck(serializeCheck(check));

      expect(result).toStrictEqual(check);
      const operand = Object.entries(rule).find(([key]) => key !== 'attribute')?.[1];
      const restored = (result as ErrorRateCheck).errorCondition as Record<string, unknown>;
      const restoredOperand = Object.entries(restored).find(([key]) => key !== 'attribute')?.[1];
      expect(typeof restoredOperand).toBe(typeof operand);
    });

    it('round-trips an error-rate check without a rule', () => {
      const check: ErrorRateCheck = { ...errorRateCheck, spanBinding: { spanName: 'payment.charge' } };
      delete check.errorCondition;
      const result = deserializeCheck(serializeCheck(check));

      expect(result).toStrictEqual(check);
      expect(result).not.toHaveProperty('errorCondition');
      expect((result as ErrorRateCheck).spanBinding).not.toHaveProperty('errorCondition');
    });

    it('round-trips a span binding that has a rule', () => {
      const check: LatencyCheck = {
        ...latencyCheck,
        spanBinding: { spanName: 'http.checkout', errorCondition: { attribute: 'http.status_code', gte: 500 } },
      };

      expect(deserializeCheck(serializeCheck(check))).toStrictEqual(check);
    });

    it('reads the serialized latency check from the design document', () => {
      expect(deserializeCheck(designExample)).toStrictEqual(latencyCheck);
    });

    it('round-trips checks compiled from real requirement text', () => {
      const bindings: BindingFile = {
        version: '1.0',
        bindings: {
          'product page': { spanName: 'GET /products/:id' },
          payment: { spanName: 'payment.charge', errorCondition: { attribute: 'http.status_code', gte: 500 } },
          order: { spanName: 'order.place', correlationAttribute: 'order.id' },
          'confirmation email': { spanName: 'email.send', correlationAttribute: 'order.id' },
        },
      };
      const parsed = parseRequirements({
        markdown: [
          '1. WHEN a customer loads the product page, THE system SHALL respond within 2 seconds',
          '2. THE payment service SHALL keep the failure rate of payment requests below 1% over any 5-minute window',
          '3. WHEN an order is placed, THE system SHALL send a confirmation email within 5 seconds',
        ].join('\n'),
      });
      expect(parsed.errors).toEqual([]);

      const result = compileRequirements({ requirements: parsed.requirements, bindings });

      expect(result.errors).toEqual([]);
      expect(result.checks.map((c) => c.type)).toEqual(['latency', 'error-rate', 'sequence']);
      for (const check of result.checks) {
        expect(deserializeCheck(serializeCheck(check))).toEqual(check);
      }
    });

    it('rejects invalid JSON', () => {
      expectError(deserializeCheck('{ not json'), 'Invalid JSON');
    });

    it.each(['[]', 'null', '"text"', '42'])('rejects a non-object top level: %s', (json) => {
      expectError(deserializeCheck(json), 'must be a JSON object');
    });

    it('rejects a missing version', () => {
      expectError(deserializeCheck(JSON.stringify({ check: latencyCheck })), 'version');
    });

    it('rejects a non-string version', () => {
      expectError(deserializeCheck(envelope(latencyCheck, 1)), 'version');
    });

    it('rejects an unsupported version', () => {
      expectError(deserializeCheck(envelope(latencyCheck, '1.0')), 'Unsupported serialized check version "1.0"');
    });

    it('rejects a missing check object', () => {
      expectError(deserializeCheck(JSON.stringify({ version: '2.0' })), 'check');
    });

    it('rejects an unknown check type', () => {
      expectError(deserializeCheck(withField(latencyCheck, ['type'], 'throughput')), 'Unknown check type "throughput"');
    });

    it('rejects a missing check type', () => {
      expectError(deserializeCheck(withField(latencyCheck, ['type'], undefined)), 'check.type');
    });

    it.each([
      ['missing id', latencyCheck, ['id'], undefined, 'check.id'],
      ['empty id', latencyCheck, ['id'], '', 'check.id'],
      ['missing threshold', latencyCheck, ['threshold'], undefined, 'check.threshold'],
      ['string threshold value', latencyCheck, ['threshold', 'value'], '2', 'check.threshold.value'],
      ['negative threshold value', latencyCheck, ['threshold', 'value'], -1, 'check.threshold.value'],
      ['unknown time unit', latencyCheck, ['threshold', 'unit'], 'hours', 'check.threshold.unit'],
      ['missing rawText', latencyCheck, ['threshold', 'rawText'], undefined, 'check.threshold.rawText'],
      ['missing spanName', latencyCheck, ['spanBinding', 'spanName'], undefined, 'check.spanBinding.spanName'],
      ['numeric errorCondition on binding', latencyCheck, ['spanBinding', 'errorCondition'], 1, 'check.spanBinding.errorCondition'],
      ['missing metadata', latencyCheck, ['metadata'], undefined, 'check.metadata'],
      ['missing requirementId', latencyCheck, ['metadata', 'requirementId'], undefined, 'check.metadata.requirementId'],
      ['zero lineNumber', latencyCheck, ['metadata', 'lineNumber'], 0, 'check.metadata.lineNumber'],
      ['fractional lineNumber', latencyCheck, ['metadata', 'lineNumber'], 1.5, 'check.metadata.lineNumber'],
      ['string thresholdPercentage', errorRateCheck, ['thresholdPercentage'], '1', 'check.thresholdPercentage'],
      ['negative minRequestCount', errorRateCheck, ['minRequestCount'], -1, 'check.minRequestCount'],
      ['fractional minRequestCount', errorRateCheck, ['minRequestCount'], 2.5, 'check.minRequestCount'],
      ['string errorCondition', errorRateCheck, ['errorCondition'], 'error', 'check.errorCondition'],
      ['missing timeWindow', errorRateCheck, ['timeWindow'], undefined, 'check.timeWindow'],
      ['attributes not an array', errorRateCheck, ['spanBinding', 'attributes'], {}, 'check.spanBinding.attributes'],
      ['missing triggerEvent', sequenceCheck, ['triggerEvent'], undefined, 'check.triggerEvent'],
      ['missing responseEvent spanName', sequenceCheck, ['responseEvent', 'spanName'], undefined, 'check.responseEvent.spanName'],
    ] as const)('rejects %s with the field path in the message', (_name, check, path, value, fragment) => {
      expectError(deserializeCheck(withField(check, [...path], value)), fragment);
    });

    it('reports the index of a bad attribute filter', () => {
      const json = withField(errorRateCheck, ['spanBinding', 'attributes'], [{ key: 'ok' }, { key: '' }]);

      expectError(deserializeCheck(json), 'check.spanBinding.attributes[1].key');
    });

    it('rejects an attribute value that is neither string nor number', () => {
      const json = withField(errorRateCheck, ['spanBinding', 'attributes'], [{ key: 'k', value: true }]);

      expectError(deserializeCheck(json), 'check.spanBinding.attributes[0].value');
    });

    it.each([-0.1, 100.1])('rejects thresholdPercentage %s outside 0-100', (pct) => {
      expectError(
        deserializeCheck(withField(errorRateCheck, ['thresholdPercentage'], pct)),
        'check.thresholdPercentage: must be between 0 and 100',
      );
    });

    it.each([0, 100])('accepts thresholdPercentage %s at the boundary', (pct) => {
      const result = deserializeCheck(withField(errorRateCheck, ['thresholdPercentage'], pct));

      expect(result).not.toBeInstanceOf(Error);
      expect((result as ErrorRateCheck).thresholdPercentage).toBe(pct);
    });

    it('ignores unknown fields on input', () => {
      const result = deserializeCheck(withField(latencyCheck, ['extra'], 'x'));

      expect(result).toStrictEqual(latencyCheck);
    });
  });
});
