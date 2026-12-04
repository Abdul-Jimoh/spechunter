/**
 * The description and Open Graph tags of every Site_Page, written into each page's head at build time. Every string
 * is fixed here or comes from `docs/guide/`; nothing comes from telemetry or the environment.
 */
import type { PageId } from './shell.js';

/** The hosted Site; Open Graph needs absolute URLs. */
export const SITE_URL = 'https://spechunter.fly.dev';
/** The share image, copied from the README screenshots into the Site_Assets root, unhashed. */
export const OG_IMAGE_SOURCE = 'docs/images/home.png';
export const OG_IMAGE_FILE = 'og-image.png';
const OG_IMAGE_ALT = 'The SpecHunter home page: requirements from Kiro specs checked live against production traces';
/** Search engines show about this many characters of a description. */
export const DESCRIPTION_LIMIT = 160;

export interface PageMeta {
  title: string;
  description: string;
  /** The page's path on the Site, such as `/lab`. */
  path: string;
}

export const PAGE_META: Readonly<Record<PageId, Omit<PageMeta, 'title'>>> = {
  home: {
    path: '/',
    description:
      'SpecHunter turns the requirements in Kiro specs into live checks over OpenTelemetry traces and writes a Kiro bugfix spec when one breaks.',
  },
  lab: {
    path: '/lab',
    description: 'The Lab: every requirement SpecHunter checks in the demo shop, live, with its latest measurements and events.',
  },
  autopsy: {
    path: '/autopsy',
    description: 'Every requirement violation SpecHunter recorded, with its measurement, its evidence traces and its Kiro bugfix spec.',
  },
  judges: {
    path: '/judges',
    description: 'A short tour of SpecHunter: break a requirement in the demo shop, watch it get caught, and open the autopsy.',
  },
  docs: {
    path: '/docs',
    description: 'The SpecHunter guide: run it, write requirements it can check, send traces, and use the MCP server and Hunt API.',
  },
};

const escapeAttr = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Text cut at a word boundary to at most `limit` characters, with an ellipsis when cut. */
export function shortDescription(text: string, limit: number = DESCRIPTION_LIMIT): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= limit) return flat;
  const cut = flat.slice(0, limit - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > 0 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, '')}…`;
}

const META_START = '<meta name="description"';
const META_END_ATTR = 'property="og:image:alt"';

/** The tags, in a fixed order from `description` to `og:image:alt`, so `withMeta` can find and replace them. */
export function metaTags(meta: PageMeta): string {
  const tag = (attr: 'name' | 'property', key: string, value: string): string =>
    `<meta ${attr}="${key}" content="${escapeAttr(value)}" />`;
  return [
    tag('name', 'description', meta.description),
    tag('property', 'og:type', 'website'),
    tag('property', 'og:site_name', 'SpecHunter'),
    tag('property', 'og:title', meta.title),
    tag('property', 'og:description', meta.description),
    tag('property', 'og:url', `${SITE_URL}${meta.path}`),
    tag('property', 'og:image', `${SITE_URL}/${OG_IMAGE_FILE}`),
    tag('property', 'og:image:alt', OG_IMAGE_ALT),
  ].join('\n    ');
}

/** The page's `<title>` text, unescaped. */
export function titleOf(html: string): string {
  const m = /<title>([^<]*)<\/title>/.exec(html);
  if (m === null) throw new Error('the page has no <title>');
  return m[1]!.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

/** Writes the tags after `<title>`, or replaces the ones already written there. */
export function withMeta(html: string, meta: PageMeta): string {
  const start = html.indexOf(META_START);
  if (start !== -1) {
    const endAttr = html.indexOf(META_END_ATTR, start);
    const end = endAttr === -1 ? -1 : html.indexOf('/>', endAttr);
    if (end === -1) throw new Error('the page head holds a partial set of meta tags');
    return html.slice(0, start) + metaTags(meta) + html.slice(end + 2);
  }
  const at = html.indexOf('</title>');
  if (at === -1) throw new Error('the page has no <title>');
  const after = at + '</title>'.length;
  return `${html.slice(0, after)}\n    ${metaTags(meta)}${html.slice(after)}`;
}
