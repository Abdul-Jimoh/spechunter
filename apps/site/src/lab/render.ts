/**
 * Render functions of The Lab. Each builds DOM from one part of a Lab_Snapshot or of the requirement lists.
 * The only Telemetry_Value here is a Measurement_Headline that fell back to a Violation's reason; it goes through
 * `setText` under the Untrusted_Label. Spec text, span names from the binding file and computed figures are the
 * Site's own data and are written with `textContent`.
 */
import { setText, untrustedLabel } from '../render/text.js';
import { formatMeasurement, latestValue, renderSeriesChart, thresholdLabel } from './chart.js';
import {
  violationIdSegment,
  type LabCheck,
  type LabCounts,
  type LabSnapshot,
  type RequirementLists,
  type SiteEventView,
} from './snapshot.js';

export const DOCS_WATCHABLE = '/docs/writing-watchable-requirements';
export const DOCS_SEND_TRACES = '/docs/send-traces';

export type LabFilter = 'all' | 'violated' | 'alive' | 'unobservable';

function node<K extends keyof HTMLElementTagNameMap>(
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

const SHAPE_LABEL: Record<LabCheck['shape'], string> = {
  latency: 'latency',
  'error-rate': 'error rate',
  sequence: 'sequence',
};

/** "4 min", "35 s", "2 h 3 min": the time since a Violation opened. */
export function formatSince(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  const min = Math.floor(s / 60);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return min % 60 === 0 ? `${h} h` : `${h} h ${min % 60} min`;
}

/** HH:MM:SS in the visitor's time zone. */
export function formatClock(ms: number): string {
  const d = new Date(ms);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
}

export function stateLabel(check: LabCheck, takenAt: number): string {
  if (check.status === 'violated') {
    return check.openedAt === undefined ? 'Violated' : `Violated · ${formatSince(takenAt - check.openedAt)}`;
  }
  return check.status === 'alive' ? 'Alive' : 'Waiting';
}

function metaLine(check: LabCheck): string {
  const spans = check.responseSpanName === undefined ? check.spanName : `${check.spanName} → ${check.responseSpanName}`;
  return [check.criterion, SHAPE_LABEL[check.shape], spans].filter((p) => p !== undefined).join(' · ');
}

function aliveLine(check: LabCheck): string {
  const latest = latestValue(check.series);
  const limit = thresholdLabel(check.threshold);
  if (latest === undefined) return `No measurement in the last 10 minutes · ${limit}`;
  return `Latest ${formatMeasurement(check.shape, latest)} · ${limit}`;
}

/** One card per Held_Check (interface 4.4 to 4.6). */
export function renderCheckCard(doc: Document, check: LabCheck, takenAt: number): HTMLElement {
  const card = node(doc, 'article', `check-card check-card--${check.status}`);
  card.dataset.checkId = check.checkId;
  card.dataset.status = check.status;

  const head = node(doc, 'div', 'check-card__head');
  head.append(node(doc, 'span', 'check-card__meta', metaLine(check)));
  head.append(node(doc, 'span', `state state--${check.status}`, stateLabel(check, takenAt)));
  card.append(head);

  card.append(node(doc, 'h2', 'check-card__title', check.title));
  card.append(node(doc, 'p', 'check-card__text', check.requirementText));

  // The chart and the measurement line are read from received spans.
  card.append(untrustedLabel(doc));
  const evidence = node(doc, 'div', 'check-card__evidence');
  evidence.append(renderSeriesChart(doc, check));

  const foot = node(doc, 'div', 'check-card__foot');
  if (check.status === 'violated') {
    const headline = node(doc, 'span', 'check-card__headline telemetry');
    setText(headline, check.headline ?? 'Violation open');
    foot.append(headline);
    const segment = violationIdSegment(check.openViolationId);
    if (segment !== undefined) {
      const link = node(doc, 'a', 'btn btn--accent', 'Open the autopsy');
      link.href = `/autopsy/${segment}`;
      foot.append(link);
    }
  } else if (check.status === 'alive') {
    foot.append(node(doc, 'span', 'check-card__latest', aliveLine(check)));
  } else {
    foot.append(node(doc, 'span', 'check-card__latest', `Waiting for the first result · ${thresholdLabel(check.threshold)}`));
  }
  evidence.append(foot);
  card.append(evidence);
  return card;
}

const COUNT_LABELS: [keyof LabCounts, string, boolean][] = [
  ['requirements', 'Requirements', true],
  ['checks', 'Checks', true],
  ['alive', 'Alive', true],
  ['violated', 'Violated now', true],
  ['waiting', 'Waiting', true],
  ['unobservable', 'Unobservable', true],
  ['unbound', 'Unbound', false],
  ['parseErrors', 'Parse errors', false],
  ['compileErrors', 'Compile errors', false],
];

/** The Lab_Counts; unbound, parse-error and compile-error counts only when there are any (interface 4.2, 4.3). */
export function renderCounts(doc: Document, counts: LabCounts): HTMLElement {
  const list = node(doc, 'dl', 'lab-counts');
  for (const [key, label, always] of COUNT_LABELS) {
    if (!always && counts[key] === 0) continue;
    const item = node(doc, 'div', `lab-count lab-count--${key}`);
    item.dataset.count = key;
    item.append(node(doc, 'dt', 'lab-count__label', label));
    item.append(node(doc, 'dd', 'lab-count__value', String(counts[key])));
    list.append(item);
  }
  return list;
}

export function filterCounts(snapshot: LabSnapshot): Record<LabFilter, number> {
  return {
    all: snapshot.checks.length,
    violated: snapshot.checks.filter((c) => c.status === 'violated').length,
    alive: snapshot.checks.filter((c) => c.status === 'alive').length,
    unobservable: snapshot.counts.unobservable,
  };
}

const FILTER_LABELS: [LabFilter, string][] = [
  ['all', 'Watched'],
  ['violated', 'Violated'],
  ['alive', 'Alive'],
  ['unobservable', 'Unobservable'],
];

/** The filter buttons, each labelled with its count (interface 4.7). */
export function renderFilters(
  doc: Document,
  counts: Record<LabFilter, number>,
  current: LabFilter,
  onSelect: (filter: LabFilter) => void,
): HTMLElement {
  const group = node(doc, 'div', 'lab-filters');
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', 'Filter');
  for (const [filter] of FILTER_LABELS) {
    const button = node(doc, 'button', 'tab');
    button.type = 'button';
    button.dataset.filter = filter;
    button.addEventListener('click', () => onSelect(filter));
    group.append(button);
  }
  updateFilters(group, counts, current);
  return group;
}

/** Updates the labels and pressed states in place, so a focused filter button keeps its focus across polls. */
export function updateFilters(group: HTMLElement, counts: Record<LabFilter, number>, current: LabFilter): void {
  for (const [filter, label] of FILTER_LABELS) {
    const button = group.querySelector<HTMLButtonElement>(`button[data-filter="${filter}"]`);
    if (button === null) continue;
    const text = `${label} · ${counts[filter]}`;
    if (button.textContent !== text) button.textContent = text;
    button.setAttribute('aria-pressed', String(filter === current));
  }
}

export function showsCard(filter: LabFilter, check: LabCheck): boolean {
  if (filter === 'all') return true;
  if (filter === 'unobservable') return false;
  return check.status === filter;
}

export function eventText(event: SiteEventView): string {
  const on = event.criterion === undefined ? '' : ` on ${event.criterion}`;
  const fault = event.faultName ?? 'unknown';
  switch (event.kind) {
    case 'violation-opened':
      return `Violation ${event.violationId ?? '?'} opened${on}`;
    case 'violation-closed':
      return `Violation ${event.violationId ?? '?'} closed${on}`;
    case 'fault-on':
      return `Fault ${fault} switched on`;
    case 'fault-off':
      return `Fault ${fault} switched off`;
    case 'fault-auto-off':
      return `Fault ${fault} turned itself off`;
    case 'hunt-started': {
      const n = event.checkCount ?? 0;
      const specs = (event.specNames ?? []).join(', ');
      return `Hunt started with ${n} ${n === 1 ? 'check' : 'checks'}${specs === '' ? '' : ` from ${specs}`}`;
    }
  }
}

/** The Events_Feed, newest first as the snapshot holds it (interface 6.1). */
export function renderEvents(doc: Document, events: readonly SiteEventView[]): HTMLElement {
  const aside = node(doc, 'aside', 'lab-events');
  aside.setAttribute('aria-labelledby', 'lab-events-title');
  const title = node(doc, 'h2', 'lab-events__title', 'Events');
  title.id = 'lab-events-title';
  aside.append(title);
  if (events.length === 0) {
    aside.append(node(doc, 'p', 'lab-events__empty', 'No events yet.'));
    return aside;
  }
  const list = node(doc, 'ol', 'lab-events__list');
  for (const event of events) {
    const item = node(doc, 'li', 'lab-event');
    const time = node(doc, 'time', 'lab-event__time', formatClock(event.at));
    time.dateTime = new Date(event.at).toISOString();
    item.append(time, node(doc, 'span', 'lab-event__text', eventText(event)));
    list.append(item);
  }
  aside.append(list);
  return aside;
}

function requirementRow(doc: Document, criterion: string | undefined, specName: string | undefined, text: string, note: string): HTMLElement {
  const row = node(doc, 'li', 'req-row');
  const id = node(doc, 'span', 'req-row__id');
  id.append(node(doc, 'span', 'req-row__criterion', criterion ?? '–'));
  if (specName !== undefined) id.append(node(doc, 'span', 'req-row__spec', specName));
  row.append(id, node(doc, 'span', 'req-row__text', text), node(doc, 'span', 'req-row__note', note));
  return row;
}

export const UNOBSERVABLE_PREVIEW = 5;

/** The unobservable requirements with their Unobservable_Reason (interface 4.8), first few unless `all`. */
export function renderUnobservable(
  doc: Document,
  lists: RequirementLists,
  all: boolean,
  onShowAll: () => void,
): HTMLElement {
  const section = node(doc, 'section', 'lab-veil');
  section.setAttribute('aria-labelledby', 'lab-veil-title');
  const head = node(doc, 'div', 'lab-veil__head');
  const title = node(doc, 'h2', 'lab-section-title', 'Beyond the veil');
  title.id = 'lab-veil-title';
  const n = lists.unobservable.length;
  head.append(title, node(doc, 'p', 'lab-veil__lede', `${n} ${n === 1 ? 'requirement' : 'requirements'} SpecHunter cannot watch, and why`));
  section.append(head);
  if (n === 0) {
    section.append(node(doc, 'p', 'lab-note', 'Every requirement compiled into a check or is listed below as unbound.'));
    return section;
  }
  const list = node(doc, 'ul', 'req-list');
  const shown = all ? lists.unobservable : lists.unobservable.slice(0, UNOBSERVABLE_PREVIEW);
  for (const u of shown) list.append(requirementRow(doc, u.criterion, u.specName, u.requirementText, u.reason));
  section.append(list);
  if (shown.length < n) {
    const more = node(doc, 'button', 'link-button', `Show all ${n} →`);
    more.type = 'button';
    more.addEventListener('click', onShowAll);
    section.append(more);
  }
  return section;
}

/** The unbound requirements with the phrases no binding names (interface 4.8); nothing when there are none. */
export function renderUnbound(doc: Document, lists: RequirementLists): HTMLElement | undefined {
  if (lists.unbound.length === 0) return undefined;
  const section = node(doc, 'section', 'lab-veil lab-veil--unbound');
  section.setAttribute('aria-labelledby', 'lab-unbound-title');
  const title = node(doc, 'h2', 'lab-section-title', 'Unbound');
  title.id = 'lab-unbound-title';
  const head = node(doc, 'div', 'lab-veil__head');
  head.append(title, node(doc, 'p', 'lab-veil__lede', 'Requirements whose phrases the binding file does not name'));
  section.append(head);
  const list = node(doc, 'ul', 'req-list');
  for (const u of lists.unbound) {
    list.append(requirementRow(doc, u.criterion, u.specName, u.requirementText, `Unbound phrases: ${u.missingBindings.join(', ')}`));
  }
  section.append(list);
  return section;
}

/** A statement with a link to a Docs_Page (interface 4.11, 4.12). */
export function renderNotice(doc: Document, kind: 'no-checks' | 'no-traces'): HTMLElement {
  const p = node(doc, 'p', 'lab-notice');
  p.dataset.notice = kind;
  const link = node(doc, 'a');
  if (kind === 'no-checks') {
    p.append(doc.createTextNode('No requirement compiled into a check. '));
    link.href = DOCS_WATCHABLE;
    link.textContent = 'Writing watchable requirements';
  } else {
    p.append(doc.createTextNode('No traces have arrived yet. '));
    link.href = DOCS_SEND_TRACES;
    link.textContent = 'Send traces';
  }
  p.append(link);
  return p;
}
