import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { isAuthorized, parseMediaType } from '../../src/otlp/receiver.js';

const ACCEPTED = ['application/json', 'application/x-protobuf'] as const;

const randomCase = (s: string): fc.Arbitrary<string> =>
  fc
    .array(fc.boolean(), { minLength: s.length, maxLength: s.length })
    .map((flags) => [...s].map((c, i) => (flags[i] ? c.toUpperCase() : c.toLowerCase())).join(''));

const ows = fc.array(fc.constantFrom(' ', '\t'), { maxLength: 3 }).map((cs) => cs.join(''));

const token = fc.stringMatching(/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,12}$/);

const parameter = fc
  .tuple(ows, token, token, ows)
  .map(([lead, name, value, trail]) => `;${lead}${name}=${value}${trail}`);

const parameters = fc.array(parameter, { maxLength: 3 }).map((ps) => ps.join(''));

const header = (mediaType: fc.Arbitrary<string>): fc.Arbitrary<string> =>
  fc.tuple(ows, mediaType, ows, parameters).map(([a, m, b, p]) => `${a}${m}${b}${p}`);

const nearMisses = fc.constantFrom(
  'application/jsonx',
  'application/json-seq',
  'text/json',
  'application/protobuf',
  'application/x-protobuf2',
  'application/xprotobuf',
  'application/ json',
  'application',
);

const otherMediaType = fc
  .oneof(fc.tuple(token, token).map(([t, s]) => `${t}/${s}`), nearMisses)
  .filter((m) => !(ACCEPTED as readonly string[]).includes(m.toLowerCase()));

describe('parseMediaType', () => {
  // Feature: telemetry-hunt, Property 6: For any casing of application/json or application/x-protobuf, with any surrounding whitespace and any list of ; name=value parameters, parseMediaType returns the lowercase media type; and for any other media type it returns a value that the receiver does not accept
  // **Validates: Requirements 1.6, 2.1**
  it('returns the lowercase accepted media type regardless of case, whitespace and parameters', () => {
    const accepted = fc.constantFrom(...ACCEPTED).chain((m) => fc.tuple(fc.constant(m), header(randomCase(m))));
    fc.assert(
      fc.property(accepted, ([expected, value]) => {
        expect(parseMediaType(value)).toBe(expected);
      }),
      { numRuns: 200 },
    );
  });

  it('never returns an accepted media type for any other media type', () => {
    fc.assert(
      fc.property(header(otherMediaType), (value) => {
        const parsed = parseMediaType(value);
        expect(parsed === undefined || !(ACCEPTED as readonly string[]).includes(parsed)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });
});

// Well-formed strings only: Node decodes header bytes as latin1, so a lone surrogate can never reach isAuthorized.
const authToken = fc.oneof(
  fc.string({ unit: 'binary', maxLength: 24 }),
  fc.stringMatching(/^[A-Za-z0-9._~+/=-]{1,40}$/),
);

const codePoints = (s: string): string[] => [...s];

const nearMissHeader = (t: string): fc.Arbitrary<string> => {
  const variants: fc.Arbitrary<string>[] = [
    fc.constantFrom(
      `bearer ${t}`,
      `BEARER ${t}`,
      `Bearer  ${t}`,
      `Bearer\t${t}`,
      ` Bearer ${t}`,
      `Bearer ${t} `,
      `Bearer${t}`,
      `Basic ${t}`,
      t,
      `Bearer ${codePoints(t).slice(0, -1).join('')}`,
      `Bearer ${codePoints(t).slice(1).join('')}`,
    ),
    fc.string({ unit: 'binary', minLength: 1, maxLength: 3 }).map((s) => `Bearer ${t}${s}`),
    fc.string({ unit: 'binary', minLength: 1, maxLength: 3 }).map((s) => `Bearer ${s}${t}`),
  ];
  if (t.length > 0) {
    // Swap one code point for a multi-byte one, so string length may match while byte length differs.
    variants.push(
      fc.tuple(fc.nat(), fc.constantFrom('é', 'ß', '€', '😀', '\u00a0')).map(([i, c]) => {
        const cps = codePoints(t);
        cps[i % cps.length] = c;
        return `Bearer ${cps.join('')}`;
      }),
    );
  }
  return fc.oneof(...variants);
};

const authHeader = (t: string): fc.Arbitrary<string | undefined> =>
  fc.oneof(
    fc.constant(`Bearer ${t}`),
    nearMissHeader(t),
    fc.string({ unit: 'binary', maxLength: 50 }),
    fc.constant(undefined),
  );

describe('isAuthorized', () => {
  // Feature: telemetry-hunt, Property 7: For any token and any header value, isAuthorized(header, token) is true if and only if the header equals `Bearer ` followed by the token; and for any header, including none, isAuthorized(header, undefined) is true
  // **Validates: Requirements 2.9, 2.10**
  it('accepts a header exactly when it equals Bearer followed by the token', () => {
    const pair = authToken.chain((t) => fc.tuple(fc.constant(t), authHeader(t)));
    fc.assert(
      fc.property(pair, ([t, header]) => {
        expect(isAuthorized(header, t)).toBe(header === `Bearer ${t}`);
      }),
      { numRuns: 500 },
    );
  });

  it('accepts any header, including none, when no token is set', () => {
    const anyHeader = authToken.chain((t) => authHeader(t));
    fc.assert(
      fc.property(anyHeader, (header) => {
        expect(isAuthorized(header, undefined)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });
});
