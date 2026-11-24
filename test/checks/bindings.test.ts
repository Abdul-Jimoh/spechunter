import { describe, it, expect } from 'vitest';
import { loadBindings, resolveBinding } from '../../src/checks/bindings.js';

describe('Binding File Loader', () => {
  const validBinding = `{
    "version": "1.0",
    "bindings": {
      "user authentication": {
        "spanName": "auth.login",
        "errorCondition": { "attribute": "http.status_code", "gte": 500 }
      },
      "order processing": {
        "spanName": "order.process"
      }
    }
  }`;

  describe('loadBindings', () => {
    it('should load valid binding file', () => {
      const result = loadBindings(validBinding);
      expect('version' in result).toBe(true);
      if ('version' in result) {
        expect(result.version).toBe('1.0');
        expect(result.bindings['user authentication']).toBeDefined();
      }
    });

    it('should return error for invalid JSON', () => {
      const result = loadBindings('{ invalid }');
      expect('type' in result).toBe(true);
      if ('type' in result) {
        expect(result.type).toBe('binding');
      }
    });

    it('reports line 1 for a syntax error on the first line', () => {
      const result = loadBindings('{ invalid }');
      expect(result).toMatchObject({ type: 'binding', lineNumber: 1 });
    });

    it('reports the line of a syntax error on a later line', () => {
      const json = '{\n  "version": "1.0",\n  "bindings": { oops }\n}';
      const result = loadBindings(json);
      expect(result).toMatchObject({ type: 'binding', lineNumber: 3 });
    });

    // The second input makes V8 throw "Unexpected end of JSON input", which carries no position.
    it.each([
      '{\n  "version": "1.0",\n  "bindings": {\n',
      '{\n  "version": "1.0",\n  "bindings": ',
    ])('reports the last line for truncated input %j', (json) => {
      const result = loadBindings(json);
      expect(result).toMatchObject({ type: 'binding', lineNumber: 3 });
    });

    it('should return error for missing version', () => {
      const result = loadBindings('{"bindings":{}}');
      expect('type' in result).toBe(true);
      if ('type' in result) {
        expect(result.message).toContain('version');
      }
    });

    it('should return error for missing bindings', () => {
      const result = loadBindings('{"version":"1.0"}');
      expect('type' in result).toBe(true);
      if ('type' in result) {
        expect(result.message).toContain('bindings');
      }
    });

    it('should return error for invalid binding format', () => {
      const invalid = `{
        "version": "1.0",
        "bindings": {
          "test": { "invalid": "format" }
        }
      }`;
      const result = loadBindings(invalid);
      expect('type' in result).toBe(true);
      if ('type' in result) {
        expect(result.message).toContain('spanName');
      }
    });

    describe('schema rejections', () => {
      const withBinding = (binding: unknown): string =>
        JSON.stringify({ version: '1.0', bindings: { checkout: binding } });

      it.each([
        ['null', 'null'],
        ['an array', '[]'],
        ['a string', '"bindings"'],
        ['a number', '42'],
      ])('rejects a top-level %s', (_label, json) => {
        expect(loadBindings(json)).toEqual({
          type: 'binding',
          message: 'Invalid binding file: expected a JSON object',
        });
      });

      it('rejects bindings given as an array', () => {
        const result = loadBindings('{"version":"1.0","bindings":[{"spanName":"x"}]}');
        expect(result).toMatchObject({ type: 'binding', message: expect.stringContaining('bindings') });
      });

      it('rejects bindings given as null', () => {
        const result = loadBindings('{"version":"1.0","bindings":null}');
        expect(result).toMatchObject({ type: 'binding', message: expect.stringContaining('bindings') });
      });

      it('rejects attributes that are not an array', () => {
        const result = loadBindings(withBinding({ spanName: 'cart.checkout', attributes: { region: 'eu' } }));
        expect(result).toEqual({
          type: 'binding',
          message: 'Invalid attributes for phrase "checkout": expected an array',
        });
      });

      it.each([
        ['missing', { value: 'eu' }],
        ['empty', { key: '', value: 'eu' }],
      ])('rejects an attribute entry with a %s key', (_label, entry) => {
        const result = loadBindings(withBinding({ spanName: 'cart.checkout', attributes: [{ key: 'ok' }, entry] }));
        expect(result).toEqual({
          type: 'binding',
          message: 'Missing or invalid attributes[1].key for phrase "checkout": expected a non-empty string',
        });
      });

      it('rejects an attribute value that is neither string nor number', () => {
        const result = loadBindings(withBinding({ spanName: 'cart.checkout', attributes: [{ key: 'retry', value: true }] }));
        expect(result).toEqual({
          type: 'binding',
          message: 'Invalid attributes[0].value for phrase "checkout": expected a string or finite number',
        });
      });

      it('rejects a non-object errorCondition', () => {
        const result = loadBindings(withBinding({ spanName: 'cart.checkout', errorCondition: 1 }));
        expect(result).toEqual({
          type: 'binding',
          message: 'Invalid errorCondition for phrase "checkout": expected an object with an attribute and exactly one of equals, notEquals, gte, lte',
        });
      });

      describe('errorCondition rule rejections', () => {
        const rejectRule = (rule: unknown): string => {
          const result = loadBindings(withBinding({ spanName: 'cart.checkout', errorCondition: rule }));
          expect(result).toMatchObject({ type: 'binding' });
          const message = (result as { message: string }).message;
          expect(message).toContain('"checkout"');
          return message;
        };

        // Requirement 4.7
        it.each([
          ['a string', 'error'],
          ['an array', [{ attribute: 'x', gte: 1 }]],
          ['null', null],
        ])('rejects an errorCondition that is %s', (_label, rule) => {
          expect(rejectRule(rule)).toContain('expected an object');
        });

        // Requirement 4.8
        it.each([
          ['missing', { gte: 500 }],
          ['empty', { attribute: '', gte: 500 }],
          ['not a string', { attribute: 5, gte: 500 }],
        ])('rejects an attribute that is %s', (_label, rule) => {
          expect(rejectRule(rule)).toContain('"attribute" to be a non-empty string');
        });

        // Requirement 4.9
        it('rejects a rule with zero operators', () => {
          expect(rejectRule({ attribute: 'http.status_code' })).toContain('found none');
        });

        it('rejects a rule with two operators and names them', () => {
          expect(rejectRule({ attribute: 'x', gte: 1, lte: 9 })).toContain('found gte, lte');
        });

        // Requirement 4.10
        it('rejects an unknown key and names it', () => {
          expect(rejectRule({ attribute: 'x', equals: 1, op: 'eq' })).toContain('unknown key "op"');
        });

        // Requirement 4.11
        it.each([
          ['gte', { attribute: 'x', gte: '500' }],
          ['lte', { attribute: 'x', lte: true }],
          ['equals', { attribute: 'x', equals: null }],
          ['notEquals', { attribute: 'x', notEquals: { code: 500 } }],
        ])('rejects a wrong operand type for %s and names the operator', (operator, rule) => {
          expect(rejectRule(rule)).toContain(`expected ${operator} to be`);
        });
      });

      it('loads the error condition examples from the design document', () => {
        const json = `{
          "version": "1.0",
          "bindings": {
            "checkout": {
              "spanName": "http.checkout",
              "errorCondition": { "attribute": "http.status_code", "gte": 500 }
            },
            "payment": {
              "spanName": "payment.charge",
              "errorCondition": { "attribute": "payment.result", "equals": "declined" }
            }
          }
        }`;
        expect(loadBindings(json)).toEqual({
          version: '1.0',
          bindings: {
            checkout: { spanName: 'http.checkout', errorCondition: { attribute: 'http.status_code', gte: 500 } },
            payment: { spanName: 'payment.charge', errorCondition: { attribute: 'payment.result', equals: 'declined' } },
          },
        });
      });

      it('rejects a non-string correlationAttribute', () => {
        const result = loadBindings(withBinding({ spanName: 'cart.checkout', correlationAttribute: ['order.id'] }));
        expect(result).toEqual({
          type: 'binding',
          message: 'Invalid correlationAttribute for phrase "checkout": expected a string',
        });
      });

      it('loads a binding with every optional field set', () => {
        const binding = {
          spanName: 'payment.charge',
          attributes: [{ key: 'payment.provider', value: 'stripe' }, { key: 'http.status_code', value: 500 }, { key: 'retry' }],
          errorCondition: { attribute: 'http.status_code', gte: 500 },
          correlationAttribute: 'order.id',
        };
        const result = loadBindings(withBinding(binding));
        expect(result).toEqual({ version: '1.0', bindings: { checkout: binding } });
      });
    });
  });

  describe('resolveBinding', () => {
    it('should resolve existing phrases', () => {
      const bindings = loadBindings(validBinding);
      if ('version' in bindings) {
        const resolved = resolveBinding('user authentication', bindings);
        expect(resolved).toMatchObject({
          status: 'bound',
          key: 'user authentication',
          binding: { spanName: 'auth.login' },
        });
      }
    });

    it('should resolve a key that appears inside a longer clause', () => {
      const bindings = loadBindings(validBinding);
      if ('version' in bindings) {
        const resolved = resolveBinding('WHEN the shop starts order processing for a cart', bindings);
        expect(resolved).toMatchObject({ status: 'bound', key: 'order processing' });
      }
    });

    it('should report missing for non-existent phrases', () => {
      const bindings = loadBindings(validBinding);
      if ('version' in bindings) {
        expect(resolveBinding('nonexistent', bindings)).toEqual({ status: 'missing' });
      }
    });

    it('should ignore inherited object properties', () => {
      const bindings = loadBindings(validBinding);
      if ('version' in bindings) {
        expect(resolveBinding('constructor', bindings)).toEqual({ status: 'missing' });
      }
    });
  });
});
