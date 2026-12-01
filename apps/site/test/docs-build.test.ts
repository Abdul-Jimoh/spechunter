// @vitest-environment node
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { docsPageMarkup, headingAnchor, renderDocs, type DocsInput } from '../build/docs.js';

type Page = { slug: string; title: string; file: string; group: string; source: string };

function input(pages: readonly Page[], extraNames: readonly string[] = []): DocsInput {
  const files = new Map(pages.map((p) => [p.file, p.source]));
  return {
    manifestText: JSON.stringify({ pages: pages.map(({ source: _s, ...entry }) => entry) }),
    names: ['manifest.json', ...pages.map((p) => p.file), ...extraNames],
    read: (name) => files.get(name) ?? '',
  };
}

const quick: Page = {
  slug: 'quickstart',
  title: 'Quickstart',
  file: 'quickstart.md',
  group: 'Start',
  source: '# Quickstart\n\nIntro.\n\n## 1. Start the demo\n\nText.\n\n### Detail\n\n## 2. Break the shop\n',
};
const api: Page = {
  slug: 'hunt-api',
  title: 'Hunt API',
  file: 'hunt-api.md',
  group: 'Reference',
  source: '# Hunt API\n\n## Routes\n\nSee [the start](quickstart.md#1-start-the-demo) and [break](/docs/quickstart#2-break-the-shop).\n',
};

// Node environment: the build module resolves paths from its file URL.
const doc = (html: string): Document => new JSDOM(`<body>${html}</body>`).window.document;

describe('renderDocs', () => {
  it('shows HTML written in a Docs_Page as text (interface 17.5)', () => {
    const page = { ...quick, source: '# Quickstart\n\n<script>alert(1)</script>\n\nA <b>bold</b> word.\n' };
    const [rendered] = renderDocs(input([page])).pages;
    const body = doc(rendered!.body);
    expect(body.querySelector('script')).toBeNull();
    expect(body.querySelector('b')).toBeNull();
    expect(body.body.textContent).toContain('<script>alert(1)</script>');
    expect(body.body.textContent).toContain('A <b>bold</b> word.');
  });

  it('gives every heading a stable anchor built from its text (interface 17.6)', () => {
    expect(headingAnchor('1. Start the demo')).toBe('1-start-the-demo');
    expect(headingAnchor('Send traces (OTLP)')).toBe('send-traces-otlp');
    expect(headingAnchor('`SPECHUNTER_PORT`')).toBe('spechunter-port');
    const page = { ...quick, source: '# Quickstart\n\n## Main\n\n## Setup\n\n## Setup\n' };
    const first = renderDocs(input([page])).pages[0]!;
    const again = renderDocs(input([page])).pages[0]!;
    expect(first.headings.map((h) => h.id)).toEqual(['quickstart', 'main-2', 'setup', 'setup-2']);
    expect(again.headings).toEqual(first.headings);
    expect(doc(first.body).querySelector('h2')!.id).toBe('main-2');
  });

  it('resolves .md and /docs links and builds the sidebar, contents and next link (interface 17.2-17.4)', () => {
    const { pages } = renderDocs(input([quick, api]));
    const hrefs = Array.from(doc(pages[1]!.body).querySelectorAll('a'), (a) => a.getAttribute('href'));
    expect(hrefs).toEqual(['/docs/quickstart#1-start-the-demo', '/docs/quickstart#2-break-the-shop']);

    const first = doc(docsPageMarkup(pages, pages[0]!));
    expect(Array.from(first.querySelectorAll('.docs-sidebar__label'), (n) => n.textContent)).toEqual(['Start', 'Reference']);
    expect(first.querySelector('.docs-sidebar [aria-current="page"]')!.getAttribute('href')).toBe('/docs/quickstart');
    expect(Array.from(first.querySelectorAll('.docs-toc a'), (a) => a.getAttribute('href'))).toEqual([
      '#1-start-the-demo',
      '#2-break-the-shop',
    ]);
    expect(first.querySelector('.docs-next a')!.getAttribute('href')).toBe('/docs/hunt-api');
    expect(doc(docsPageMarkup(pages, pages[1]!)).querySelector('.docs-next')).toBeNull();
  });

  it('fails naming the file when the Docs_Manifest and the Docs_Folder disagree (interface 17.9)', () => {
    const missing = input([quick]);
    expect(() => renderDocs({ ...missing, names: ['manifest.json'] })).toThrow(/docs\/guide\/quickstart\.md, which does not exist/);
    expect(() => renderDocs(input([quick], ['extra.md']))).toThrow(/docs\/guide\/extra\.md is not listed/);
    const outside = { ...quick, file: '../PROGRESS.md' };
    expect(() => renderDocs(input([outside]))).toThrow(/\.\.\/PROGRESS\.md/);
  });

  it('fails naming the page and the link on a dangling slug or anchor (interface 17.10)', () => {
    const slug = { ...api, source: '# Hunt API\n\nSee [nowhere](/docs/nowhere).\n' };
    expect(() => renderDocs(input([quick, slug]))).toThrow(/docs\/guide\/hunt-api\.md \(page hunt-api\) links to \/docs\/nowhere/);
    const anchor = { ...api, source: '# Hunt API\n\nSee [gone](quickstart.md#gone).\n' };
    expect(() => renderDocs(input([quick, anchor]))).toThrow(/hunt-api\.md \(page hunt-api\) links to quickstart\.md#gone/);
    const local = { ...api, source: '# Hunt API\n\nSee [here](#nope).\n' };
    expect(() => renderDocs(input([quick, local]))).toThrow(/links to #nope/);
    const md = { ...api, source: '# Hunt API\n\nSee [x](missing.md).\n' };
    expect(() => renderDocs(input([quick, md]))).toThrow(/links to missing\.md/);
  });

  it('writes the Docs_Index with each page title, its headings and body text (interface 17.7)', () => {
    const { index } = renderDocs(input([quick, api]));
    expect(index.pages[0]).toMatchObject({ slug: 'quickstart', title: 'Quickstart', text: 'Intro.' });
    expect(index.pages[0]!.sections.map((s) => [s.id, s.text])).toEqual([
      ['1-start-the-demo', 'Text.'],
      ['detail', ''],
      ['2-break-the-shop', ''],
    ]);
  });
});
