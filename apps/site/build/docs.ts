import { mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import MarkdownIt, { type Token } from 'markdown-it';
import { pageEntry } from '../../../src/site/static.js';
import type { DocsIndex, DocsIndexSection } from '../src/docs/types.js';
import { PAGE_META, shortDescription, withMeta, type PageMeta } from './meta.js';
import { DEFAULT_OUT_DIR } from './vite.js';

/** The Docs_Folder, `docs/guide/`, relative to the repository root. */
export const DOCS_FOLDER = 'docs/guide';
export const MANIFEST_FILE = `${DOCS_FOLDER}/manifest.json`;
/** Where the Docs_Index is written in the Site_Assets; `src/docs/search.ts` fetches it from `/docs-index.json`. */
export const DOCS_INDEX_FILE = 'docs-index.json';

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const SLUG = /^[a-z0-9][a-z0-9-]*$/;
const FILE_NAME = /^[a-z0-9][a-z0-9-]*\.md$/;
/** The template entry `apps/site/docs/index.html` keeps its fallback content between these two markers. */
export const DOCS_START = '<!-- docs-page -->';
export const DOCS_END = '<!-- /docs-page -->';
/** Ids the page itself uses, which a heading anchor must not take. */
const RESERVED_IDS = new Set(['main', 'docs-search']);

export interface DocsManifestPage {
  slug: string;
  title: string;
  file: string;
  group: string;
}

export interface DocsHeading {
  level: number;
  text: string;
  id: string;
}

export interface RenderedDocsPage extends DocsManifestPage {
  /** The page's markdown rendered to HTML, raw HTML shown as text (interface 17.5). */
  body: string;
  headings: DocsHeading[];
}

export interface DocsInput {
  manifestText: string;
  /** The names of the files in the Docs_Folder. */
  names: readonly string[];
  /** Reads one Docs_Folder file named in the Docs_Manifest. */
  read(name: string): string;
}

const md = new MarkdownIt({ html: false, linkify: false, typographer: false });

const docPath = (file: string): string => `${DOCS_FOLDER}/${file}`;

export function parseManifest(text: string): DocsManifestPage[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new Error(`${MANIFEST_FILE} is not valid JSON: ${(error as Error).message}`);
  }
  const pages = (data as { pages?: unknown } | null)?.pages;
  if (!Array.isArray(pages) || pages.length === 0) throw new Error(`${MANIFEST_FILE} must hold a non-empty "pages" list`);
  const slugs = new Set<string>();
  const files = new Set<string>();
  return pages.map((entry: unknown, i): DocsManifestPage => {
    const e = (entry ?? {}) as Record<string, unknown>;
    for (const key of ['slug', 'title', 'file', 'group'] as const) {
      if (typeof e[key] !== 'string' || (e[key] as string).trim() === '') {
        throw new Error(`${MANIFEST_FILE}: page ${i + 1} needs a non-empty string "${key}"`);
      }
    }
    const page = { slug: e.slug, title: e.title, file: e.file, group: e.group } as DocsManifestPage;
    // A file name with a slash or dots could resolve outside the Docs_Folder (interface 19.3).
    if (!FILE_NAME.test(page.file)) throw new Error(`${MANIFEST_FILE} names ${page.file}, which is not a file of ${DOCS_FOLDER}`);
    if (!SLUG.test(page.slug)) throw new Error(`${MANIFEST_FILE}: slug ${page.slug} must be lower-case letters, digits and dashes`);
    if (slugs.has(page.slug)) throw new Error(`${MANIFEST_FILE} lists the slug ${page.slug} twice`);
    if (files.has(page.file)) throw new Error(`${MANIFEST_FILE} lists ${docPath(page.file)} twice`);
    slugs.add(page.slug);
    files.add(page.file);
    return page;
  });
}

/** The anchor of a heading: its text in lower case, letters and digits joined by single dashes (interface 17.6). */
export function headingAnchor(text: string): string {
  const base = text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base === '' ? 'section' : base;
}

function inlineText(token: Token | undefined): string {
  if (token === undefined) return '';
  return (token.children ?? [])
    .filter((t) => t.type === 'text' || t.type === 'code_inline')
    .map((t) => t.content)
    .join('');
}

interface ParsedPage {
  page: DocsManifestPage;
  tokens: Token[];
  headings: DocsHeading[];
  index: { text: string; sections: DocsIndexSection[] };
}

function parsePage(page: DocsManifestPage, source: string): ParsedPage {
  const tokens = md.parse(source, {});
  const headings: DocsHeading[] = [];
  const used = new Set(RESERVED_IDS);
  const sections: DocsIndexSection[] = [];
  const intro: string[] = [];
  let section: DocsIndexSection | undefined;
  const addText = (text: string): void => {
    if (text.trim() === '') return;
    if (section === undefined) intro.push(text);
    else section.text = section.text === '' ? text : `${section.text} ${text}`;
  };
  tokens.forEach((token, i) => {
    if (token.type === 'heading_open') {
      const text = inlineText(tokens[i + 1]);
      const base = headingAnchor(text);
      let id = base;
      for (let n = 2; used.has(id); n += 1) id = `${base}-${n}`;
      used.add(id);
      token.attrSet('id', id);
      const level = Number(token.tag.slice(1));
      if (level === 1) token.attrSet('class', 'docs-title');
      headings.push({ level, text, id });
      if (level >= 2) {
        section = { id, heading: text, level, text: '' };
        sections.push(section);
      }
    } else if (token.type === 'inline' && tokens[i - 1]?.type !== 'heading_open') {
      addText(inlineText(token));
    } else if (token.type === 'fence' || token.type === 'code_block') {
      addText(token.content.trim());
    } else if ((token.type === 'th_open' || token.type === 'td_open') && token.attrs !== null) {
      // markdown-it aligns table cells with a style attribute, which the CSP forbids (interface 1.7).
      const align = /text-align:(left|right|center)/.exec(token.attrGet('style') ?? '')?.[1];
      token.attrs = token.attrs.filter(([name]) => name !== 'style');
      if (align !== undefined) token.attrJoin('class', `align-${align}`);
    }
  });
  const h1 = headings.filter((h) => h.level === 1).length;
  if (h1 !== 1) throw new Error(`${docPath(page.file)} must have exactly one first-level heading, found ${h1}`);
  return { page, tokens, headings, index: { text: intro.join(' '), sections } };
}

/** Resolves and checks every link of a page, rewriting `.md` links to `/docs/<slug>` (interface 17.10). */
function resolveLinks(parsed: ParsedPage, bySlug: Map<string, ParsedPage>, byFile: Map<string, ParsedPage>): void {
  const where = `${docPath(parsed.page.file)} (page ${parsed.page.slug})`;
  const walk = (tokens: Token[]): void => {
    for (const token of tokens) {
      if (token.children !== null) walk(token.children);
      if (token.type === 'image') throw new Error(`${where} has the image ${token.attrGet('src') ?? ''}; images are not supported`);
      if (token.type !== 'link_open') continue;
      const href = token.attrGet('href') ?? '';
      const hash = href.indexOf('#');
      const path = hash === -1 ? href : href.slice(0, hash);
      const anchor = hash === -1 ? undefined : href.slice(hash + 1);
      let target: ParsedPage | undefined;
      let fixed: string;
      if (path === '') {
        target = parsed;
        fixed = `#${anchor ?? ''}`;
      } else if (path.startsWith('/docs/') || path === '/docs') {
        const slug = path === '/docs' ? undefined : path.slice('/docs/'.length);
        target = slug === undefined ? [...bySlug.values()][0] : bySlug.get(slug);
        if (target === undefined) throw new Error(`${where} links to ${href}, which is not a Docs page`);
        fixed = href;
      } else if (/^(\.\/)?[^/:]+\.md$/.test(path)) {
        target = byFile.get(path.replace(/^\.\//, ''));
        if (target === undefined) throw new Error(`${where} links to ${href}, which is not a Docs page`);
        fixed = `/docs/${target.page.slug}${anchor === undefined ? '' : `#${anchor}`}`;
      } else if (path.startsWith('/') && !path.startsWith('//') && pageEntry(path) !== undefined) {
        if (anchor !== undefined) throw new Error(`${where} links to ${href}; only Docs pages can be linked with an anchor`);
        token.attrSet('href', href);
        continue;
      } else {
        // The Site links only to its own pages (interface 1.8, 20.4).
        throw new Error(`${where} links to ${href}, which is not a page of the Site`);
      }
      if (anchor !== undefined && !target.headings.some((h) => h.id === anchor)) {
        throw new Error(`${where} links to ${href}, but ${target.page.slug} has no heading with the anchor #${anchor}`);
      }
      token.attrSet('href', fixed);
    }
  };
  walk(parsed.tokens);
}

/** Renders every Docs_Page of the Docs_Manifest and its Docs_Index. Pure: all reading goes through `input`. */
export function renderDocs(input: DocsInput): { pages: RenderedDocsPage[]; index: DocsIndex } {
  const manifest = parseManifest(input.manifestText);
  const present = new Set(input.names.filter((n) => n.endsWith('.md')));
  for (const page of manifest) {
    if (!present.has(page.file)) throw new Error(`${MANIFEST_FILE} names ${docPath(page.file)}, which does not exist`);
  }
  const listed = new Set(manifest.map((p) => p.file));
  for (const name of [...present].sort()) {
    if (!listed.has(name)) throw new Error(`${docPath(name)} is not listed in ${MANIFEST_FILE}`);
  }
  const parsed = manifest.map((page) => parsePage(page, input.read(page.file)));
  const bySlug = new Map(parsed.map((p) => [p.page.slug, p]));
  const byFile = new Map(parsed.map((p) => [p.page.file, p]));
  for (const p of parsed) resolveLinks(p, bySlug, byFile);
  return {
    pages: parsed.map((p) => ({ ...p.page, body: md.renderer.render(p.tokens, md.options, {}), headings: p.headings })),
    index: {
      pages: parsed.map((p) => ({ slug: p.page.slug, title: p.page.title, text: p.index.text, sections: p.index.sections })),
    },
  };
}

const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function sidebarHtml(pages: readonly RenderedDocsPage[], current: RenderedDocsPage): string {
  const groups: { name: string; pages: RenderedDocsPage[] }[] = [];
  for (const page of pages) {
    const last = groups[groups.length - 1];
    if (last !== undefined && last.name === page.group) last.pages.push(page);
    else groups.push({ name: page.group, pages: [page] });
  }
  const parts = groups.map((group) => {
    const links = group.pages
      .map((p) => {
        const mark = p.slug === current.slug ? ' aria-current="page"' : '';
        return `<li><a class="docs-sidebar__link" href="/docs/${p.slug}"${mark}>${escapeHtml(p.title)}</a></li>`;
      })
      .join('');
    return `<div class="docs-sidebar__group"><p class="docs-sidebar__label">${escapeHtml(group.name)}</p><ul class="docs-sidebar__list">${links}</ul></div>`;
  });
  return `<nav class="docs-sidebar" aria-label="Docs pages">${parts.join('')}</nav>`;
}

function tocHtml(page: RenderedDocsPage): string {
  const items = page.headings
    .filter((h) => h.level === 2)
    .map((h) => `<li><a class="docs-toc__link" href="#${h.id}">${escapeHtml(h.text)}</a></li>`)
    .join('');
  if (items === '') return '';
  return `<aside class="docs-toc" aria-label="On this page"><p class="docs-toc__label">On this page</p><ul class="docs-toc__list">${items}</ul></aside>`;
}

/** The markup that replaces the template's fallback content for one Docs_Page. */
export function docsPageMarkup(pages: readonly RenderedDocsPage[], page: RenderedDocsPage): string {
  const next = pages[pages.findIndex((p) => p.slug === page.slug) + 1];
  const nextLink =
    next === undefined
      ? ''
      : `<p class="docs-next"><a class="docs-next__link" href="/docs/${next.slug}">${escapeHtml(next.title)} →</a></p>`;
  return [
    '<div class="docs-layout">',
    sidebarHtml(pages, page),
    `<article class="docs-article"><p class="docs-article__group">${escapeHtml(page.group)}</p>`,
    page.body,
    nextLink,
    '</article>',
    tocHtml(page),
    '</div>',
  ].join('\n');
}

/**
 * One Docs page from the built template: the fallback content, the title and, when `meta` is given, the description
 * and Open Graph tags replaced.
 */
export function docsPageHtml(
  template: string,
  markup: string,
  title: string,
  meta?: Omit<PageMeta, 'title'>,
): string {
  const start = template.indexOf(DOCS_START);
  const end = template.indexOf(DOCS_END);
  if (start === -1 || end < start || template.indexOf(DOCS_START, start + 1) !== -1) {
    throw new Error(`the built docs/index.html must hold ${DOCS_START} … ${DOCS_END} once`);
  }
  const withBody = template.slice(0, start) + markup + template.slice(end + DOCS_END.length);
  if (!/<title>[^<]*<\/title>/.test(withBody)) throw new Error('the built docs/index.html has no <title>');
  const titled = withBody.replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(title)}</title>`);
  return meta === undefined ? titled : withMeta(titled, { ...meta, title });
}

/** Reads a Docs_Folder file, failing when its real path lies outside the Docs_Folder (interface 19.3). */
function readContained(root: string, name: string): string {
  const folder = realpathSync(join(root, DOCS_FOLDER));
  const real = realpathSync(join(folder, name));
  const rel = relative(folder, real);
  if (rel.startsWith('..') || rel.includes(sep) || !statSync(real).isFile()) {
    throw new Error(`${docPath(name)} resolves outside ${DOCS_FOLDER}`);
  }
  return readFileSync(real, 'utf8');
}

/**
 * Writes `docs/<slug>.html` for every Docs_Page, `docs/index.html` as the first page (interface 17.1) and the
 * Docs_Index, into Site_Assets that Vite has built. Reads only the Docs_Folder and the built template.
 */
export function writeDocs(outDir: string = DEFAULT_OUT_DIR, root: string = REPO_ROOT): RenderedDocsPage[] {
  const folder = join(root, DOCS_FOLDER);
  const { pages, index } = renderDocs({
    manifestText: readContained(root, 'manifest.json'),
    names: readdirSync(folder),
    read: (name) => readContained(root, name),
  });
  const templatePath = join(outDir, 'docs', 'index.html');
  const template = readFileSync(templatePath, 'utf8');
  mkdirSync(join(outDir, 'docs'), { recursive: true });
  const intro = new Map(index.pages.map((p) => [p.slug, p.text]));
  for (const page of pages) {
    // A page's description is its opening text, or its title when it has none.
    const description = shortDescription(intro.get(page.slug) || `${page.title}: part of the SpecHunter guide.`);
    const meta = { path: `/docs/${page.slug}`, description };
    const html = docsPageHtml(template, docsPageMarkup(pages, page), `${page.title} · Docs · SpecHunter`, meta);
    writeFileSync(join(outDir, 'docs', `${page.slug}.html`), html);
  }
  const first = pages[0]!;
  writeFileSync(templatePath, docsPageHtml(template, docsPageMarkup(pages, first), 'Docs · SpecHunter', PAGE_META.docs));
  writeFileSync(join(outDir, DOCS_INDEX_FILE), `${JSON.stringify(index)}\n`);
  return pages;
}

export function main(): void {
  const pages = writeDocs();
  process.stdout.write(`site docs: wrote ${pages.length} pages and ${DOCS_INDEX_FILE}\n`);
}
