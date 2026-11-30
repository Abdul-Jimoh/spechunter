import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import type { BindingView } from '../../src/api/types.js';
import { searchTerms } from '../../src/bugfix/terms.js';

// Feature: bugfix-and-mcp, Property 21: Search terms are the bound names, routes and segments
// **Validates: Requirements 12.1, 12.7, 12.9**

// Small pools so that names, routes and segments collide often and deduplication is exercised.
const literalSegment = fc.constantFrom('products', 'cart', 'orders', 'items', 'api', 'v1', 'checkout');
const placeholderSegment = fc.constantFrom(':id', '{orderId}', '[n]', '*rest', ':sku');
const segment = fc.oneof(literalSegment, placeholderSegment);

const path = fc
  .tuple(fc.array(segment, { maxLength: 4 }), fc.boolean())
  .map(([segments, trailing]) => {
    const joined = '/' + segments.join('/');
    return trailing && segments.length > 0 ? joined + '/' : joined;
  });

const method = fc.constantFrom('GET', 'POST', 'PUT', 'DELETE', 'PATCH');

const spanName = fc.oneof(
  fc.tuple(method, path).map(([m, p]) => `${m} ${p}`),
  fc.constantFrom('checkout.submit', 'email.send', 'db.query', 'cart', 'products', '/cart'),
  path.map((p) => `get ${p}`),
  fc.tuple(method, literalSegment).map(([m, s]) => `${m} ${s}`),
  fc.tuple(method, path).map(([m, p]) => `${m}  ${p}`),
);

type RouteFilter = { kind: 'none' } | { kind: 'string'; value: string } | { kind: 'number'; value: number } | { kind: 'valueless' };

const routeFilter: fc.Arbitrary<RouteFilter> = fc.oneof(
  fc.constant({ kind: 'none' } as const),
  path.map((value) => ({ kind: 'string', value }) as const),
  fc.constant({ kind: 'string', value: '' } as const),
  fc.integer({ min: 0, max: 999 }).map((value) => ({ kind: 'number', value }) as const),
  fc.constant({ kind: 'valueless' } as const),
);

const otherFilters = fc.array(
  fc.record({ key: fc.constantFrom('http.method', 'shop.step'), value: fc.constantFrom('GET', 'pay', 200) }),
  { maxLength: 2 },
);

const binding = (role: BindingView['role']): fc.Arbitrary<BindingView> =>
  fc.tuple(spanName, routeFilter, otherFilters, fc.boolean()).map(([name, route, others, routeFirst]) => {
    const filter =
      route.kind === 'none'
        ? []
        : route.kind === 'valueless'
          ? [{ key: 'http.route' }]
          : [{ key: 'http.route', value: route.value }];
    return { role, spanName: name, attributes: routeFirst ? [...filter, ...others] : [...others, ...filter] };
  });

const check = fc.oneof(
  binding('span').map((b) => ({ bindings: [b] })),
  fc.tuple(binding('trigger'), binding('response')).map(([t, r]) => ({ bindings: [t, r] })),
);

// Oracle written without the implementation's regular expression.
function oracleRoute(b: BindingView): string | undefined {
  const filter = b.attributes.find((a) => a.key === 'http.route');
  if (filter !== undefined && typeof filter.value === 'string' && filter.value.length > 0) return filter.value;
  const space = b.spanName.indexOf(' ');
  if (space < 1) return undefined;
  const verb = b.spanName.slice(0, space);
  for (const ch of verb) if (ch < 'A' || ch > 'Z') return undefined;
  const rest = b.spanName.slice(space + 1);
  return rest.startsWith('/') ? rest : undefined;
}

function oracleSegment(route: string): string | undefined {
  const parts = route.split('/');
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i] as string;
    if (p.length > 0 && !':{[*'.includes(p[0] as string)) return p;
  }
  return undefined;
}

function oracleTerms(bindings: BindingView[]): string[] {
  const out: string[] = [];
  const add = (t: string | undefined) => {
    if (t !== undefined && !out.includes(t)) out.push(t);
  };
  const routes = bindings.map(oracleRoute);
  for (const b of bindings) add(b.spanName);
  for (const r of routes) add(r);
  for (const r of routes) if (r !== undefined) add(oracleSegment(r));
  return out;
}

describe('Property 21: search terms are the bound names, routes and segments', () => {
  it('matches the oracle: names, then routes, then segments, unique and non-empty', () => {
    fc.assert(
      fc.property(check, (c) => {
        const terms = searchTerms(c);
        expect(terms).toEqual(oracleTerms(c.bindings));
        expect(new Set(terms).size).toBe(terms.length);
        for (const t of terms) expect(t.length).toBeGreaterThan(0);

        // The bound span names lead, in binding order (span, or trigger then response).
        const names = [...new Set(c.bindings.map((b) => b.spanName))];
        expect(terms.slice(0, names.length)).toEqual(names);

        // An empty http.route filter counts as no route filter (12.9).
        for (const b of c.bindings) {
          const route = b.attributes.find((a) => a.key === 'http.route');
          if (route?.value === '') {
            const withoutFilter = { ...b, attributes: b.attributes.filter((a) => a !== route) };
            expect(searchTerms({ bindings: [b] })).toEqual(searchTerms({ bindings: [withoutFilter] }));
          }
        }
      }),
      { numRuns: 200 },
    );
  });
});
