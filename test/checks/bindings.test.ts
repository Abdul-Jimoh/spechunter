import { describe, it, expect } from 'vitest';
import { loadBindings, resolveBinding } from '../../src/checks/bindings.js';

describe('Binding File Loader', () => {
  const validBinding = `{
    "version": "1.0",
    "bindings": {
      "user authentication": {
        "spanName": "auth.login",
        "errorCondition": "error"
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

      it('rejects a non-string errorCondition', () => {
        const result = loadBindings(withBinding({ spanName: 'cart.checkout', errorCondition: 1 }));
        expect(result).toEqual({
          type: 'binding',
          message: 'Invalid errorCondition for phrase "checkout": expected a string',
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
          errorCondition: 'error',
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
