/**
 * The shared page parts written into every Site_Page at build time: the skip link, the header with its navigation,
 * the Span_Indicator slot and the Site_Links list, and the page's one polite live region (interface 23.6, 23.10).
 * Every string here is fixed; nothing comes from telemetry or the environment.
 */

import { SPAN_LABELS } from '../src/shell/span-indicator.js';

export type PageId = 'home' | 'lab' | 'autopsy' | 'judges' | 'docs';

export const SHELL_MARKER = '<!-- site-shell -->';

const SNAPSHOT_PAGES: ReadonlySet<PageId> = new Set(['home', 'lab', 'judges']);

const NAV: readonly { page: PageId; href: string; label: string }[] = [
  { page: 'lab', href: '/lab', label: 'The Lab' },
  { page: 'autopsy', href: '/autopsy', label: 'Autopsies' },
  { page: 'judges', href: '/judges', label: 'For judges' },
  { page: 'docs', href: '/docs', label: 'Docs' },
];

const MARK =
  '<svg class="brand__mark" width="30" height="30" viewBox="0 0 34 34" aria-hidden="true" focusable="false">' +
  '<rect width="34" height="34" rx="7"></rect>' +
  '<path d="M5 18h6l2.5-6 4 12 2.5-8 2 2h7" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"></path>' +
  '</svg>';

export function shellHtml(current: PageId): string {
  const links = NAV.map(({ page, href, label }) => {
    const currentAttr = page === current ? ' aria-current="page"' : '';
    return `<li><a class="navlink" href="${href}"${currentAttr}>${label}</a></li>`;
  }).join('');
  return [
    '<a class="skip-link" href="#main">Skip to main content</a>',
    '<header class="site-header">',
    '<div class="site-header__inner">',
    `<a class="brand" href="/"${current === 'home' ? ' aria-current="page"' : ''}>${MARK}<span class="brand__name">spechunter</span></a>`,
    // Shown by src/shell/menu.ts; below 768 px it opens and closes the Menu panel.
    '<button class="menu-button" type="button" aria-expanded="false" aria-controls="site-menu" data-menu-button hidden>Menu</button>',
    // Everything after the brand lives in the Menu panel. From 768 px the panel is `display: contents`, so its
    // children lay out in the header row as if the panel were not there.
    '<div class="site-menu" id="site-menu" data-menu-panel data-lenis-prevent>',
    ...(current === 'docs' ? ['<span class="docs-tag">docs</span>'] : []),
    '<nav class="site-nav" id="site-nav" aria-label="Main">',
    `<ul class="site-nav__list" data-site-links>${links}</ul>`,
    // The Lab shows this link to the fault switches when its snapshot says Public_Demo is on. It sits in the
    // navigation so that below 768 px it folds into the Menu with the other links.
    ...(current === 'lab'
      ? ['<a class="btn btn--ink site-nav__fault-link site-menu__cta" href="/judges" data-fault-link hidden>Fault switches</a>']
      : []),
    '</nav>',
    ...(current === 'docs'
      ? [
          '<div class="docs-search" role="search">',
          '<label class="visually-hidden" for="docs-search">Search the docs</label>',
          '<input class="docs-search__input" id="docs-search" type="search" placeholder="Search the docs" autocomplete="off" data-docs-search>',
          '<div class="docs-search__results" data-docs-results hidden></div>',
          '</div>',
        ]
      : []),
    // Only the pages that poll the Lab_Snapshot carry the Span_Indicator; elsewhere it would never be filled.
    ...(SNAPSHOT_PAGES.has(current)
      ? [
          '<p class="span-indicator" data-span-indicator data-state="checking">' +
            '<span class="span-indicator__dot" aria-hidden="true"></span>' +
            `<span class="span-indicator__label" data-span-label>${SPAN_LABELS.checking}</span></p>`,
        ]
      : []),
    ...(current === 'home'
      ? ['<a class="btn btn--panel site-menu__cta" href="/lab">Open the live lab<span class="live-dot" aria-hidden="true"></span></a>']
      : []),
    '</div>',
    '</div>',
    '</header>',
    '<div class="visually-hidden" role="status" aria-live="polite" aria-atomic="true" data-live-region></div>',
  ].join('\n');
}

/** The Site_Page of an HTML entry, from its path relative to the Site_Source root. */
export function pageOfEntry(entryPath: string): PageId {
  const path = entryPath.replace(/^\/+/, '');
  if (path === 'index.html') return 'home';
  if (path === 'lab.html') return 'lab';
  if (path === 'autopsy.html') return 'autopsy';
  if (path === 'judges.html') return 'judges';
  if (path.startsWith('docs/')) return 'docs';
  throw new Error(`no Site_Page for the HTML entry ${entryPath}`);
}

/** Replaces the shell marker of one entry's HTML; an entry without exactly one marker fails the build. */
export function injectShell(html: string, entryPath: string): string {
  const parts = html.split(SHELL_MARKER);
  if (parts.length !== 2) throw new Error(`${entryPath} must hold the marker ${SHELL_MARKER} exactly once`);
  return parts[0] + shellHtml(pageOfEntry(entryPath)) + parts[1];
}
