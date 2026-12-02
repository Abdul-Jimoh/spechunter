/**
 * The Home page (interface 15): the hero, the key figures, the four how-it-works steps, the live preview of the
 * Held_Checks, the fault switch section, the MCP section and the footer. Build-time figures come from the
 * Site_Facts; live ones from the Lab_Snapshot. A figure without a source value is left out (15.4).
 *
 * The motion of task 11.1 attaches to the `data-motion` attributes set here; nothing moves yet.
 */
import type { SiteFacts } from '../facts/types.js';
import { renderSeriesChart } from '../lab/chart.js';
import { DOCS_WATCHABLE, stateBadge } from '../lab/render.js';
import { LAB_PATH, parseLabSnapshot, violationIdSegment, type LabCheck, type LabSnapshot } from '../lab/snapshot.js';
import { faultLabels, shapeKey, shapeText, startFaultSwitches, type FaultShape, type FaultSwitches } from '../render/fault-switch.js';
import { telemetryText, untrustedLabel } from '../render/text.js';
import type { SiteConfig } from '../shell/config.js';
import { announce } from '../shell/live.js';
import { setSpanIndicator } from '../shell/span-indicator.js';

export const HOME_LAB_POLL_MS = 3000;
const REQUEST_TIMEOUT_MS = 5000;
export const HERO_NAME = 'Your specs keep watching production.';
/** The Held_Check the first two steps prefer (15.5). */
export const PREFERRED_CHECK = { spec: 'demo-shop', criterion: '6.2' } as const;
/** The one fault Home times (15.3). */
export const TIME_TO_RED_FAULT = 'payment-failure';
export const DOCS_MCP = '/docs/mcp-server';
export const SWITCHES_OFF_STATEMENT = 'The public fault switches are off on this server.';
/** A placeholder, not this server's origin: the visitor's app points at its own SpecHunter. */
export const EXPORTER_SETTING = 'OTEL_EXPORTER_OTLP_ENDPOINT=https://your-spechunter-host';
export const INGEST_TOKEN_NOTE =
  'A hosted server needs an ingest token: set SPECHUNTER_INGEST_TOKEN on the server and OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer <token>" in the app.';
export const KIRO_CAPTION = 'In Kiro: Bugfix → Design → Task list';

const SVG_NS = 'http://www.w3.org/2000/svg';

export interface HomeOptions {
  config: SiteConfig;
  facts: SiteFacts;
  fetchFn?: typeof fetch;
  /** Default the browser's clipboard. */
  clipboard?: Pick<Clipboard, 'writeText'>;
}

export interface HomeHandle {
  settled(): Promise<void>;
  stop(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const e = doc.createElement(tag);
  if (className !== undefined) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

function link(doc: Document, href: string, className: string, text: string, outside = false): HTMLAnchorElement {
  const a = el(doc, 'a', className, text);
  a.href = href;
  if (outside) a.rel = 'noopener noreferrer';
  return a;
}

function svg<K extends keyof SVGElementTagNameMap>(doc: Document, tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const node = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

function hidden<T extends Element>(node: T): T {
  node.setAttribute('aria-hidden', 'true');
  return node;
}

function section(doc: Document, className: string, titleId: string): HTMLElement {
  const s = el(doc, 'section', className);
  s.setAttribute('aria-labelledby', titleId);
  return s;
}

function h2(doc: Document, className: string, id: string, text: string): HTMLHeadingElement {
  const h = el(doc, 'h2', className, text);
  h.id = id;
  return h;
}

export function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

/** "30 s", "1.5 s" or "250 ms". */
export function formatWindow(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  return `${Number((ms / 1000).toFixed(2))} s`;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

// ---- Key figures ----

export interface KeyFigure {
  key: 'time-to-red' | 'check-shapes' | 'property-suites' | 'mcp-tools';
  /** The number the count-up of task 11.1 ends on. */
  value: number;
  text: string;
  label: string;
}

/** The key figures that have a source value, in the reference's order (15.2, 15.3, 15.4, 15.11). */
export function keyFigures(facts: SiteFacts, snapshot: LabSnapshot | undefined): KeyFigure[] {
  const out: KeyFigure[] = [];
  const red = snapshot?.timeToOpen.find((t) => t.faultName === TIME_TO_RED_FAULT);
  if (red !== undefined && red.newestSampleCount > 0 && red.newestMedianMs !== undefined) {
    out.push({
      key: 'time-to-red',
      value: Number((red.newestMedianMs / 1000).toFixed(1)),
      text: formatSeconds(red.newestMedianMs),
      label: `Median time from switching on ${TIME_TO_RED_FAULT} to a red requirement, over ${plural(red.newestSampleCount, 'sample', 'samples')} on this server`,
    });
  }
  const shapes = Array.isArray(facts.checkShapes) ? facts.checkShapes : [];
  if (shapes.length > 0) {
    out.push({
      key: 'check-shapes',
      value: shapes.length,
      text: String(shapes.length),
      label: `Check shapes: ${shapes.map((s) => (s === 'latency' || s === 'error-rate' || s === 'sequence' ? shapeText(s) : s)).join(', ')}`,
    });
  }
  if (Number.isSafeInteger(facts.propertySuiteCount) && facts.propertySuiteCount > 0) {
    out.push({
      key: 'property-suites',
      value: facts.propertySuiteCount,
      text: String(facts.propertySuiteCount),
      label: 'property-test suites in the repository',
    });
  }
  const tools = Array.isArray(facts.mcpTools) ? facts.mcpTools : [];
  if (tools.length > 0) {
    out.push({ key: 'mcp-tools', value: tools.length, text: String(tools.length), label: 'MCP tools, so Kiro can ask for itself' });
  }
  return out;
}

export function renderFigures(doc: Document, figures: readonly KeyFigure[]): HTMLElement {
  const list = el(doc, 'dl', 'home-figures__list');
  for (const f of figures) {
    const item = el(doc, 'div', 'home-figure');
    item.dataset.figure = f.key;
    const value = el(doc, 'dd', 'home-figure__value', f.text);
    value.dataset.countUp = String(f.value);
    // The label names the figure, so it comes first for assistive technology; CSS puts the value on top.
    item.append(el(doc, 'dt', 'home-figure__label', f.label), value);
    list.append(item);
  }
  return list;
}

// ---- Steps ----

/** The demo-shop 6.2 Held_Check when it is held, else the first (15.5). */
export function preferredCheck(snapshot: LabSnapshot): LabCheck | undefined {
  return (
    snapshot.checks.find((c) => c.specName === PREFERRED_CHECK.spec && c.criterion === PREFERRED_CHECK.criterion) ??
    snapshot.checks[0]
  );
}

/** "<Spec_Path> · line <n>" with whichever parts the check has. */
export function sourceLine(check: LabCheck): string {
  const parts = [check.specPath ?? check.specName, check.lineNumber === undefined ? undefined : `line ${check.lineNumber}`];
  return parts.filter((p): p is string => p !== undefined).join(' · ');
}

/** The compiled check as label and value rows (15.6). */
export function compiledCheckRows(check: LabCheck): [string, string][] {
  const t = check.threshold;
  switch (t.shape) {
    case 'latency':
      return [
        ['check', 'latency'],
        ['span', check.spanName],
        ['limit', t.text],
      ];
    case 'error-rate':
      return [
        ['check', 'error rate'],
        ['span', check.spanName],
        ['ceiling', `${t.ceilingPercent}% failing`],
        ['window', `${formatWindow(t.windowMs)}, rolling`],
        ['minimum', plural(t.minRequestCount, 'call', 'calls')],
      ];
    case 'sequence': {
      const rows: [string, string][] = [
        ['check', 'sequence'],
        ['trigger', check.spanName],
      ];
      if (check.responseSpanName !== undefined) rows.push(['response', check.responseSpanName]);
      rows.push(['within', formatWindow(t.windowMs)]);
      if (t.correlationAttribute !== undefined) rows.push(['matched by', t.correlationAttribute]);
      return rows;
    }
  }
}

export function compiledCheckText(check: LabCheck): string {
  const rows = compiledCheckRows(check);
  const width = Math.max(...rows.map(([label]) => label.length)) + 2;
  return rows.map(([label, value]) => `${label.padEnd(width)}${value}`).join('\n');
}

/**
 * The part of the fixture's Bugfix_Spec that step four shows: the title, then the first Current Behavior and
 * Expected Behavior clauses under their headings. A spec without them shows its first lines.
 */
export function bugfixExcerpt(text: string): string {
  const lines = text.split('\n');
  const title = lines.find((l) => l.startsWith('# '));
  function first(headingStart: string): string[] {
    const i = lines.findIndex((l) => l.startsWith(headingStart));
    if (i < 0) return [];
    const clause = lines.slice(i + 1).find((l) => /^\d+\.\d+ /.test(l));
    return clause === undefined ? [] : [lines[i]!, clause];
  }
  const current = first('### Current Behavior');
  const expected = first('### Expected Behavior');
  if (title === undefined || current.length === 0 || expected.length === 0) return lines.slice(0, 12).join('\n').trimEnd();
  return [title, '', ...current, '', ...expected].join('\n');
}

interface Step {
  row: HTMLElement;
  panel: HTMLElement;
}

function step(doc: Document, n: number, title: string, text: string, panelClass: string): Step {
  const row = el(doc, 'li', 'home-step');
  row.dataset.step = String(n);
  row.append(hidden(el(doc, 'span', 'home-step__number', `${String(n).padStart(2, '0')}/`)));
  const copy = el(doc, 'div', 'home-step__copy');
  copy.append(el(doc, 'h3', 'home-step__title', title), el(doc, 'p', 'home-step__text', text));
  const panel = el(doc, 'div', `home-step__panel ${panelClass}`);
  row.append(copy, panel);
  return { row, panel };
}

function waitingLine(doc: Document, snapshot: LabSnapshot | undefined): HTMLElement {
  if (snapshot === undefined) return el(doc, 'p', 'home-step__wait', 'Reading the hunted requirements…');
  const p = el(doc, 'p', 'home-step__wait', 'No requirement on this server compiled into a check yet. ');
  p.append(link(doc, DOCS_WATCHABLE, 'home-step__wait-link', 'Writing watchable requirements'));
  return p;
}

/** Step one's panel: the requirement's Spec_Path, line and verbatim text (15.5). */
export function renderRequirementPanel(doc: Document, panel: HTMLElement, snapshot: LabSnapshot | undefined): void {
  const check = snapshot === undefined ? undefined : preferredCheck(snapshot);
  if (check === undefined) {
    panel.replaceChildren(waitingLine(doc, snapshot));
    return;
  }
  panel.replaceChildren(
    el(doc, 'span', 'home-step__source', sourceLine(check)),
    el(doc, 'p', 'home-step__requirement', check.requirementText),
  );
}

/** Step two's panel: the compiled check of the same Held_Check (15.6). */
export function renderCheckPanel(doc: Document, panel: HTMLElement, snapshot: LabSnapshot | undefined): void {
  const check = snapshot === undefined ? undefined : preferredCheck(snapshot);
  if (check === undefined) {
    panel.replaceChildren(waitingLine(doc, snapshot));
    return;
  }
  const pre = el(doc, 'pre', 'home-step__code', compiledCheckText(check));
  pre.setAttribute('aria-label', `Compiled check of criterion ${check.criterion ?? 'unnumbered'}`);
  pre.tabIndex = 0;
  panel.replaceChildren(pre);
}

/** Step three's panel: the exporter setting with a Copy button, and the ingest token note. */
function renderExporterPanel(doc: Document, panel: HTMLElement, clipboard: Pick<Clipboard, 'writeText'> | undefined): void {
  const env = el(doc, 'pre', 'home-step__code', EXPORTER_SETTING);
  env.tabIndex = 0;
  env.setAttribute('aria-label', 'Exporter setting that sends traces to your SpecHunter server');
  const copy = el(doc, 'button', 'btn btn--light home-step__copy-button', 'Copy');
  copy.type = 'button';
  copy.addEventListener('click', () => {
    const copied = clipboard === undefined ? Promise.reject(new Error('no clipboard')) : clipboard.writeText(EXPORTER_SETTING);
    void copied.then(
      () => announce(doc, 'Copied'),
      () => {
        // Focus first: moving focus afterwards can collapse the selection.
        env.focus();
        const range = doc.createRange();
        range.selectNodeContents(env);
        const selection = doc.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        announce(doc, 'Copying failed. The setting is selected; copy it with Ctrl+C or Cmd+C.');
      },
    );
  });
  panel.append(env, copy, el(doc, 'p', 'home-step__note', INGEST_TOKEN_NOTE));
}

// ---- Hero ----

function heroPills(doc: Document): HTMLElement {
  const pills = hidden(el(doc, 'span', 'home-hero__pills'));
  const row = el(doc, 'span', 'home-hero__pill-row');
  row.append(el(doc, 'span', 'pill', 'OpenTelemetry'), el(doc, 'span', 'pill', 'Kiro'));
  pills.append(el(doc, 'span', 'pill', 'EARS'), row);
  return pills;
}

interface HeroCard {
  card: HTMLElement;
  label: HTMLElement;
}

function heroCard(doc: Document): HeroCard {
  const card = hidden(el(doc, 'span', 'home-hero__card'));
  const head = el(doc, 'span', 'home-hero__card-head');
  const label = el(doc, 'span', 'home-hero__card-label');
  head.append(label, el(doc, 'span', 'home-hero__card-tag', 'IF IT BREAKS'));
  const drawing = svg(doc, 'svg', { class: 'home-hero__beat', viewBox: '0 0 268 64', focusable: 'false' });
  drawing.append(
    svg(doc, 'line', { class: 'home-hero__beat-limit', x1: 0, y1: 22, x2: 268, y2: 22 }),
    svg(doc, 'path', {
      class: 'home-hero__beat-line',
      'data-motion': 'heartbeat',
      d: 'M0 52 L30 52 L35 46 L39 58 L43 38 L47 52 L92 52 L97 46 L101 58 L105 38 L109 52 L150 52',
    }),
    svg(doc, 'path', { class: 'home-hero__beat-flat', 'data-motion': 'flatline', d: 'M150 52 L164 6 L268 6' }),
  );
  card.append(head, drawing);
  return { card, label };
}

/** The hero heading; pills and the card sit in its lines but are hidden from its accessible name (21.6, 21.9, 21.10). */
export function renderHeroTitle(doc: Document, h1: HTMLHeadingElement): HeroCard {
  const hero = heroCard(doc);
  const line = (...parts: (string | Node)[]): HTMLElement => {
    const span = el(doc, 'span', 'home-hero__line');
    span.append(...parts);
    return span;
  };
  h1.className = 'home-hero__title';
  h1.id = 'home-title';
  h1.replaceChildren(
    line('Your specs ', heroPills(doc)),
    line('keep ', hero.card, ' watching'),
    line(' production.'),
  );
  return hero;
}

// ---- Preview ----

const SHAPE_SHORT: Record<LabCheck['shape'], string> = { latency: 'latency', 'error-rate': 'error rate', sequence: 'sequence' };

function previewCard(doc: Document, check: LabCheck, takenAt: number): HTMLElement {
  const card = el(doc, 'article', `home-card home-card--${check.status}`);
  card.dataset.checkId = check.checkId;
  card.dataset.status = check.status;
  const head = el(doc, 'div', 'home-card__head');
  const meta = [check.criterion, SHAPE_SHORT[check.shape]].filter((p): p is string => p !== undefined).join(' · ');
  head.append(el(doc, 'span', 'home-card__meta', meta), el(doc, 'span', `state state--${check.state}`, stateBadge(check, takenAt).badge));
  card.append(head, el(doc, 'h3', 'home-card__title', check.title), renderSeriesChart(doc, check));
  if (check.status === 'violated') {
    card.append(telemetryText(doc, 'p', check.headline ?? 'Violation open'));
    card.lastElementChild!.classList.add('home-card__headline');
    const segment = violationIdSegment(check.openViolationId);
    if (segment !== undefined) card.append(link(doc, `/autopsy/${segment}`, 'home-card__link', 'Open the autopsy'));
  }
  return card;
}

/** The Held_Checks of the Lab_Snapshot with their real states (15.8). */
export function renderPreview(doc: Document, snapshot: LabSnapshot | undefined): HTMLElement {
  const box = el(doc, 'div', 'home-preview__board');
  if (snapshot === undefined) {
    box.append(el(doc, 'p', 'home-preview__note', 'Reading the hunted requirements…'));
    return box;
  }
  if (snapshot.checks.length === 0) {
    const p = el(doc, 'p', 'home-preview__note', 'No requirement on this server compiled into a check yet. ');
    p.append(link(doc, DOCS_WATCHABLE, 'home-preview__note-link', 'Writing watchable requirements'));
    box.append(p);
    return box;
  }
  // The charts and any headline are read from received spans.
  box.append(untrustedLabel(doc));
  const grid = el(doc, 'div', 'home-preview__grid');
  for (const check of snapshot.checks) grid.append(previewCard(doc, check, snapshot.takenAt));
  box.append(grid);
  return box;
}

// ---- MCP and footer ----

export function firstSentence(text: string): string {
  const m = /^.*?\.(?=\s|$)/s.exec(text.trim());
  return m === null ? text.trim() : m[0];
}

/** One short line per known tool, as in the Design_Reference; the names still come from the MCP_Tool_List. */
export const MCP_TOOL_LINES: Readonly<Record<string, string>> = {
  list_checks: 'Every compiled check',
  list_violations: 'Open and closed, paged',
  get_violation: 'Reason and evidence',
  get_trace: 'The spans behind it',
  write_bugfix_spec: 'A Kiro bugfix spec, on disk',
};
const TOOL_LINE_MAX = 48;

/** The short line of a tool, or for an unknown tool the first sentence of its description, cut short. */
export function toolLine(name: string, description: string): string {
  const known = Object.hasOwn(MCP_TOOL_LINES, name) ? MCP_TOOL_LINES[name] : undefined;
  if (known !== undefined) return known;
  const sentence = firstSentence(description);
  return sentence.length <= TOOL_LINE_MAX ? sentence : `${sentence.slice(0, TOOL_LINE_MAX - 1).trimEnd()}…`;
}

export function renderMcpList(doc: Document, facts: SiteFacts): HTMLElement {
  const tools = Array.isArray(facts.mcpTools) ? facts.mcpTools : [];
  if (tools.length === 0) return el(doc, 'p', 'home-mcp__empty', 'No MCP tool found in the built MCP server.');
  const list = el(doc, 'dl', 'home-mcp__list');
  for (const tool of tools) {
    const row = el(doc, 'div', 'home-mcp__row');
    row.append(el(doc, 'dt', 'home-mcp__name', tool.name), el(doc, 'dd', 'home-mcp__desc', toolLine(tool.name, tool.description)));
    list.append(row);
  }
  return list;
}

function brandMark(doc: Document, className: string): SVGSVGElement {
  const mark = svg(doc, 'svg', { class: className, viewBox: '0 0 34 34', focusable: 'false', 'aria-hidden': 'true' });
  mark.append(
    svg(doc, 'rect', { width: 34, height: 34, rx: 5 }),
    svg(doc, 'path', { d: 'M5 18h6l2.5-6 4 12 2.5-8 2 2h7', 'stroke-width': 2.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
  );
  return mark;
}

/** The footer; Site_Links only when set (14.10, 20.3). */
export function renderFooter(doc: Document, config: SiteConfig): HTMLElement {
  const footer = el(doc, 'footer', 'home-footer');
  const inner = el(doc, 'div', 'home-footer__inner');
  const grid = el(doc, 'div', 'home-footer__grid');
  const claim = el(doc, 'div', 'home-footer__claim');
  claim.append(
    el(doc, 'p', 'home-footer__line', 'Keep your promises in production.'),
    el(doc, 'p', 'home-footer__note', 'Built in Kiro for Kiroween 2026 · Frankenstein category'),
  );
  function column(label: string, links: HTMLAnchorElement[]): HTMLElement {
    const nav = el(doc, 'nav', 'home-footer__col');
    nav.setAttribute('aria-label', label);
    nav.append(el(doc, 'span', 'pill', label));
    const ul = el(doc, 'ul', 'home-footer__links');
    for (const a of links) {
      const li = el(doc, 'li');
      li.append(a);
      ul.append(li);
    }
    nav.append(ul);
    return nav;
  }
  const build = [link(doc, '/docs', 'navlink', 'Docs')];
  if (config.githubUrl !== undefined) build.push(link(doc, config.githubUrl, 'navlink', 'GitHub', true));
  if (config.videoUrl !== undefined) build.push(link(doc, config.videoUrl, 'navlink', 'Demo video', true));
  grid.append(
    claim,
    column('Product', [link(doc, '/lab', 'navlink', 'The Lab'), link(doc, '/judges', 'navlink', 'For judges')]),
    column('Build', build),
  );
  const word = hidden(el(doc, 'div', 'home-footer__wordmark'));
  word.dataset.motion = 'wordmark';
  word.append(brandMark(doc, 'home-footer__mark'), el(doc, 'span', 'home-footer__word', 'spechunter'));
  inner.append(grid, word);
  footer.append(inner);
  return footer;
}

// ---- Page ----

export function startHome(doc: Document, options: HomeOptions): HomeHandle {
  const { config, facts } = options;
  const fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
  const main = doc.querySelector<HTMLElement>('main#main');
  const inner = main?.querySelector<HTMLElement>('.site-main__inner') ?? null;
  if (main === null || inner === null) throw new Error('Home needs main#main > .site-main__inner');
  main.classList.add('home-main');
  const h1 = inner.querySelector('h1') ?? doc.createElement('h1');

  // Hero
  const hero = section(doc, 'home-hero', 'home-title');
  const heroCardParts = renderHeroTitle(doc, h1);
  const actions = el(doc, 'div', 'home-hero__actions');
  actions.append(link(doc, '/judges', 'btn btn--ink btn--lg', 'Break the demo shop'), link(doc, '/docs', 'btn btn--line btn--lg', 'Read the docs'));
  hero.append(
    h1,
    el(
      doc,
      'p',
      'home-hero__lede',
      "SpecHunter turns the requirements you wrote in Kiro into live checks on your app's traces. When production breaks one, it shows the evidence and writes the Kiro bugfix spec.",
    ),
    actions,
  );

  // Key figures
  const figures = el(doc, 'section', 'home-figures');
  figures.setAttribute('aria-label', 'Key figures');

  // How it works
  const how = section(doc, 'home-how', 'home-how-title');
  how.dataset.motion = 'pin-steps';
  const howHead = el(doc, 'div', 'home-section-head');
  howHead.append(h2(doc, 'home-how__title', 'home-how-title', 'Stitched from parts that never met.'), el(doc, 'span', 'pill', 'How it works'));
  const steps = el(doc, 'ol', 'home-steps');
  const one = step(
    doc,
    1,
    'Write it once, in Kiro',
    'Your requirements stay in EARS, the syntax born in aerospace that Kiro already uses. Nothing new to learn.',
    'home-step__panel--card',
  );
  const two = step(
    doc,
    2,
    'SpecHunter compiles a check',
    'Each observable requirement becomes a check over spans. The ones it cannot watch are listed with the reason, never hidden.',
    'home-step__panel--card',
  );
  const three = step(
    doc,
    3,
    'Your app sends its traces',
    'Any app with OpenTelemetry connects with one environment variable. No SDK of ours, no code change.',
    'home-step__panel--dark',
  );
  const four = step(
    doc,
    4,
    'It breaks. Kiro gets the fix spec.',
    'A violation keeps the traces behind it and writes a Kiro bugfix spec you open straight into design and tasks.',
    'home-step__panel--spec',
  );
  renderExporterPanel(doc, three.panel, options.clipboard ?? doc.defaultView?.navigator.clipboard);
  const excerpt = el(doc, 'pre', 'home-spec__excerpt', bugfixExcerpt(facts.bugfixExample.excerpt));
  excerpt.tabIndex = 0;
  excerpt.setAttribute('aria-label', 'Excerpt of an example bugfix spec');
  four.panel.append(
    el(doc, 'p', 'home-spec__caption', KIRO_CAPTION),
    el(doc, 'p', 'home-spec__source', `Example rendered by the bugfix-spec writer from the test fixture ${facts.bugfixExample.source}`),
    excerpt,
  );
  steps.append(one.row, two.row, three.row, four.row);
  how.append(howHead, steps);

  // Live preview
  const preview = section(doc, 'home-preview', 'home-preview-title');
  const previewHead = el(doc, 'div', 'home-section-head');
  previewHead.append(
    h2(doc, 'home-preview__title', 'home-preview-title', 'Every requirement, alive or not.'),
    link(doc, '/lab', 'btn btn--ink btn--lg', 'Open the Lab'),
  );
  const previewSlot = el(doc, 'div', 'home-preview__slot');
  preview.append(previewHead, previewSlot);

  // Fault switches
  const breakIt = section(doc, 'home-break', 'home-break-title');
  const breakHead = el(doc, 'div', 'home-break__head');
  breakHead.append(
    el(doc, 'span', 'pill pill--light', 'Try it now'),
    h2(doc, 'home-break__title', 'home-break-title', 'Flip a switch. Watch a requirement die.'),
  );
  const switchSlot = el(doc, 'div', 'home-break__switches');
  if (config.publicDemo) {
    breakHead.append(
      el(
        doc,
        'p',
        'home-break__lede',
        'This server hunts a demo shop with live traffic. Turn on a fault and the requirement it breaks goes red on The Lab. Each fault turns itself off after 2 minutes.',
      ),
    );
    breakIt.append(breakHead, switchSlot, link(doc, '/judges', 'btn btn--light btn--lg', 'Take the tour for judges'));
  } else {
    breakHead.append(
      el(doc, 'p', 'home-break__lede', `${SWITCHES_OFF_STATEMENT} The For judges page shows how to break the demo shop on your own machine.`),
    );
    breakIt.append(breakHead, link(doc, '/judges', 'btn btn--light btn--lg', 'Break it from For judges'));
  }

  // MCP
  const mcp = section(doc, 'home-mcp', 'home-mcp-title');
  const mcpCopy = el(doc, 'div', 'home-mcp__copy');
  mcpCopy.append(
    el(doc, 'span', 'pill', 'For developers'),
    h2(doc, 'home-mcp__title', 'home-mcp-title', 'Ask from inside Kiro.'),
    el(
      doc,
      'p',
      'home-mcp__text',
      'The MCP server lets Kiro list checks, read violations and traces, and write the bugfix spec without leaving the editor.',
    ),
    link(doc, DOCS_MCP, 'home-mcp__link', 'Set up the MCP server →'),
  );
  mcp.append(mcpCopy, renderMcpList(doc, facts));

  inner.replaceChildren(hero, figures, how, preview, breakIt, mcp);
  main.after(renderFooter(doc, config));

  let figuresKey = '';
  let stepsKey = '';
  let previewKey = '';

  function render(snapshot: LabSnapshot | undefined): void {
    const figs = keyFigures(facts, snapshot);
    const fKey = JSON.stringify(figs);
    if (fKey !== figuresKey) {
      figuresKey = fKey;
      figures.hidden = figs.length === 0;
      figures.replaceChildren(renderFigures(doc, figs));
    }
    const chosen = snapshot === undefined ? undefined : preferredCheck(snapshot);
    const sKey = snapshot === undefined ? '' : JSON.stringify(chosen === undefined ? null : { ...chosen, series: [], status: '' });
    if (snapshot === undefined || sKey !== stepsKey) {
      stepsKey = sKey;
      renderRequirementPanel(doc, one.panel, snapshot);
      renderCheckPanel(doc, two.panel, snapshot);
      heroCardParts.label.textContent =
        chosen === undefined ? '' : [chosen.criterion, chosen.spanName].filter((p) => p !== undefined).join(' · ');
    }
    const pKey = snapshot === undefined ? '' : JSON.stringify([snapshot.checks, Math.floor(snapshot.takenAt / 60000)]);
    if (snapshot === undefined || pKey !== previewKey) {
      previewKey = pKey;
      previewSlot.replaceChildren(renderPreview(doc, snapshot));
    }
  }
  render(undefined);

  let switches: FaultSwitches | undefined;
  if (config.publicDemo) switches = startFaultSwitches(doc, switchSlot, { fetchFn });

  function accept(snapshot: LabSnapshot): void {
    render(snapshot);
    setSpanIndicator(doc, snapshot.spanIndicator.receiving);
    if (switches !== undefined) {
      const shapes = new Map<string, FaultShape>();
      for (const c of snapshot.checks) {
        if (c.specName !== undefined && c.criterion !== undefined) shapes.set(shapeKey(c.specName, c.criterion), c.shape);
      }
      switches.setShapes(shapes);
      switches.setLabels(faultLabels(snapshot));
    }
  }

  let inFlight: Promise<void> | undefined;
  async function poll(): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetchFn(LAB_PATH, { headers: { Accept: 'application/json' }, signal: controller.signal });
      const snapshot = response.ok ? parseLabSnapshot(await response.json()) : undefined;
      // A failed read keeps what is shown; the next poll tries again.
      if (snapshot !== undefined) accept(snapshot);
    } catch {
      // As above.
    } finally {
      clearTimeout(timer);
    }
  }
  function tick(): void {
    if (inFlight !== undefined) return;
    inFlight = poll().finally(() => {
      inFlight = undefined;
    });
  }
  tick();
  const interval = setInterval(tick, HOME_LAB_POLL_MS);

  return {
    async settled() {
      await Promise.allSettled([inFlight, switches?.settled()]);
    },
    stop() {
      clearInterval(interval);
      switches?.stop();
    },
  };
}
