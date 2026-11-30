import { describe, it, expect } from 'vitest';
import type { BindingView } from '../../src/api/types.js';
import { routeBinding, routeSegment, searchTerms } from '../../src/bugfix/terms.js';

const view = (role: BindingView['role'], spanName: string, attributes: BindingView['attributes'] = []): BindingView => ({
  role,
  spanName,
  attributes,
});

describe('routeBinding', () => {
  it('takes the path of a <METHOD> /path span name', () => {
    expect(routeBinding({ spanName: 'GET /products/:id' })).toBe('/products/:id');
    expect(routeBinding({ spanName: 'POST /' })).toBe('/');
  });

  it('prefers a string http.route filter value over the span name', () => {
    const binding = { spanName: 'GET /p/:id', attributes: [{ key: 'http.route', value: '/products/{id}' }] };
    expect(routeBinding(binding)).toBe('/products/{id}');
  });

  it('ignores a numeric or valueless http.route filter and falls back to the span name', () => {
    expect(routeBinding({ spanName: 'GET /cart', attributes: [{ key: 'http.route', value: 3 }] })).toBe('/cart');
    expect(routeBinding({ spanName: 'GET /cart', attributes: [{ key: 'http.route' }] })).toBe('/cart');
  });

  it('gives no route for a span name outside the method form', () => {
    expect(routeBinding({ spanName: 'checkout.submit' })).toBeUndefined();
    expect(routeBinding({ spanName: 'get /products' })).toBeUndefined();
    expect(routeBinding({ spanName: 'GET products' })).toBeUndefined();
  });
});

describe('routeSegment', () => {
  it('takes the last segment that is not a placeholder', () => {
    expect(routeSegment('/products/:id')).toBe('products');
    expect(routeSegment('/api/orders/{orderId}/items/[n]/*rest')).toBe('items');
    expect(routeSegment('/checkout/')).toBe('checkout');
  });

  it('gives no segment for / and /:id', () => {
    expect(routeSegment('/')).toBeUndefined();
    expect(routeSegment('/:id')).toBeUndefined();
  });
});

describe('searchTerms', () => {
  it('lists the span name, its route and its segment', () => {
    expect(searchTerms({ bindings: [view('span', 'GET /products/:id')] })).toEqual([
      'GET /products/:id',
      '/products/:id',
      'products',
    ]);
  });

  it('lists a sequence check trigger then response, names before routes before segments', () => {
    const bindings = [view('trigger', 'POST /orders'), view('response', 'email.send')];
    expect(searchTerms({ bindings })).toEqual(['POST /orders', 'email.send', '/orders', 'orders']);
  });

  it('drops duplicates, keeping the first occurrence', () => {
    const bindings = [view('trigger', 'GET /cart'), view('response', 'cart', [{ key: 'http.route', value: '/cart' }])];
    expect(searchTerms({ bindings })).toEqual(['GET /cart', 'cart', '/cart']);
  });
});
