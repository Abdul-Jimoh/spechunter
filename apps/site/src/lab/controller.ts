/**
 * The Lab's poll loop and page state (interface 4.1, 4.10, 4.13). It polls the Lab_Snapshot every 1500 ms with one
 * request in flight, reads the requirement lists until they arrive, and keeps the last snapshot on screen, marked
 * out of date, when a poll fails. Parts whose data did not change keep their DOM nodes, so focus survives a poll.
 */
import { announce } from '../shell/live.js';
import { setSpanIndicator } from '../shell/span-indicator.js';
import {
  filterCounts,
  formatClock,
  renderCheckCard,
  renderCounts,
  renderEvents,
  renderFilters,
  renderNotice,
  renderUnbound,
  renderUnobservable,
  showsCard,
  stateLabel,
  updateFilters,
  type LabFilter,
} from './render.js';
import {
  LAB_PATH,
  parseLabSnapshot,
  parseRequirementLists,
  REQUIREMENTS_PATH,
  type LabCheck,
  type LabSnapshot,
  type LabStatus,
  type RequirementLists,
} from './snapshot.js';

export const POLL_INTERVAL_MS = 1500;
export const REQUEST_TIMEOUT_MS = 5000;

export interface LabOptions {
  fetchFn?: typeof fetch;
}

export interface LabHandle {
  /** Resolves when the request in flight, if any, has been handled. */
  settled(): Promise<void>;
  stop(): void;
}

interface Parts {
  pill: HTMLElement;
  counts: HTMLElement;
  status: HTMLElement;
  notices: HTMLElement;
  filters: HTMLElement;
  board: HTMLElement;
  empty: HTMLElement;
  lists: HTMLElement;
}

function part(doc: Document, tag: string, className: string): HTMLElement {
  const el = doc.createElement(tag);
  el.className = className;
  return el;
}

/** Builds the page skeleton around the page's one h1 inside `main#main > .site-main__inner`. */
function mount(doc: Document): Parts {
  const inner = doc.querySelector<HTMLElement>('#main .site-main__inner');
  if (inner === null) throw new Error('The Lab needs main#main > .site-main__inner');
  const h1 = inner.querySelector('h1') ?? Object.assign(doc.createElement('h1'), { className: 'page-title', textContent: 'The Lab' });

  const hero = part(doc, 'section', 'lab-hero');
  hero.setAttribute('aria-labelledby', 'lab-title');
  h1.id = 'lab-title';
  const title = part(doc, 'div', 'lab-hero__title');
  const pill = part(doc, 'span', 'pill');
  pill.textContent = 'Connecting';
  title.append(pill, h1);
  const counts = part(doc, 'div', 'lab-hero__counts');
  hero.append(title, counts);

  const status = part(doc, 'div', 'lab-status');
  status.dataset.labStatus = '';
  const notices = part(doc, 'div', 'lab-notices');
  const filters = part(doc, 'div', 'lab-filters-slot');
  const board = part(doc, 'div', 'lab-board');
  const empty = part(doc, 'p', 'lab-note');
  empty.hidden = true;
  const lists = part(doc, 'div', 'lab-lists');
  inner.replaceChildren(hero, status, notices, filters, board, empty, lists);
  return { pill, counts, status, notices, filters, board, empty, lists };
}

const SHOWN: Record<LabStatus, string> = { alive: 'alive', violated: 'violated', waiting: 'waiting' };

function changeMessage(check: LabCheck, from: LabStatus): string {
  const name = check.criterion ?? check.title;
  if (check.status === 'violated') return `${name} is violated`;
  if (from === 'violated') return `${name} is no longer violated; it is ${SHOWN[check.status]}`;
  return `${name} is ${SHOWN[check.status]}`;
}

function sameChildren(parent: HTMLElement, next: readonly Element[]): boolean {
  const current = parent.children;
  return current.length === next.length && next.every((el, i) => current[i] === el);
}

export function startLab(doc: Document = document, options: LabOptions = {}): LabHandle {
  const fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
  const parts = mount(doc);

  let snapshot: LabSnapshot | undefined;
  let lists: RequirementLists | undefined;
  let filter: LabFilter = 'all';
  let showAll = false;
  let failedSince: number | undefined;
  let inFlight: Promise<void> | undefined;
  const statuses = new Map<string, LabStatus>();
  const cards = new Map<string, { key: string; el: HTMLElement }>();
  let events: { key: string; el: HTMLElement } | undefined;
  let countsKey = '';
  let listsKey = '';
  let filterGroup: HTMLElement | undefined;

  function showStatus(): void {
    const { status } = parts;
    if (snapshot === undefined) {
      status.dataset.labStatus = failedSince === undefined ? 'loading' : 'unreachable';
      status.textContent =
        failedSince === undefined ? 'Loading the Lab…' : 'The hunt server did not answer. Retrying every 1.5 s.';
      return;
    }
    if (failedSince !== undefined) {
      status.dataset.labStatus = 'stale';
      status.textContent = `Out of date: this is the Lab as it was at ${formatClock(snapshot.takenAt)}. Retrying every 1.5 s.`;
      return;
    }
    status.dataset.labStatus = 'live';
    status.textContent = '';
  }

  function selectFilter(next: LabFilter): void {
    filter = next;
    if (next === 'unobservable') showAll = true;
    render();
  }

  function renderBoard(snap: LabSnapshot, justViolated: ReadonlySet<string>): void {
    const visible = snap.checks.filter((c) => showsCard(filter, c));
    const ids = new Set(snap.checks.map((c) => c.checkId));
    for (const id of cards.keys()) if (!ids.has(id)) cards.delete(id);
    const cardFor = (check: LabCheck): HTMLElement => {
      const key = JSON.stringify(check) + stateLabel(check, snap.takenAt);
      const cached = cards.get(check.checkId);
      if (cached !== undefined && cached.key === key && !justViolated.has(check.checkId)) return cached.el;
      const el = renderCheckCard(doc, check, snap.takenAt);
      // Hook for the one-time jolt of interface 22.6, added with the motion task.
      if (justViolated.has(check.checkId)) el.dataset.justViolated = 'true';
      cards.set(check.checkId, { key, el });
      return el;
    };
    const eventsKey = JSON.stringify(snap.events);
    if (events?.key !== eventsKey) events = { key: eventsKey, el: renderEvents(doc, snap.events) };

    const violated = visible.filter((c) => c.status === 'violated').map(cardFor);
    const others = visible.filter((c) => c.status !== 'violated').map(cardFor);
    const next = [...violated, events.el, ...others];
    parts.board.classList.toggle('lab-board--calm', violated.length === 0);
    parts.board.hidden = filter === 'unobservable';
    if (!sameChildren(parts.board, next)) parts.board.replaceChildren(...next);

    const noneShown = filter !== 'unobservable' && visible.length === 0 && snap.checks.length > 0;
    parts.empty.hidden = !noneShown;
    parts.empty.textContent = noneShown ? (filter === 'violated' ? 'No check is violated right now.' : 'No check is alive right now.') : '';
  }

  function renderLists(): void {
    const key = JSON.stringify([lists, showAll, filter === 'unobservable']);
    if (key === listsKey) return;
    listsKey = key;
    if (lists === undefined) {
      parts.lists.replaceChildren();
      return;
    }
    const veil = renderUnobservable(doc, lists, showAll, () => {
      showAll = true;
      render();
    });
    const unbound = renderUnbound(doc, lists);
    parts.lists.replaceChildren(...(unbound === undefined ? [veil] : [veil, unbound]));
  }

  function render(justViolated: ReadonlySet<string> = new Set()): void {
    showStatus();
    const snap = snapshot;
    doc.querySelector<HTMLElement>('[data-fault-link]')?.toggleAttribute('hidden', snap?.publicDemo !== true);
    if (snap === undefined) {
      parts.pill.textContent = failedSince === undefined ? 'Connecting' : 'Not connected';
      parts.board.hidden = true;
      parts.filters.hidden = true;
      return;
    }
    const specs = snap.specs.length === 0 ? '' : ` · ${snap.specs.join(', ')} ${snap.specs.length === 1 ? 'spec' : 'specs'}`;
    parts.pill.textContent = `${failedSince === undefined ? 'Live' : 'Out of date'}${specs}`;
    setSpanIndicator(doc, snap.spanIndicator.receiving);

    const ck = JSON.stringify(snap.counts);
    if (ck !== countsKey) {
      countsKey = ck;
      parts.counts.replaceChildren(renderCounts(doc, snap.counts));
    }

    const notices: HTMLElement[] = [];
    if (snap.checks.length === 0) notices.push(renderNotice(doc, 'no-checks'));
    if (snap.spanIndicator.lastSpanAt === undefined) notices.push(renderNotice(doc, 'no-traces'));
    const noticeKey = notices.map((n) => n.dataset.notice).join(',');
    if (parts.notices.dataset.key !== noticeKey) {
      parts.notices.dataset.key = noticeKey;
      parts.notices.replaceChildren(...notices);
    }

    parts.filters.hidden = false;
    const counts = filterCounts(snap);
    if (filterGroup === undefined) {
      filterGroup = renderFilters(doc, counts, filter, selectFilter);
      parts.filters.replaceChildren(filterGroup);
    } else updateFilters(filterGroup, counts, filter);

    renderBoard(snap, justViolated);
    renderLists();
  }

  function accept(next: LabSnapshot): void {
    const messages: string[] = [];
    const justViolated = new Set<string>();
    for (const check of next.checks) {
      const before = statuses.get(check.checkId);
      if (before !== undefined && before !== check.status) {
        messages.push(changeMessage(check, before));
        if (check.status === 'violated') justViolated.add(check.checkId);
      }
      statuses.set(check.checkId, check.status);
    }
    if (failedSince !== undefined && snapshot !== undefined) messages.unshift('The Lab is up to date again.');
    snapshot = next;
    failedSince = undefined;
    render(justViolated);
    if (messages.length > 0) announce(doc, messages.join('. '));
  }

  function fail(): void {
    const first = failedSince === undefined;
    if (first) failedSince = Date.now();
    render();
    if (first) {
      announce(
        doc,
        snapshot === undefined
          ? 'The Lab could not load; retrying.'
          : `The Lab is out of date; showing data from ${formatClock(snapshot.takenAt)} while it retries.`,
      );
    }
  }

  async function getJson(path: string): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetchFn(path, { headers: { Accept: 'application/json' }, signal: controller.signal });
      if (!response.ok) throw new Error(`${path} answered ${response.status}`);
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async function poll(): Promise<void> {
    const wantLists = lists === undefined;
    const [lab, reqs] = await Promise.allSettled([
      getJson(LAB_PATH),
      wantLists ? getJson(REQUIREMENTS_PATH) : Promise.resolve(undefined),
    ]);
    if (wantLists && reqs.status === 'fulfilled') lists = parseRequirementLists(reqs.value);
    const next = lab.status === 'fulfilled' ? parseLabSnapshot(lab.value) : undefined;
    if (next === undefined) fail();
    else accept(next);
  }

  function tick(): void {
    if (inFlight !== undefined) return;
    inFlight = poll()
      .catch(() => fail())
      .finally(() => {
        inFlight = undefined;
      });
  }

  render();
  tick();
  const interval = setInterval(tick, POLL_INTERVAL_MS);
  return {
    settled: () => inFlight ?? Promise.resolve(),
    stop: () => clearInterval(interval),
  };
}
