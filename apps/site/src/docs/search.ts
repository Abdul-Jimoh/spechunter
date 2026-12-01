import { announce } from '../shell/live.js';
import type { DocsIndex } from './types.js';

export const DOCS_INDEX_URL = '/docs-index.json';
const MAX_MATCHES = 20;

export interface DocsMatch {
  /** The page title, or the heading for a match inside a section. */
  title: string;
  /** The page title, shown under a heading match. */
  page: string;
  href: string;
}

const words = (query: string): string[] => query.toLowerCase().split(/\s+/).filter((w) => w !== '');
const hasAll = (text: string, terms: readonly string[]): boolean => {
  const lower = text.toLowerCase();
  return terms.every((t) => lower.includes(t));
};

/** The page titles and headings whose text holds every word of the query, in Docs_Manifest order (interface 17.7). */
export function searchDocs(index: DocsIndex, query: string): DocsMatch[] {
  const terms = words(query);
  if (terms.length === 0) return [];
  const matches: DocsMatch[] = [];
  for (const page of index.pages) {
    const href = `/docs/${page.slug}`;
    if (hasAll(`${page.title} ${page.text}`, terms)) matches.push({ title: page.title, page: page.title, href });
    for (const section of page.sections) {
      if (hasAll(`${section.heading} ${section.text}`, terms)) {
        matches.push({ title: section.heading, page: page.title, href: `${href}#${section.id}` });
      }
    }
  }
  return matches;
}

function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Shows the matches of a query, or the statement that no page matches (interface 17.8). */
export function renderMatches(doc: Document, results: HTMLElement, query: string, matches: readonly DocsMatch[]): void {
  results.replaceChildren();
  if (query.trim() === '') {
    results.hidden = true;
    return;
  }
  results.hidden = false;
  if (matches.length === 0) {
    results.append(el(doc, 'p', 'docs-search__status', `No page matches “${query.trim()}”.`));
    announce(doc, 'No page matches.');
    return;
  }
  const list = el(doc, 'ul', 'docs-search__list');
  for (const match of matches.slice(0, MAX_MATCHES)) {
    const link = el(doc, 'a', 'docs-search__link');
    link.href = match.href;
    link.append(el(doc, 'span', 'docs-search__title', match.title));
    if (match.title !== match.page) link.append(el(doc, 'span', 'docs-search__page', match.page));
    const item = el(doc, 'li', 'docs-search__item');
    item.append(link);
    list.append(item);
  }
  results.append(list);
  if (matches.length > MAX_MATCHES) {
    results.append(el(doc, 'p', 'docs-search__status', `Showing the first ${MAX_MATCHES} of ${matches.length} matches.`));
  }
  announce(doc, `${matches.length} ${matches.length === 1 ? 'match' : 'matches'}.`);
}

/** Wires the header search box to the Docs_Index, which is fetched the first time the box is used. */
export function startDocsSearch(doc: Document, fetchFn: typeof fetch = fetch): void {
  const input = doc.querySelector<HTMLInputElement>('[data-docs-search]');
  const results = doc.querySelector<HTMLElement>('[data-docs-results]');
  if (input === null || results === null) return;
  let index: Promise<DocsIndex | undefined> | undefined;
  const load = (): Promise<DocsIndex | undefined> =>
    (index ??= fetchFn(DOCS_INDEX_URL)
      .then((r) => (r.ok ? (r.json() as Promise<DocsIndex>) : undefined))
      .catch(() => undefined));
  const update = async (): Promise<void> => {
    const query = input.value;
    const loaded = await load();
    if (input.value !== query) return;
    if (loaded === undefined) {
      results.hidden = false;
      results.replaceChildren(el(doc, 'p', 'docs-search__status', 'Search is unavailable: the docs index did not load.'));
      return;
    }
    renderMatches(doc, results, query, searchDocs(loaded, query));
  };
  input.addEventListener('input', () => void update());
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    input.value = '';
    renderMatches(doc, results, '', []);
  });
}
