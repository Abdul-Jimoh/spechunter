import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderMatches, searchDocs, startDocsSearch } from '../src/docs/search.js';
import type { DocsIndex } from '../src/docs/types.js';

const index: DocsIndex = {
  pages: [
    {
      slug: 'quickstart',
      title: 'Quickstart',
      text: 'Run SpecHunter against the demo shop.',
      sections: [{ id: '2-break-the-shop', heading: '2. Break the shop', level: 2, text: 'Turn on payment-failure.' }],
    },
    {
      slug: 'environment-variables',
      title: 'Environment variables',
      text: 'Every variable.',
      sections: [{ id: 'hunt-server', heading: 'Hunt server', level: 2, text: 'SPECHUNTER_PORT is the listen port.' }],
    },
  ],
};

describe('searchDocs', () => {
  it('lists matching page titles and headings, each linking to its section (interface 17.7)', () => {
    expect(searchDocs(index, 'environment')).toEqual([
      { title: 'Environment variables', page: 'Environment variables', href: '/docs/environment-variables' },
    ]);
    expect(searchDocs(index, 'spechunter_port listen')).toEqual([
      { title: 'Hunt server', page: 'Environment variables', href: '/docs/environment-variables#hunt-server' },
    ]);
    expect(searchDocs(index, 'BREAK')).toEqual([
      { title: '2. Break the shop', page: 'Quickstart', href: '/docs/quickstart#2-break-the-shop' },
    ]);
    expect(searchDocs(index, '   ')).toEqual([]);
  });

  it('finds nothing when one word of the query is in no page', () => {
    expect(searchDocs(index, 'shop kubernetes')).toEqual([]);
  });
});

describe('the Docs search box', () => {
  beforeEach(() => {
    document.body.innerHTML =
      '<div role="status" aria-live="polite" data-live-region></div>' +
      '<input type="search" data-docs-search><div data-docs-results hidden></div>';
  });

  const results = (): HTMLElement => document.querySelector<HTMLElement>('[data-docs-results]')!;

  it('states that no page matches (interface 17.8)', () => {
    renderMatches(document, results(), '<img src=x>', []);
    expect(results().hidden).toBe(false);
    expect(results().textContent).toBe('No page matches “<img src=x>”.');
    expect(results().querySelector('img')).toBeNull();
    renderMatches(document, results(), '', []);
    expect(results().hidden).toBe(true);
  });

  it('searches the fetched Docs_Index as the user types', async () => {
    const urls: string[] = [];
    const fetchFn = (async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify(index));
    }) as typeof fetch;
    startDocsSearch(document, fetchFn);
    const input = document.querySelector<HTMLInputElement>('[data-docs-search]')!;
    input.value = 'payment';
    input.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(results().querySelectorAll('a')).toHaveLength(1));
    expect(results().querySelector('a')!.getAttribute('href')).toBe('/docs/quickstart#2-break-the-shop');
    expect(results().textContent).toContain('2. Break the shop');
    expect(urls).toEqual(['/docs-index.json']);
    expect(document.querySelector('[data-live-region]')!.textContent).toBe('1 match.');

    input.value = 'zzz';
    input.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(results().textContent).toBe('No page matches “zzz”.'));
    expect(urls).toHaveLength(1);
  });
});
