import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import type { CatalogProduct } from '../src/catalog-build.js';
import {
  renderDeclinedPage,
  renderErrorPage,
  renderHomePage,
  renderOrderPage,
  renderPaymentFailedPage,
  renderProductPage,
  renderSearchPage,
  type OrderView,
} from '../src/pages.js';

// Feature: demo-shop, Property 3: Pages escape every value
// **Validates: Requirements 1.7**

type Token =
  | { kind: 'start'; name: string; attrs: [string, string][] }
  | { kind: 'end'; name: string }
  | { kind: 'decl'; text: string }
  | { kind: 'text'; text: string };

const NAMED: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

// One pass, so an escaped "&lt;" in the value decodes back to "&lt;" and not to "<".
function decode(raw: string): string {
  return raw.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole, ref: string) => {
    if (ref.startsWith('#x')) return String.fromCodePoint(Number.parseInt(ref.slice(2), 16));
    if (ref.startsWith('#')) return String.fromCodePoint(Number.parseInt(ref.slice(1), 10));
    return NAMED[ref] ?? whole;
  });
}

const isLetter = (ch: string | undefined): boolean => ch !== undefined && /[a-zA-Z]/.test(ch);

/** A tokenizer for the subset of HTML the shop emits; it follows the HTML rules for where tags and attributes start. */
function tokenize(html: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let text = '';
  const flushText = (): void => {
    if (text !== '') tokens.push({ kind: 'text', text: decode(text) });
    text = '';
  };
  while (i < html.length) {
    const ch = html[i]!;
    const next = html[i + 1];
    if (ch === '<' && next === '!') {
      flushText();
      const end = html.indexOf('>', i);
      if (end < 0) throw new Error(`unterminated declaration at ${i}`);
      tokens.push({ kind: 'decl', text: html.slice(i, end + 1) });
      i = end + 1;
    } else if (ch === '<' && next === '/' && isLetter(html[i + 2])) {
      flushText();
      const m = /^<\/([a-zA-Z][a-zA-Z0-9]*)\s*>/.exec(html.slice(i));
      if (!m) throw new Error(`malformed end tag at ${i}`);
      tokens.push({ kind: 'end', name: m[1]!.toLowerCase() });
      i += m[0].length;
    } else if (ch === '<' && isLetter(next)) {
      flushText();
      const nameMatch = /^[a-zA-Z][a-zA-Z0-9-]*/.exec(html.slice(i + 1))!;
      const name = nameMatch[0].toLowerCase();
      i += 1 + nameMatch[0].length;
      const attrs: [string, string][] = [];
      for (;;) {
        while (/\s/.test(html[i] ?? '')) i++;
        if (html[i] === '>') {
          i++;
          break;
        }
        if (html.startsWith('/>', i)) {
          i += 2;
          break;
        }
        const attrName = /^[^\s"'>/=]+/.exec(html.slice(i));
        if (!attrName) throw new Error(`malformed attribute at ${i}`);
        i += attrName[0].length;
        while (/\s/.test(html[i] ?? '')) i++;
        let value = '';
        if (html[i] === '=') {
          i++;
          while (/\s/.test(html[i] ?? '')) i++;
          const quote = html[i];
          if (quote === '"' || quote === "'") {
            const end = html.indexOf(quote, i + 1);
            if (end < 0) throw new Error(`unterminated attribute value at ${i}`);
            value = html.slice(i + 1, end);
            i = end + 1;
          } else {
            const unquoted = /^[^\s>]+/.exec(html.slice(i));
            if (!unquoted) throw new Error(`empty attribute value at ${i}`);
            value = unquoted[0];
            i += unquoted[0].length;
          }
        }
        attrs.push([attrName[0].toLowerCase(), decode(value)]);
      }
      tokens.push({ kind: 'start', name, attrs });
    } else {
      text += ch;
      i++;
    }
  }
  flushText();
  return tokens;
}

/** Tags and attribute names in order; text is left out so only markup is compared. */
function shape(tokens: readonly Token[]): string[] {
  return tokens.flatMap((t) => {
    if (t.kind === 'start') return [`<${t.name} ${t.attrs.map(([n]) => n).join(' ')}>`];
    if (t.kind === 'end') return [`</${t.name}>`];
    if (t.kind === 'decl') return [t.text];
    return [];
  });
}

function texts(tokens: readonly Token[]): string[] {
  return tokens.flatMap((t) => (t.kind === 'text' ? [t.text] : []));
}

function attrValues(tokens: readonly Token[], attr: string): string[] {
  return tokens.flatMap((t) => (t.kind === 'start' ? t.attrs.filter(([n]) => n === attr).map(([, v]) => v) : []));
}

const hostile = fc
  .array(
    fc.oneof(
      fc.constantFrom(
        '<',
        '>',
        '&',
        '"',
        "'",
        '=',
        '/',
        ' ',
        '<script>alert(1)</script>',
        '</title>',
        '</dd>',
        '<a href="x">',
        '" onmouseover="alert(1)',
        "' onfocus='x",
        ' autofocus ',
        '<img src=x onerror=alert(1)>',
        '<!--',
        '-->',
        '&amp;',
        '&lt;',
        '&#39;',
        '<!DOCTYPE html>',
      ),
      fc.string({ maxLength: 6 }),
    ),
    { minLength: 1, maxLength: 8 },
  )
  .map((parts) => parts.join(''))
  .filter((s) => s.length > 0);

const BENIGN = 'x';

function product(fields: { id: string; name: string; firstDate: string; lastDate: string }): CatalogProduct {
  return {
    ...fields,
    priceCents: 199,
    currency: 'EUR',
    unit: 'kg',
    recordCount: 398,
  };
}

const productOf = (v: string): CatalogProduct => product({ id: v, name: v, firstDate: v, lastDate: v });

function expectSameMarkup(hostileHtml: string, benignHtml: string): Token[] {
  const tokens = tokenize(hostileHtml);
  expect(shape(tokens)).toEqual(shape(tokenize(benignHtml)));
  return tokens;
}

function expectInText(tokens: readonly Token[], value: string): void {
  expect(texts(tokens).some((t) => t.includes(value))).toBe(true);
}

function expectProductLink(tokens: readonly Token[], id: string): void {
  expect(attrValues(tokens, 'href')).toContain(`/products/${encodeURIComponent(id)}`);
}

const RUNS = { numRuns: 100 };

describe('Property 3: pages escape every value', () => {
  it('home page', () => {
    fc.assert(
      fc.property(hostile, hostile, (id, name) => {
        const p = product({ id, name, firstDate: '2023-11-07', lastDate: '2026-11-22' });
        const benign = product({ id: BENIGN, name: BENIGN, firstDate: '2023-11-07', lastDate: '2026-11-22' });
        const tokens = expectSameMarkup(renderHomePage([p]), renderHomePage([benign]));
        expectInText(tokens, name);
        expectProductLink(tokens, id);
      }),
      RUNS,
    );
  });

  it('product page', () => {
    fc.assert(
      fc.property(hostile, (v) => {
        const tokens = expectSameMarkup(renderProductPage(productOf(v)), renderProductPage(productOf(BENIGN)));
        expectInText(tokens, v);
        expectInText(tokens, `median of 398 Open Prices records, ${v} to ${v}`);
        expect(attrValues(tokens, 'value')).toContain(v);
      }),
      RUNS,
    );
  });

  it('search page', () => {
    fc.assert(
      fc.property(hostile, hostile, (query, name) => {
        const p = product({ id: name, name, firstDate: '2023-11-07', lastDate: '2026-11-22' });
        const benign = product({ id: BENIGN, name: BENIGN, firstDate: '2023-11-07', lastDate: '2026-11-22' });
        const tokens = expectSameMarkup(renderSearchPage(query, [p]), renderSearchPage(BENIGN, [benign]));
        expectInText(tokens, `Search: ${query}`);
        expectInText(tokens, `Search results for “${query}”`);
        expectInText(tokens, name);
        expect(attrValues(tokens, 'value')).toContain(query);
        expectProductLink(tokens, name);
      }),
      RUNS,
    );
  });

  it('search page with no results', () => {
    fc.assert(
      fc.property(hostile, (query) => {
        const tokens = expectSameMarkup(renderSearchPage(query, []), renderSearchPage(BENIGN, []));
        expectInText(tokens, query);
      }),
      RUNS,
    );
  });

  it('order page', () => {
    fc.assert(
      fc.property(hostile, hostile, hostile, hostile, (id, productName, quantityLabel, currency) => {
        const order: OrderView = { id, productName, quantityLabel, amountCents: 199, currency };
        const benign: OrderView = {
          id: BENIGN,
          productName: BENIGN,
          quantityLabel: BENIGN,
          amountCents: 199,
          currency: BENIGN,
        };
        const tokens = expectSameMarkup(renderOrderPage(order), renderOrderPage(benign));
        expectInText(tokens, `Order ${id}`);
        expectInText(tokens, id);
        expectInText(tokens, productName);
        expectInText(tokens, quantityLabel);
        expectInText(tokens, `1.99 ${currency}`);
      }),
      RUNS,
    );
  });

  it('declined and payment-failed pages', () => {
    fc.assert(
      fc.property(hostile, (v) => {
        for (const render of [renderDeclinedPage, renderPaymentFailedPage]) {
          const tokens = expectSameMarkup(render(productOf(v)), render(productOf(BENIGN)));
          expectInText(tokens, `Back to ${v}`);
          expectProductLink(tokens, v);
        }
      }),
      RUNS,
    );
  });

  it('error page', () => {
    fc.assert(
      fc.property(fc.integer({ min: 400, max: 599 }), hostile, (status, message) => {
        const tokens = expectSameMarkup(renderErrorPage(status, message), renderErrorPage(status, BENIGN));
        expectInText(tokens, message);
      }),
      RUNS,
    );
  });
});
