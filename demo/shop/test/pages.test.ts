import { describe, expect, it } from 'vitest';
import type { CatalogProduct } from '../src/catalog-build.js';
import {
  ATTRIBUTION_TEXT,
  escapeHtml,
  formatPrice,
  renderDeclinedPage,
  renderErrorPage,
  renderHomePage,
  renderOrderPage,
  renderPaymentFailedPage,
  renderProductPage,
  renderSearchPage,
} from '../src/pages.js';

const bananas: CatalogProduct = {
  id: 'bananas',
  name: 'Bananas',
  priceCents: 199,
  currency: 'EUR',
  unit: 'kg',
  recordCount: 398,
  firstDate: '2023-11-07',
  lastDate: '2026-11-22',
};
const lemon: CatalogProduct = { ...bananas, id: 'lemons', name: 'Lemons', priceCents: 45, unit: 'item', recordCount: 1 };

function text(html: string): string {
  return html.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ');
}

const allPages = (): string[] => [
  renderHomePage([bananas, lemon]),
  renderProductPage(bananas),
  renderSearchPage('ban', [bananas]),
  renderOrderPage({ id: 'o-1', productName: 'Bananas', quantityLabel: '1 kg', amountCents: 199, currency: 'EUR' }),
  renderDeclinedPage(bananas),
  renderPaymentFailedPage(bananas),
  renderErrorPage(404, 'Not found'),
];

describe('escapeHtml', () => {
  it('replaces the five HTML-special characters', () => {
    expect(escapeHtml(`<a href="x">Tom & Jerry's</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;Tom &amp; Jerry&#39;s&lt;/a&gt;',
    );
  });

  it('leaves other text unchanged', () => {
    expect(escapeHtml('Bananas 1.99 EUR')).toBe('Bananas 1.99 EUR');
  });
});

describe('formatPrice', () => {
  it('formats cents with two decimals', () => {
    expect(formatPrice(199, 'EUR')).toBe('1.99 EUR');
    expect(formatPrice(5, 'EUR')).toBe('0.05 EUR');
    expect(formatPrice(1200, 'EUR')).toBe('12.00 EUR');
  });
});

describe('pages', () => {
  it('product page shows price per Sold_Quantity, the records line and a checkout form', () => {
    const html = renderProductPage(bananas);
    expect(text(html)).toContain('1.99 EUR for 1 kg');
    expect(text(html)).toContain('median of 398 Open Prices records, 2023-11-07 to 2026-11-22');
    expect(html).toContain('<form action="/checkout" method="post">');
    expect(html).toContain('name="productId" value="bananas"');
    expect(html).toContain('name="cardNumber"');
  });

  it('product page priced per item says "for 1 item" and a singular record', () => {
    const html = text(renderProductPage(lemon));
    expect(html).toContain('0.45 EUR for 1 item');
    expect(html).toContain('median of 1 Open Prices record,');
  });

  it('home page links to every product', () => {
    const html = renderHomePage([bananas, lemon]);
    expect(html).toContain('<a href="/products/bananas">Bananas</a>');
    expect(html).toContain('<a href="/products/lemons">Lemons</a>');
  });

  it('search page lists results and keeps the query in the form', () => {
    const html = renderSearchPage('ban', [bananas]);
    expect(html).toContain('<a href="/products/bananas">Bananas</a>');
    expect(html).toContain('name="q" value="ban"');
    expect(text(renderSearchPage('zzz', []))).toContain('No products found.');
  });

  it('order page shows the id, product, Sold_Quantity and amount charged', () => {
    const html = renderOrderPage({
      id: 'o-1',
      productName: 'Bananas',
      quantityLabel: '1 kg',
      amountCents: 199,
      currency: 'EUR',
    });
    expect(html).toContain('<dt>Order</dt><dd>o-1</dd>');
    expect(html).toContain('<dt>Product</dt><dd>Bananas</dd>');
    expect(html).toContain('<dt>Quantity</dt><dd>1 kg</dd>');
    expect(html).toContain('<dt>Amount charged</dt><dd>1.99 EUR</dd>');
  });

  it('declined and payment-failed pages say what happened', () => {
    expect(text(renderDeclinedPage(bananas))).toContain('Your card was declined.');
    expect(text(renderPaymentFailedPage(bananas))).toContain('The payment failed.');
  });

  it('escapes values written into the page', () => {
    const html = renderSearchPage('<script>alert("x")</script>', []);
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
  });

  it('every page is plain HTML5 with the attribution footer and both links', () => {
    for (const html of allPages()) {
      expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
      expect(html).not.toMatch(/<style|<link|style=/i);
      expect(text(html)).toContain(ATTRIBUTION_TEXT);
      expect(html).toContain('<a href="https://prices.openfoodfacts.org">');
      expect(html).toContain('<a href="https://opendatacommons.org/licenses/odbl/1.0/">');
    }
  });
});
