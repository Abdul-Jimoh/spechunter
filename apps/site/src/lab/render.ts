/**
 * Render functions of The Lab. Each builds DOM from one part of a Lab_Snapshot or of the requirement lists.
 * The only Telemetry_Value here is a Measurement_Headline that fell back to a Violation's reason; it goes through
 * `setText` inside a group described by the Untrusted_Label. Spec text, Fault_Map titles, span names from the
 * binding file, the hunt server's event sentences and computed figures are the Site's own data and are written
 * with `textContent`.
 */
import { requirementRef } from '../render/fault-switch.js';
import { setText, untrustedLabel } from '../render/text.js';
import { formatMeasurement, latestValue, renderSeriesChart, thresholdLabel } from './chart.js';
import {
  violationIdSegment,
  type CheckState,
  type LabCheck,
  type LabSnapshot,
  type RequirementLists,
  type RequirementRef,
  type SiteEventView,
} from './snapshot.js';

export const DOCS_WATCHABLE = '/docs/writing-watchable-requirements';
export const DOCS_SEND_TRACES = '/docs/send-traces';
export const CARDS_CAPTION_ID = 'lab-cards-caption';
export const EVENTS_CAPTION_ID = 'lab-events-caption';
export const VEIL_BODY_ID = 'lab-veil-body';
export const SWITCHES_OFF_TEXT = 'The fault switches are off on this server.';
/** Numbered by the list itself, so the loading state shows no figure (interface 4.10). */
export const STEPS = ['Pick a requirement', 'Break it with its switch', 'Watch SpecHunter catch it and open the autopsy'];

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

function setTextIf(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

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

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** An event's time: HH:MM:SS on the same local day as `now`, else "3 Dec 14:02:11". */
export function formatEventTime(at: number, now: number): string {
  const d = new Date(at);
  const today = new Date(now);
  const sameDay =
    d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate();
  return sameDay ? formatClock(at) : `${d.getDate()} ${MONTHS[d.getMonth()]} ${formatClock(at)}`;
}

/** Whole seconds, at least 0. */
function wholeSeconds(ms: number): number {
  return Math.max(0, Math.round(ms / 1000));
}

/**
 * "Card payments are", "Product page speed is": a plain title ending in a plural noun takes "are". A Check_Title
 * with a figure in it ("GET /products/:id within 2 seconds") names one check, so it takes "is".
 */
export function isAre(title: string): 'is' | 'are' {
  return !/\d/.test(title) && /[^s]s$/i.test(title.trim()) ? 'are' : 'is';
}

function joinTitles(titles: readonly string[]): string {
  if (titles.length <= 1) return titles[0] ?? '';
  return `${titles.slice(0, -1).join(', ')} and ${titles[titles.length - 1]}`;
}

function subject(checks: readonly LabCheck[]): string {
  const titles = checks.map((c) => c.title);
  return `${joinTitles(titles)} ${titles.length === 1 ? isAre(titles[0]!) : 'are'}`;
}

/** Broken first, then breaking, then recovering: the order the status line tells them in. */
const WORST_FIRST: readonly CheckState[] = ['broken', 'breaking', 'recovering'];

/**
 * The status line at the top of The Lab: the worst state first, then any other trouble in a short sentence.
 * Each part is built from Fault_Map titles and Lab_Snapshot numbers.
 */
export function statusLine(snapshot: LabSnapshot | undefined): string {
  if (snapshot === undefined || snapshot.checks.length === 0) return 'Waiting for evidence…';
  const by = (state: CheckState): LabCheck[] => snapshot.checks.filter((c) => c.state === state);
  const levels = WORST_FIRST.map((state) => ({ state, checks: by(state) })).filter((l) => l.checks.length > 0);
  if (levels.length > 0) {
    const [worst, ...rest] = levels;
    const parts: string[] = [`${subject(worst!.checks)} ${worst!.state}.`];
    const only = worst!.checks.length === 1 ? worst!.checks[0]! : undefined;
    if (worst!.state === 'broken' && only?.caughtAfterMs != null) {
      parts.push(`SpecHunter caught it ${wholeSeconds(only.caughtAfterMs)} s after the fault went on.`);
    }
    if (worst!.state === 'breaking') parts.push('Waiting for evidence…');
    for (const level of rest) parts.push(`${subject(level.checks)} ${level.state} too.`);
    return parts.join(' ');
  }
  const { healthy, watched } = snapshot.summary;
  const noun = watched === 1 ? 'requirement' : 'requirements';
  if (healthy === watched) return watched === 1 ? 'The 1 watched requirement is healthy.' : `All ${watched} watched ${noun} are healthy.`;
  if (healthy === 0) return 'Waiting for evidence…';
  return `${healthy} of ${watched} watched ${noun} are healthy. Waiting for evidence on the rest.`;
}

/** The sentence announced when a check changes state. */
export function stateSentence(check: LabCheck, from: CheckState): string {
  const s = `${check.title} ${isAre(check.title)}`;
  switch (check.state) {
    case 'broken':
      return check.caughtAfterMs === null
        ? `${s} broken.`
        : `${s} broken. SpecHunter caught it ${wholeSeconds(check.caughtAfterMs)} s after the fault went on.`;
    case 'breaking':
      return `${s} breaking.`;
    case 'recovering':
      return `${s} recovering.`;
    case 'healthy':
      return from === 'broken' || from === 'recovering' || from === 'breaking' ? `${s} healthy again.` : `${s} healthy.`;
    case 'waiting':
      return `${s} waiting for evidence.`;
  }
}

/** "Requirement 6.2 in the shop's spec". */
export function whereLine(check: Pick<LabCheck, 'criterion' | 'specName'>): string {
  return requirementRef(check.specName, check.criterion);
}

const BADGE: Record<CheckState, string> = {
  healthy: 'Healthy',
  breaking: 'Breaking…',
  broken: 'Broken',
  recovering: 'Recovering',
  waiting: 'Waiting',
};

/**
 * The state badge and the muted note beside it. `serverNow` is the hunt server's time as the page estimates it,
 * so the seconds since the fault went on tick between polls.
 */
export function stateBadge(check: LabCheck, serverNow: number): { badge: string; note: string } {
  switch (check.state) {
    case 'healthy':
      return { badge: BADGE.healthy, note: '' };
    case 'breaking': {
      const elapsed = check.faultOnSince === null ? '' : ` ${wholeSeconds(serverNow - check.faultOnSince)} s`;
      const usual = check.medianTimeToOpenMs === null ? '' : `usually caught in ~${wholeSeconds(check.medianTimeToOpenMs)} s`;
      return { badge: `${BADGE.breaking}${elapsed}`, note: usual };
    }
    case 'broken': {
      const note =
        check.caughtAfterMs !== null
          ? `caught ${wholeSeconds(check.caughtAfterMs)} s after the fault went on`
          : check.openedAt !== undefined
            ? `open for ${formatSince(serverNow - check.openedAt)}`
            : '';
      return { badge: BADGE.broken, note };
    }
    case 'recovering':
      return {
        badge: BADGE.recovering,
        note:
          check.threshold.shape === 'latency'
            ? 'closes once calls are back under the limit'
            : `closes after a clean ${formatSince(check.threshold.windowMs)} window`,
      };
    case 'waiting':
      return { badge: BADGE.waiting, note: 'no data yet' };
  }
}

/**
 * The card's latest figure. While an error-rate check has an Open_Violation it is the failure percentage of the
 * headline's window, so the two lines never disagree; otherwise the newest Measurement_Series value.
 */
export function latestLine(check: LabCheck): string {
  const fromHeadline = check.status === 'violated' ? check.windowFailedPercent : undefined;
  const latest = fromHeadline ?? latestValue(check.series);
  const limit = thresholdLabel(check.threshold);
  return latest === undefined ? `No measurement yet · ${limit}` : `Latest ${formatMeasurement(check.shape, latest)} · ${limit}`;
}

export interface CardContext {
  /** The hunt server's time as the page estimates it. */
  serverNow: number;
  publicDemo: boolean;
}

export interface CardView {
  el: HTMLElement;
  /** Where the card's fault switch goes, when it has one and Public_Demo is on. */
  switchSlot: HTMLElement;
  update(check: LabCheck, ctx: CardContext): void;
  /** Moves only the ticking seconds of a breaking card. */
  tick(serverNow: number): void;
}

function chartKey(check: LabCheck): string {
  return JSON.stringify([check.series, check.status, check.threshold, check.title]);
}

/**
 * One card per Held_Check. The card keeps its nodes across updates, so a focused switch or link keeps its focus;
 * only the chart is rebuilt, when its data changes.
 */
export function createCheckCard(doc: Document, check: LabCheck, ctx: CardContext): CardView {
  const card = node(doc, 'article', 'check-card');
  card.dataset.checkId = check.checkId;
  const title = node(doc, 'h2', 'check-card__title');
  const where = node(doc, 'p', 'check-card__where');
  const text = node(doc, 'p', 'check-card__text');
  const switchSlot = node(doc, 'div', 'check-card__switch');
  const evidence = node(doc, 'div', 'check-card__evidence');
  evidence.setAttribute('role', 'group');
  evidence.setAttribute('aria-describedby', CARDS_CAPTION_ID);
  const chartSlot = node(doc, 'div', 'check-card__chart');
  const latest = node(doc, 'p', 'check-card__latest');
  const headline = node(doc, 'p', 'check-card__headline telemetry');
  evidence.append(chartSlot, latest, headline);
  const stateRow = node(doc, 'div', 'check-card__state');
  const badge = node(doc, 'span', 'state');
  const note = node(doc, 'span', 'check-card__note');
  const autopsy = node(doc, 'a', 'btn btn--accent check-card__autopsy', 'Open the autopsy');
  stateRow.append(badge, note, autopsy);
  card.append(title, where, text, switchSlot, evidence, stateRow);

  let current = check;
  let drawn = '';
  let switchKey = '';

  function showBadge(serverNow: number): void {
    const { badge: b, note: n } = stateBadge(current, serverNow);
    setTextIf(badge, b);
    setTextIf(note, n);
    note.hidden = n === '';
  }

  function update(next: LabCheck, c: CardContext): void {
    current = next;
    card.className = `check-card check-card--${next.state}`;
    card.dataset.state = next.state;
    card.dataset.status = next.status;
    setTextIf(title, next.title);
    const w = whereLine(next);
    setTextIf(where, w);
    where.hidden = w === '';
    setTextIf(text, next.requirementText);

    const sk = JSON.stringify([next.fault?.name ?? null, c.publicDemo]);
    if (sk !== switchKey) {
      switchKey = sk;
      switchSlot.hidden = next.fault === undefined;
      if (next.fault !== undefined && !c.publicDemo) {
        const off = node(doc, 'p', 'check-card__switch-off', `${SWITCHES_OFF_TEXT} `);
        const link = node(doc, 'a', undefined, 'Break it from For judges');
        link.href = '/judges';
        off.append(link);
        switchSlot.replaceChildren(off);
      } else if (next.fault === undefined || !c.publicDemo) switchSlot.replaceChildren();
    }

    evidence.setAttribute('aria-label', `Live evidence for ${next.title}`);
    const ck = chartKey(next);
    if (ck !== drawn) {
      drawn = ck;
      chartSlot.replaceChildren(renderSeriesChart(doc, next));
    }
    setTextIf(latest, latestLine(next));
    const showHeadline = next.status === 'violated';
    headline.hidden = !showHeadline;
    if (showHeadline) setText(headline, next.headline ?? 'Violation open');
    else if (headline.firstChild !== null) headline.replaceChildren();

    badge.className = `state state--${next.state}`;
    showBadge(c.serverNow);
    const segment = violationIdSegment(next.openViolationId);
    const linked = segment !== undefined && (next.state === 'broken' || next.state === 'recovering');
    autopsy.hidden = !linked;
    if (linked) {
      const href = `/autopsy/${segment}`;
      if (autopsy.getAttribute('href') !== href) autopsy.setAttribute('href', href);
    } else autopsy.removeAttribute('href');
  }

  update(check, ctx);
  function tick(serverNow: number): void {
    if (current.state === 'breaking') showBadge(serverNow);
  }

  return { el: card, switchSlot, update, tick };
}

/** A single card, for callers outside the Lab's poll loop. */
export function renderCheckCard(doc: Document, check: LabCheck, takenAt: number, publicDemo = false): HTMLElement {
  return createCheckCard(doc, check, { serverNow: takenAt, publicDemo }).el;
}

/** The caption above a group of Telemetry_Values, which the groups point at with `aria-describedby`. */
export function telemetryCaption(doc: Document, id: string): HTMLElement {
  const caption = untrustedLabel(doc);
  caption.id = id;
  return caption;
}

/** The three steps under the status line. */
export function renderSteps(doc: Document): HTMLElement {
  const list = node(doc, 'ol', 'lab-steps');
  list.setAttribute('aria-label', 'How to try it');
  for (const step of STEPS) list.append(node(doc, 'li', 'lab-step', step));
  return list;
}

/** The Lab_Counts in the Lab's state words, with zero counts of the rarer kinds left out (interface 4.2, 4.3). */
export function renderCounts(doc: Document, snapshot: LabSnapshot): HTMLElement {
  const { counts, summary } = snapshot;
  const waiting = summary.watched - summary.healthy - summary.breaking - summary.broken - summary.recovering;
  const items: [string, string, number, boolean][] = [
    ['requirements', 'Requirements', counts.requirements, true],
    ['checks', 'Watched', counts.checks, true],
    ['healthy', 'Healthy', summary.healthy, true],
    ['breaking', 'Breaking', summary.breaking, false],
    ['broken', 'Broken', summary.broken, true],
    ['recovering', 'Recovering', summary.recovering, false],
    ['waiting', 'Waiting', waiting, false],
    ['unobservable', "Can't be watched", counts.unobservable, true],
    ['unbound', 'Unbound', counts.unbound, false],
    ['parseErrors', 'Parse errors', counts.parseErrors, false],
    ['compileErrors', 'Compile errors', counts.compileErrors, false],
  ];
  const list = node(doc, 'dl', 'lab-counts');
  for (const [key, label, value, always] of items) {
    if (!always && value === 0) continue;
    const item = node(doc, 'div', `lab-count lab-count--${key}`);
    item.dataset.count = key;
    item.append(node(doc, 'dt', 'lab-count__label', label), node(doc, 'dd', 'lab-count__value', String(value)));
    list.append(item);
  }
  return list;
}

/** The Events_Feed, newest first as the snapshot holds it (interface 6.1), in the hunt server's own words. */
export function renderEvents(doc: Document, events: readonly SiteEventView[], now: number): HTMLElement {
  const section = node(doc, 'section', 'lab-events');
  section.setAttribute('aria-labelledby', 'lab-events-title');
  const title = node(doc, 'h2', 'lab-section-title', 'Events');
  title.id = 'lab-events-title';
  section.append(title, telemetryCaption(doc, EVENTS_CAPTION_ID));
  if (events.length === 0) {
    section.append(node(doc, 'p', 'lab-note', 'No events yet.'));
    return section;
  }
  const list = node(doc, 'ol', 'lab-events__list');
  list.setAttribute('aria-describedby', EVENTS_CAPTION_ID);
  for (const event of events) {
    const item = node(doc, 'li', 'lab-event');
    item.dataset.kind = event.kind;
    const time = node(doc, 'time', 'lab-event__time', formatEventTime(event.at, now));
    time.dateTime = new Date(event.at).toISOString();
    item.append(time, node(doc, 'span', 'lab-event__text', event.text));
    list.append(item);
  }
  section.append(list);
  return section;
}

function requirementRow(doc: Document, ref: RequirementRef, note?: string): HTMLElement {
  const row = node(doc, 'li', 'req-row');
  const id = node(doc, 'span', 'req-row__id');
  id.append(node(doc, 'span', 'req-row__criterion', ref.criterion ?? '–'));
  if (ref.specName !== undefined) id.append(node(doc, 'span', 'req-row__spec', ref.specName));
  const body = node(doc, 'span', 'req-row__body');
  body.append(node(doc, 'span', 'req-row__text', ref.requirementText));
  if (note !== undefined) body.append(node(doc, 'span', 'req-row__note', note));
  row.append(id, body);
  return row;
}

function veilGroup(doc: Document, heading: string, count: number, rows: HTMLElement[]): HTMLElement {
  const group = node(doc, 'section', 'veil-group');
  group.append(node(doc, 'h3', 'veil-group__title', `${heading} (${count})`));
  const list = node(doc, 'ul', 'req-list');
  list.append(...rows);
  group.append(list);
  return group;
}

export const UNBOUND_HEADING = 'No binding names one of its phrases';

export interface Veil {
  el: HTMLElement;
  setExpanded(expanded: boolean): void;
}

/**
 * "Beyond the veil": every requirement SpecHunter cannot watch, collapsed behind a button, grouped by
 * Unobservable_Reason with the unbound requirements in their own group (interface 4.8).
 */
export function renderVeil(doc: Document, lists: RequirementLists, expanded: boolean, onToggle: () => void): Veil {
  const section = node(doc, 'section', 'lab-veil');
  section.setAttribute('aria-labelledby', 'lab-veil-title');
  const title = node(doc, 'h2', 'lab-section-title', 'Beyond the veil');
  title.id = 'lab-veil-title';
  const n = lists.unobservableGroups.reduce((sum, g) => sum + g.count, 0) + lists.unbound.length;
  section.append(title);
  if (n === 0) {
    section.append(node(doc, 'p', 'lab-note', 'Every requirement compiled into a check.'));
    return { el: section, setExpanded: () => undefined };
  }
  const lede = node(doc, 'p', 'lab-veil__lede', `${n} ${n === 1 ? "requirement can't" : "requirements can't"} be watched from traces`);
  const button = node(doc, 'button', 'link-button lab-veil__toggle');
  button.type = 'button';
  button.setAttribute('aria-controls', VEIL_BODY_ID);
  button.addEventListener('click', onToggle);
  const body = node(doc, 'div', 'lab-veil__body');
  body.id = VEIL_BODY_ID;
  for (const g of lists.unobservableGroups) {
    body.append(veilGroup(doc, g.reason, g.count, g.items.map((item) => requirementRow(doc, item))));
  }
  if (lists.unbound.length > 0) {
    const rows = lists.unbound.map((u) => requirementRow(doc, u, `Unbound phrases: ${u.missingBindings.join(', ')}`));
    body.append(veilGroup(doc, UNBOUND_HEADING, lists.unbound.length, rows));
  }
  section.append(lede, button, body);
  function setExpanded(open: boolean): void {
    button.setAttribute('aria-expanded', String(open));
    button.textContent = open ? 'Hide them' : 'Show them';
    body.hidden = !open;
  }
  setExpanded(expanded);
  return { el: section, setExpanded };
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

/** The state pill text of Home's preview cards, which still read the alive, violated or waiting status. */
export function stateLabel(check: LabCheck, takenAt: number): string {
  if (check.status === 'violated') {
    return check.openedAt === undefined ? 'Violated' : `Violated · ${formatSince(takenAt - check.openedAt)}`;
  }
  return check.status === 'alive' ? 'Alive' : 'Waiting';
}
