import type { CatalogProduct } from './catalog-build.js';

/** What the order confirmation page shows; the router builds it from the placed order and its product. */
export interface OrderView {
  id: string;
  productName: string;
  /** The Sold_Quantity as shown, `1 kg` or `1 item`. */
  quantityLabel: string;
  amountCents: number;
  currency: string;
}

const OPEN_PRICES_URL = 'https://prices.openfoodfacts.org';
const ODBL_URL = 'https://opendatacommons.org/licenses/odbl/1.0/';

export const ATTRIBUTION_TEXT =
  `Contains data from Open Prices (${OPEN_PRICES_URL}), a project of Open Food Facts, ` +
  `available under the Open Database License (ODbL) 1.0 (${ODBL_URL}).`;

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch] ?? ch);
}

/** Integer arithmetic, so 199 cents is always `1.99` with no float rounding. */
export function formatPrice(amountCents: number, currency: string): string {
  const sign = amountCents < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(amountCents));
  const cents = String(abs % 100).padStart(2, '0');
  return `${sign}${Math.floor(abs / 100)}.${cents} ${currency}`;
}

export function soldQuantityLabel(unit: CatalogProduct['unit']): '1 kg' | '1 item' {
  return unit === 'kg' ? '1 kg' : '1 item';
}

function productPath(id: string): string {
  return `/products/${encodeURIComponent(id)}`;
}

function layout(title: string, body: string): string {
  const footer =
    `<footer><p>Contains data from Open Prices (<a href="${OPEN_PRICES_URL}">${OPEN_PRICES_URL}</a>), ` +
    `a project of Open Food Facts, available under the Open Database License (ODbL) 1.0 ` +
    `(<a href="${ODBL_URL}">${ODBL_URL}</a>).</p></footer>`;
  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    `<title>${escapeHtml(title)}</title>`,
    '</head>',
    '<body>',
    '<header><p><a href="/">Demo shop</a></p>',
    '<form action="/search" method="get"><label>Search <input type="search" name="q"></label> ',
    '<button type="submit">Search</button></form></header>',
    `<main>${body}</main>`,
    footer,
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

function productList(products: readonly CatalogProduct[]): string {
  if (products.length === 0) return '<p>No products found.</p>';
  const items = products.map(
    (p) => `<li><a href="${escapeHtml(productPath(p.id))}">${escapeHtml(p.name)}</a></li>`,
  );
  return `<ul>\n${items.join('\n')}\n</ul>`;
}

export function renderHomePage(products: readonly CatalogProduct[]): string {
  return layout('Demo shop', `<h1>Products</h1>\n${productList(products)}`);
}

export function renderProductPage(product: CatalogProduct): string {
  const records = product.recordCount === 1 ? 'record' : 'records';
  const body = [
    `<h1>${escapeHtml(product.name)}</h1>`,
    `<p>${escapeHtml(formatPrice(product.priceCents, product.currency))} for ${soldQuantityLabel(product.unit)}</p>`,
    `<p>median of ${product.recordCount} Open Prices ${records}, ` +
      `${escapeHtml(product.firstDate)} to ${escapeHtml(product.lastDate)}</p>`,
    '<form action="/checkout" method="post">',
    `<input type="hidden" name="productId" value="${escapeHtml(product.id)}">`,
    '<label>Card number <input type="text" name="cardNumber" inputmode="numeric" autocomplete="off" required></label>',
    `<button type="submit">Buy ${soldQuantityLabel(product.unit)}</button>`,
    '</form>',
  ].join('\n');
  return layout(product.name, body);
}

export function renderSearchPage(query: string, results: readonly CatalogProduct[]): string {
  const body = [
    `<h1>Search results for “${escapeHtml(query)}”</h1>`,
    `<form action="/search" method="get"><label>Search <input type="search" name="q" value="${escapeHtml(query)}"></label> `,
    '<button type="submit">Search</button></form>',
    productList(results),
  ].join('\n');
  return layout(`Search: ${query}`, body);
}

export function renderOrderPage(order: OrderView): string {
  const body = [
    '<h1>Order confirmed</h1>',
    '<dl>',
    `<dt>Order</dt><dd>${escapeHtml(order.id)}</dd>`,
    `<dt>Product</dt><dd>${escapeHtml(order.productName)}</dd>`,
    `<dt>Quantity</dt><dd>${escapeHtml(order.quantityLabel)}</dd>`,
    `<dt>Amount charged</dt><dd>${escapeHtml(formatPrice(order.amountCents, order.currency))}</dd>`,
    '</dl>',
  ].join('\n');
  return layout(`Order ${order.id}`, body);
}

export function renderDeclinedPage(product: CatalogProduct): string {
  const body = [
    '<h1>Card declined</h1>',
    '<p>Your card was declined. No order was placed and nothing was charged.</p>',
    `<p><a href="${escapeHtml(productPath(product.id))}">Back to ${escapeHtml(product.name)}</a></p>`,
  ].join('\n');
  return layout('Card declined', body);
}

export function renderPaymentFailedPage(product: CatalogProduct): string {
  const body = [
    '<h1>Payment failed</h1>',
    '<p>The payment failed. No order was placed.</p>',
    `<p><a href="${escapeHtml(productPath(product.id))}">Back to ${escapeHtml(product.name)}</a></p>`,
  ].join('\n');
  return layout('Payment failed', body);
}

export function renderErrorPage(status: number, message: string): string {
  const body = `<h1>${status}</h1>\n<p>${escapeHtml(message)}</p>`;
  return layout(`Error ${status}`, body);
}
