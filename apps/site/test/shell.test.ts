import { beforeEach, describe, expect, it } from 'vitest';
import { injectShell, pageOfEntry, SHELL_MARKER, shellHtml } from '../build/shell.js';
import { CONFIG_PATH, loadSiteConfig, parseSiteConfig, showSiteLinks } from '../src/shell/config.js';
import { announce } from '../src/shell/live.js';
import { startMenu } from '../src/shell/menu.js';
import { setSpanIndicator } from '../src/shell/span-indicator.js';
import { startShell } from '../src/shell/start.js';

function mountShell(page: Parameters<typeof shellHtml>[0] = 'lab'): void {
  // The test builds the document from the build-time shell markup, as the built pages hold it.
  document.body.replaceChildren();
  const doc = new DOMParser().parseFromString(`<body>${shellHtml(page)}<main id="main"></main></body>`, 'text/html');
  document.body.append(...Array.from(doc.body.childNodes).map((n) => document.importNode(n, true)));
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('shared header', () => {
  beforeEach(() => mountShell('lab'));

  it('has a skip link to the main content, the header and navigation landmarks, and one polite live region', () => {
    const skip = document.querySelector('a.skip-link');
    expect(skip?.getAttribute('href')).toBe('#main');
    expect(document.querySelectorAll('header')).toHaveLength(1);
    expect(document.querySelector('nav')?.getAttribute('aria-label')).toBe('Main');
    const live = document.querySelectorAll('[aria-live]');
    expect(live).toHaveLength(1);
    expect(live[0]?.getAttribute('aria-live')).toBe('polite');
  });

  it('links "Autopsies" to /autopsy and marks the current page', () => {
    const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('nav li a'));
    expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['The Lab', '/lab'],
      ['Autopsies', '/autopsy'],
      ['For judges', '/judges'],
      ['Docs', '/docs'],
    ]);
    expect(links.filter((a) => a.getAttribute('aria-current') === 'page').map((a) => a.textContent)).toEqual(['The Lab']);
  });

  it('puts the Lab-only "Fault switches" link inside the navigation the Menu button folds, hidden until shown', () => {
    const link = document.querySelector<HTMLAnchorElement>('[data-fault-link]');
    expect(link?.closest('#site-nav')).not.toBeNull();
    expect(link?.getAttribute('href')).toBe('/judges');
    expect(link?.hidden).toBe(true);
    for (const page of ['home', 'autopsy', 'judges', 'docs'] as const) {
      mountShell(page);
      expect(document.querySelector('[data-fault-link]')).toBeNull();
    }
  });

  it('shows the Span_Indicator as "Checking…" with a hidden dot, then the snapshot state as text', () => {
    const slot = document.querySelector<HTMLElement>('[data-span-indicator]');
    expect(slot?.hidden).toBe(false);
    expect(slot?.textContent).toBe('Checking…');
    expect(slot?.querySelector('.span-indicator__dot')?.getAttribute('aria-hidden')).toBe('true');
    setSpanIndicator(document, true);
    expect(slot?.textContent).toBe('Receiving traces');
    expect(slot?.dataset.state).toBe('receiving');
    setSpanIndicator(document, false);
    expect(slot?.textContent).toBe('No traces in the last 30 s');
    expect(slot?.dataset.state).toBe('quiet');
  });
  it('leaves the Span_Indicator out of the pages that do not poll the Lab_Snapshot', () => {
    for (const page of ['autopsy', 'docs'] as const) {
      mountShell(page);
      expect(document.querySelector('[data-span-indicator]')).toBeNull();
    }
    for (const page of ['home', 'judges'] as const) {
      mountShell(page);
      expect(document.querySelector('[data-span-indicator]')).not.toBeNull();
    }
  });

  it('announces through the live region', () => {
    announce(document, 'Copied');
    expect(document.querySelector('[data-live-region]')?.textContent).toBe('Copied');
  });
});

describe('Menu button', () => {
  beforeEach(() => mountShell('lab'));
  const button = (): HTMLButtonElement => document.querySelector<HTMLButtonElement>('[data-menu-button]') as HTMLButtonElement;
  const header = (): HTMLElement => document.querySelector<HTMLElement>('.site-header') as HTMLElement;
  it('is a hidden button controlling the navigation until the script starts it', () => {
    expect(button().tagName).toBe('BUTTON');
    expect(button().textContent).toBe('Menu');
    expect(button().getAttribute('aria-controls')).toBe(document.querySelector('nav')?.id);
    expect(button().hidden).toBe(true);
    expect(header().dataset.menu).toBeUndefined();
    startMenu(document);
    expect(button().hidden).toBe(false);
    expect(header().dataset.menu).toBe('closed');
    expect(button().getAttribute('aria-expanded')).toBe('false');
  });
  it('opens on click, closes on Escape with focus back on the button, and closes on a link click', () => {
    startMenu(document);
    button().click();
    expect(header().dataset.menu).toBe('open');
    expect(button().getAttribute('aria-expanded')).toBe('true');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(header().dataset.menu).toBe('closed');
    expect(document.activeElement).toBe(button());
    button().click();
    document.querySelector<HTMLAnchorElement>('nav a')?.addEventListener('click', (e) => e.preventDefault());
    document.querySelector<HTMLAnchorElement>('nav a')?.click();
    expect(button().getAttribute('aria-expanded')).toBe('false');
    button().click();
    button().click();
    expect(header().dataset.menu).toBe('closed');
  });
});
describe('shell injection', () => {
  it('maps each HTML entry to its page and fails without exactly one marker', () => {
    expect(pageOfEntry('index.html')).toBe('home');
    expect(pageOfEntry('docs/index.html')).toBe('docs');
    expect(pageOfEntry('docs/sending-traces.html')).toBe('docs');
    expect(() => pageOfEntry('other.html')).toThrow(/other\.html/);
    expect(injectShell(`a${SHELL_MARKER}b`, 'lab.html')).toContain('aria-current="page">The Lab<');
    expect(() => injectShell('no marker', 'lab.html')).toThrow(/marker/);
    expect(() => injectShell(`${SHELL_MARKER}${SHELL_MARKER}`, 'lab.html')).toThrow(/marker/);
  });
});

describe('Site_Links', () => {
  beforeEach(() => mountShell('home'));

  const siteLinks = (): HTMLAnchorElement[] =>
    Array.from(document.querySelectorAll<HTMLAnchorElement>('nav a')).filter((a) => !a.getAttribute('href')?.startsWith('/'));

  it('shows no outside link when none is set', () => {
    showSiteLinks(document, { publicDemo: false });
    expect(siteLinks()).toEqual([]);
  });

  it('shows each set link in the same tab with rel="noopener noreferrer"', () => {
    showSiteLinks(document, { publicDemo: true, githubUrl: 'https://example.org/repo', videoUrl: 'https://example.org/v' });
    const links = siteLinks();
    expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['GitHub', 'https://example.org/repo'],
      ['Demo video', 'https://example.org/v'],
    ]);
    for (const a of links) {
      expect(a.rel).toBe('noopener noreferrer');
      expect(a.hasAttribute('target')).toBe(false);
    }
  });

  it('drops a link that is not https and treats a malformed body as no config', () => {
    expect(parseSiteConfig({ publicDemo: true, githubUrl: 'http://example.org', videoUrl: 'javascript:alert(1)' })).toEqual({
      publicDemo: true,
    });
    expect(parseSiteConfig(null)).toEqual({ publicDemo: false });
    expect(parseSiteConfig({ publicDemo: 'yes' })).toEqual({ publicDemo: false });
  });

  it('fetches the config from the Site_Views and falls back to no links on failure', async () => {
    const requested: string[] = [];
    const ok: typeof fetch = async (input) => {
      requested.push(String(input));
      return jsonResponse({ publicDemo: true, githubUrl: 'https://example.org/repo' });
    };
    const config = await startShell(document, ok);
    expect(requested).toEqual([CONFIG_PATH]);
    expect(config).toEqual({ publicDemo: true, githubUrl: 'https://example.org/repo' });
    expect(siteLinks().map((a) => a.textContent)).toEqual(['GitHub']);

    expect(await loadSiteConfig(async () => jsonResponse({ error: {} }, 503))).toEqual({ publicDemo: false });
    expect(
      await loadSiteConfig(async () => {
        throw new TypeError('network');
      }),
    ).toEqual({ publicDemo: false });
  });
});
