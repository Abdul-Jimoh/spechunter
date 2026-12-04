/**
 * Render functions of the Autopsy_Index and the Autopsy_Page. Every Telemetry_Value (Measurement_Headline, reason,
 * trace and span ids, span names, statuses and the Rendered_Spec preview) goes through `setText`, each group under
 * the Untrusted_Label. Links are built from Violation_Ids only, and headings hold only the Site's own text.
 */
import { parseReason } from '../../../../src/bugfix/reason.js';
import { thresholdLabel } from '../lab/chart.js';
import { violationIdSegment, type ThresholdView } from '../lab/snapshot.js';
import { setText, untrustedLabel, type TelemetryString } from '../render/text.js';
import { plain, type AreaView, type CheckDetail, type SpanView, type ViolationDetail, type ViolationItem } from './data.js';

export const INDEX_PATH = '/autopsy';
export const JUDGES_PATH = '/judges';
/** Evidence traces shown before the "Show all" button reveals the rest. */
export const TRACE_LIST_INITIAL = 5;

export function node<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = doc.createElement(tag);
  if (className !== undefined) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function telemetry<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className: string,
  value: TelemetryString,
): HTMLElementTagNameMap[K] {
  const el = node(doc, tag, `${className} telemetry`);
  setText(el, value);
  return el;
}

/** "2026-11-20 23:51:35 UTC". */
export function formatUtc(ms: number): string {
  const iso = new Date(ms).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;
}

function timeEl(doc: Document, ms: number): HTMLTimeElement {
  const t = node(doc, 'time', undefined, formatUtc(ms));
  t.dateTime = new Date(ms).toISOString();
  return t;
}

function where(specName: string | undefined, criterion: string | undefined): string {
  return [specName, criterion].filter((p) => p !== undefined).join(' ') || 'unknown requirement';
}

const stateText = (v: ViolationItem): string => (v.closedAt === undefined ? 'Open' : 'Closed');

/** Which window the Measurement_Headline describes (interface 7.5). */
export function windowLabel(v: Pick<ViolationItem, 'headlineWindow' | 'headlineAt'>): string {
  if (v.headlineWindow === 'latest') {
    return v.headlineAt === undefined ? 'Latest window' : `Latest window, evaluated ${formatUtc(v.headlineAt)}`;
  }
  return 'When it opened';
}

/** One row of the Autopsy_Index (interface 7.2): its link comes from the Violation_Id alone. */
export function renderIndexRow(doc: Document, v: ViolationItem): HTMLLIElement {
  const item = node(doc, 'li', 'autopsy-row');
  item.dataset.violationId = String(v.violationId);
  const segment = violationIdSegment(v.violationId);
  const head = segment === undefined ? node(doc, 'span', 'autopsy-row__link') : node(doc, 'a', 'autopsy-row__link');
  if (head instanceof HTMLAnchorElement && segment !== undefined) head.href = `${INDEX_PATH}/${segment}`;
  head.append(
    node(doc, 'span', 'autopsy-row__id', `Violation ${v.violationId}`),
    node(doc, 'span', 'autopsy-row__where', where(v.specName, v.criterion)),
  );
  const state = node(doc, 'span', `state state--${v.closedAt === undefined ? 'violated' : 'closed'}`, stateText(v));
  const times = node(doc, 'span', 'autopsy-row__times');
  times.append('Opened ', timeEl(doc, v.openedAt));
  if (v.closedAt !== undefined) times.append(' · closed ', timeEl(doc, v.closedAt));
  const measure = node(doc, 'span', 'autopsy-row__measure');
  measure.append(node(doc, 'span', 'autopsy-row__window', windowLabel(v)), telemetry(doc, 'span', 'autopsy-row__headline', v.headline));
  item.append(head, state, times, measure);
  return item;
}

/** The empty Autopsy_Index (interface 7.4). */
export function renderIndexEmpty(doc: Document, publicDemo: boolean): HTMLElement {
  const p = node(doc, 'p', 'autopsy-note');
  p.dataset.empty = '';
  p.append('No requirement has been violated yet.');
  if (publicDemo) {
    p.append(' ');
    const link = node(doc, 'a', undefined, 'Break one from the For judges tour');
    link.href = JUDGES_PATH;
    p.append(link, '.');
  }
  return p;
}

export function backLink(doc: Document): HTMLAnchorElement {
  const a = node(doc, 'a', 'autopsy-back', '← Autopsies');
  a.href = INDEX_PATH;
  return a;
}

/** The not-found or load-error state of the Autopsy_Page with its link back (interface 7.11, 7.12). */
export function renderPageProblem(doc: Document, kind: 'not-found' | 'error', detail?: string): HTMLElement {
  const box = node(doc, 'div', 'autopsy-problem');
  box.dataset.problem = kind;
  box.append(
    node(
      doc,
      'p',
      'autopsy-problem__text',
      kind === 'not-found'
        ? 'This violation was not found. The link may be wrong, or the violation is no longer stored.'
        : `This violation could not be loaded${detail === undefined ? '' : ` (${detail})`}. Try again in a moment.`,
    ),
  );
  const back = backLink(doc);
  back.textContent = 'Back to the autopsies';
  box.append(back);
  return box;
}

export interface HeadlineFigure {
  figure: string;
  caption: string;
}

function seconds(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${Number((ms / 1000).toFixed(2))} s`;
}

/**
 * The headline figure beside the threshold (interface 7.6): the failure percentage, the slowest duration or the
 * number of unanswered triggers, read from the reason with `parseReason`. Undefined when the reason was cut, the
 * check is unknown, or the reason is not in the evaluator's format.
 */
export function headlineFigure(reason: TelemetryString, check: CheckDetail): HeadlineFigure | undefined {
  if (typeof reason !== 'string' || check.shape === undefined || check.threshold === undefined) return undefined;
  const parsed = parseReason(reason, check.shape);
  const limit = thresholdLabel(check.threshold as ThresholdView);
  switch (parsed.shape) {
    case 'error-rate':
      return { figure: `${Number(parsed.percentage.toFixed(1))}%`, caption: `of calls failed · ${limit}` };
    case 'latency':
      return { figure: seconds(parsed.slowestMs), caption: `slowest call · ${limit}` };
    case 'sequence':
      return {
        figure: String(parsed.unansweredCount),
        caption: `${parsed.unansweredCount === 1 ? 'trigger' : 'triggers'} unanswered · ${limit}`,
      };
    case 'unknown':
      return undefined;
  }
}

function fact(doc: Document, label: string, value: string | Node): HTMLElement {
  const row = node(doc, 'div', 'autopsy-fact');
  const dd = node(doc, 'dd', 'autopsy-fact__value');
  dd.append(value);
  row.append(node(doc, 'dt', 'autopsy-fact__label', label), dd);
  return row;
}

/** The top of the Autopsy_Page (interface 7.5, 7.6). `h1` is the page's own heading, filled here. */
export function renderAutopsyHero(doc: Document, detail: ViolationDetail, h1: HTMLElement): HTMLElement {
  const { violation: v, check } = detail;
  const hero = node(doc, 'section', 'autopsy-hero');
  hero.setAttribute('aria-labelledby', 'autopsy-title');
  h1.id = 'autopsy-title';
  h1.className = 'autopsy-hero__title';
  h1.textContent = `Violation ${v.violationId} · ${where(check.specName ?? v.specName, check.criterion ?? v.criterion)}`;

  const left = node(doc, 'div', 'autopsy-hero__figure');
  left.append(node(doc, 'span', 'pill', `Autopsy · violation ${v.violationId}`));
  // The figure reads the same window as the headline.
  const figure = headlineFigure(v.latestReason ?? v.reason, check);
  if (figure !== undefined) {
    const fig = node(doc, 'p', 'autopsy-figure');
    fig.dataset.figure = '';
    fig.append(node(doc, 'span', 'autopsy-figure__value', figure.figure), node(doc, 'span', 'autopsy-figure__caption', figure.caption));
    left.append(fig);
  }

  const right = node(doc, 'div', 'autopsy-hero__text');
  right.append(h1);
  right.append(untrustedLabel(doc));
  const window = node(doc, 'p', 'autopsy-hero__window', windowLabel(v));
  window.dataset.headlineWindow = v.headlineWindow ?? 'opened';
  right.append(window);
  right.append(telemetry(doc, 'p', 'autopsy-hero__headline', v.headline));
  const reason = node(doc, 'div', 'autopsy-hero__reason');
  if (v.latestReason !== undefined) {
    reason.append(
      node(doc, 'p', 'autopsy-hero__reason-label', 'Reason in the latest window'),
      telemetry(doc, 'p', 'autopsy-hero__reason-text', v.latestReason),
      node(doc, 'p', 'autopsy-hero__reason-label', 'Reason when it opened'),
      telemetry(doc, 'p', 'autopsy-hero__reason-text', v.reason),
    );
  } else {
    reason.append(node(doc, 'p', 'autopsy-hero__reason-label', 'Reason'), telemetry(doc, 'p', 'autopsy-hero__reason-text', v.reason));
  }
  right.append(reason);
  if (check.requirementText !== undefined) right.append(node(doc, 'p', 'autopsy-hero__requirement mono', check.requirementText));

  const facts = node(doc, 'dl', 'autopsy-facts');
  facts.append(fact(doc, 'Spec', check.specName ?? v.specName ?? 'unknown'));
  facts.append(fact(doc, 'Criterion', check.criterion ?? v.criterion ?? 'unknown'));
  if (check.specPath !== undefined) {
    facts.append(fact(doc, 'Spec path', check.lineNumber === undefined ? check.specPath : `${check.specPath}:${check.lineNumber}`));
  }
  facts.append(fact(doc, 'State', stateText(v)));
  facts.append(fact(doc, 'Opened', timeEl(doc, v.openedAt)));
  if (v.closedAt !== undefined) facts.append(fact(doc, 'Closed', timeEl(doc, v.closedAt)));
  right.append(facts);

  hero.append(left, right);
  return hero;
}

/** Evidence spans grouped by trace id, in the detail's order. */
function spansByTrace(spans: readonly SpanView[]): Map<string, SpanView[]> {
  const out = new Map<string, SpanView[]>();
  for (const s of spans) out.set(plain(s.traceId), [...(out.get(plain(s.traceId)) ?? []), s]);
  return out;
}

/**
 * The evidence trace list (interface 7.7, 7.8): each trace id with its evidence span names and statuses, the
 * counts shown, and the Span_Keys whose spans are no longer stored. Each trace is a button that selects it.
 */
export function renderEvidence(
  doc: Document,
  detail: ViolationDetail,
  onSelect: (index: number) => void,
): HTMLElement {
  const section = node(doc, 'section', 'autopsy-section');
  section.setAttribute('aria-labelledby', 'autopsy-evidence-title');
  const head = node(doc, 'div', 'autopsy-section__head');
  const title = node(doc, 'h2', 'autopsy-section__title', 'Evidence traces');
  title.id = 'autopsy-evidence-title';
  const ids = detail.evidenceTraceIds;
  const traceTotal = Math.max(detail.violation.evidenceTraceCount, ids.length);
  const counts = node(doc, 'p', 'autopsy-section__count');
  counts.dataset.evidenceCount = '';
  const setCounts = (shown: number): void => {
    counts.textContent =
      `${shown} of ${traceTotal} ${traceTotal === 1 ? 'trace' : 'traces'} · ` +
      `${detail.evidenceSpans.length} of ${detail.evidenceSpanTotal} evidence spans listed`;
  };
  setCounts(Math.min(ids.length, TRACE_LIST_INITIAL));
  head.append(title, counts);
  section.append(head);

  if (ids.length === 0) {
    section.append(node(doc, 'p', 'autopsy-note', 'This violation kept no evidence trace.'));
  } else {
    section.append(untrustedLabel(doc));
    const grouped = spansByTrace(detail.evidenceSpans);
    const missing = new Set(detail.missingSpanKeys.map((k) => plain(k.traceId)));
    const list = node(doc, 'ol', 'trace-list');
    const items: HTMLLIElement[] = [];
    ids.forEach((traceId, i) => {
      const item = node(doc, 'li');
      item.hidden = i >= TRACE_LIST_INITIAL;
      const button = node(doc, 'button', 'trace-row');
      button.type = 'button';
      button.dataset.traceIndex = String(i);
      button.setAttribute('aria-pressed', 'false');
      button.append(node(doc, 'span', 'trace-row__n', `trace ${i + 1}`), telemetry(doc, 'span', 'trace-row__id', traceId));
      const own = grouped.get(plain(traceId)) ?? [];
      if (own.length === 0) {
        // The detail lists only the first evidence spans by end time, so a trace can have none of them listed.
        button.append(
          node(
            doc,
            'span',
            'trace-row__note',
            missing.has(plain(traceId))
              ? 'Its evidence spans are no longer stored.'
              : `Its evidence spans are past the first ${detail.evidenceSpans.length} listed; select the row to draw the trace.`,
          ),
        );
      } else {
        const spans = node(doc, 'span', 'trace-row__spans');
        own.forEach((s, j) => {
          if (j > 0) spans.append(', ');
          spans.append(telemetry(doc, 'span', 'trace-row__span', s.spanName), ' · ', telemetry(doc, 'span', 'trace-row__status', s.status));
        });
        button.append(spans);
      }
      button.addEventListener('click', () => onSelect(i));
      item.append(button);
      items.push(item);
      list.append(item);
    });
    section.append(list);
    if (ids.length > TRACE_LIST_INITIAL) {
      const all = node(doc, 'button', 'btn btn--ink autopsy-more', `Show all ${ids.length}`);
      all.type = 'button';
      all.dataset.showAllTraces = '';
      all.addEventListener('click', () => {
        for (const item of items) item.hidden = false;
        setCounts(ids.length);
        all.remove();
        items[TRACE_LIST_INITIAL]?.querySelector('button')?.focus();
      });
      section.append(all);
    }
  }

  if (detail.missingSpanKeys.length > 0) {
    const n = detail.missingSpanKeys.length;
    const missing = node(doc, 'div', 'autopsy-missing');
    missing.dataset.missing = '';
    missing.append(
      node(doc, 'h3', 'autopsy-missing__title', 'Missing evidence spans'),
      node(doc, 'p', 'autopsy-note', `${n} evidence ${n === 1 ? 'span is' : 'spans are'} no longer stored:`),
      untrustedLabel(doc),
    );
    const list = node(doc, 'ul', 'autopsy-missing__list');
    for (const key of detail.missingSpanKeys) {
      const li = node(doc, 'li', 'autopsy-missing__key');
      li.append('trace ', telemetry(doc, 'span', 'autopsy-missing__trace', key.traceId), ' span ', telemetry(doc, 'span', 'autopsy-missing__span', key.spanId));
      list.append(li);
    }
    missing.append(list);
    section.append(missing);
  }
  return section;
}

export const NO_REPO_DIR_SENTENCE = 'The suspected area is unknown because no source directory was configured.';

function termsLine(doc: Document, terms: readonly string[]): HTMLElement {
  const box = node(doc, 'div', 'area-terms');
  box.append(node(doc, 'p', 'area-terms__label', 'Search terms'));
  box.append(node(doc, 'p', 'area-terms__value mono', terms.length === 0 ? 'none' : terms.join(', ')));
  return box;
}

/**
 * The Suspected_Area (interface 7.9, 7.10): the Search_Terms and each matching file with its lines and the term
 * each line matched, or the no-Repo_Dir sentence. Paths and terms come from the repository and the binding file.
 */
export function renderArea(doc: Document, area: AreaView | { kind: 'loading' } | { kind: 'unavailable'; message: string }): HTMLElement {
  const body = node(doc, 'div', 'area');
  body.dataset.area = area.kind;
  switch (area.kind) {
    case 'loading':
      body.append(node(doc, 'p', 'autopsy-note', 'Loading the suspected area…'));
      return body;
    case 'unavailable':
      body.append(node(doc, 'p', 'autopsy-note', area.message));
      return body;
    case 'no-repo-dir':
      body.append(node(doc, 'p', 'autopsy-note', NO_REPO_DIR_SENTENCE), termsLine(doc, area.terms));
      return body;
    case 'searched': {
      body.append(termsLine(doc, area.terms));
      if (area.files.length === 0) {
        body.append(node(doc, 'p', 'autopsy-note', 'The suspected area is unknown: no file in the source directory names a search term.'));
        return body;
      }
      const list = node(doc, 'ul', 'area-list');
      for (const file of area.files) {
        for (const m of file.matches) {
          const li = node(doc, 'li', 'area-row');
          li.append(node(doc, 'span', 'area-row__where mono', `${file.path}:${m.line}`), node(doc, 'span', 'area-row__term', `matches ${m.term}`));
          list.append(li);
        }
      }
      body.append(list);
      if (area.stoppedAtLimit) {
        body.append(node(doc, 'p', 'autopsy-note', 'The search stopped at 10 files with a match, so more files may name the terms.'));
      }
      return body;
    }
  }
}

/** The MCP call that writes the same Bugfix_Spec from Kiro (interface 9.6), with the real Violation_Id. */
export function mcpCall(violationId: number): string {
  return `write_bugfix_spec { "violationId": ${violationId} }`;
}
