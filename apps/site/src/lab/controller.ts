/**
 * The Lab's poll loop and page state (interface 4.1, 4.10, 4.13). It polls the Lab_Snapshot every 1500 ms with one
 * request in flight, reads the requirement lists until they arrive, and keeps the last snapshot on screen, marked
 * out of date, when a poll fails. Cards keep their DOM nodes across polls, so focus survives a poll, and a breaking
 * card's seconds tick once a second between polls.
 */
import { isFaultName, startFaultSwitches, type FaultLabel, type FaultName, type FaultSwitches } from '../render/fault-switch.js';
import { announce } from '../shell/live.js';
import { setSpanIndicator } from '../shell/span-indicator.js';
import {
  CARDS_CAPTION_ID,
  createCheckCard,
  formatClock,
  renderCounts,
  renderEvents,
  renderNotice,
  renderSteps,
  renderVeil,
  stateSentence,
  statusLine,
  telemetryCaption,
  type CardView,
  type Veil,
} from './render.js';
import {
  LAB_PATH,
  parseLabSnapshot,
  parseRequirementLists,
  REQUIREMENTS_PATH,
  type CheckState,
  type LabSnapshot,
  type RequirementLists,
} from './snapshot.js';

export const POLL_INTERVAL_MS = 1500;
export const REQUEST_TIMEOUT_MS = 5000;
export const TICK_MS = 1000;

export interface LabOptions {
  fetchFn?: typeof fetch;
  /** Default `Date.now`. */
  now?: () => number;
}

export interface LabHandle {
  /** Resolves when the request in flight, if any, has been handled. */
  settled(): Promise<void>;
  stop(): void;
}

interface Parts {
  pill: HTMLElement;
  headline: HTMLElement;
  status: HTMLElement;
  notices: HTMLElement;
  cards: HTMLElement;
  switchStatus: HTMLElement;
  board: HTMLElement;
  counts: HTMLElement;
  events: HTMLElement;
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
  const headline = part(doc, 'p', 'lab-headline');
  headline.dataset.labHeadline = '';
  hero.append(title, headline, renderSteps(doc));

  const status = part(doc, 'div', 'lab-status');
  status.dataset.labStatus = '';
  const notices = part(doc, 'div', 'lab-notices');
  const cards = part(doc, 'section', 'lab-cards');
  cards.setAttribute('aria-label', 'Watched requirements');
  const switchStatus = part(doc, 'div', 'lab-cards__switches');
  const board = part(doc, 'div', 'lab-board');
  cards.append(telemetryCaption(doc, CARDS_CAPTION_ID), switchStatus, board);
  cards.hidden = true;
  const counts = part(doc, 'div', 'lab-counts-slot');
  const events = part(doc, 'div', 'lab-events-slot');
  const lists = part(doc, 'div', 'lab-lists');
  inner.replaceChildren(hero, status, notices, cards, counts, events, lists);
  return { pill, headline, status, notices, cards, switchStatus, board, counts, events, lists };
}

function sameChildren(parent: HTMLElement, next: readonly Element[]): boolean {
  const current = parent.children;
  return current.length === next.length && next.every((el, i) => current[i] === el);
}

export function startLab(doc: Document = document, options: LabOptions = {}): LabHandle {
  const fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
  const now = options.now ?? Date.now;
  const parts = mount(doc);

  let snapshot: LabSnapshot | undefined;
  /** The page's clock when `snapshot` arrived, so the hunt server's time can be estimated between polls. */
  let receivedAt = 0;
  let lists: RequirementLists | undefined;
  let veil: { key: string; view: Veil } | undefined;
  let veilOpen = false;
  let failedSince: number | undefined;
  let inFlight: Promise<void> | undefined;
  let switches: FaultSwitches | undefined;
  const states = new Map<string, CheckState>();
  const cards = new Map<string, CardView>();
  let eventsKey = '';
  let countsKey = '';

  const serverNow = (): number => (snapshot === undefined ? now() : snapshot.takenAt + (now() - receivedAt));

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

  /** One switch per card that has a fault, started with the first snapshot that has Public_Demo on. */
  function startSwitches(snap: LabSnapshot): void {
    if (switches !== undefined || !snap.publicDemo) return;
    const slots = new Map<FaultName, HTMLElement>();
    const labels = new Map<string, FaultLabel>();
    for (const check of snap.checks) {
      const name = check.fault?.name;
      if (!isFaultName(name) || slots.has(name)) continue;
      const card = cards.get(check.checkId);
      if (card === undefined) continue;
      slots.set(name, card.switchSlot);
      labels.set(name, { switchLabel: check.fault!.switchLabel, title: check.title });
    }
    if (slots.size === 0) return;
    switches = startFaultSwitches(doc, parts.switchStatus, {
      fetchFn,
      now,
      names: [...slots.keys()],
      place: (name, row) => slots.get(name)?.replaceChildren(row),
      showMeta: false,
    });
    switches.setLabels(labels);
  }

  function renderBoard(snap: LabSnapshot, justBroken: ReadonlySet<string>): void {
    const ctx = { serverNow: serverNow(), publicDemo: snap.publicDemo };
    const ids = new Set(snap.checks.map((c) => c.checkId));
    for (const id of cards.keys()) if (!ids.has(id)) cards.delete(id);
    const next = snap.checks.map((check) => {
      let card = cards.get(check.checkId);
      if (card === undefined) {
        card = createCheckCard(doc, check, ctx);
        cards.set(check.checkId, card);
      } else card.update(check, ctx);
      // Hook for the one-time jolt of interface 22.6, kept while the card stays broken.
      if (justBroken.has(check.checkId)) card.el.dataset.justViolated = 'true';
      else if (check.state !== 'broken') delete card.el.dataset.justViolated;
      return card.el;
    });
    parts.cards.hidden = snap.checks.length === 0;
    if (!sameChildren(parts.board, next)) parts.board.replaceChildren(...next);
    startSwitches(snap);
  }

  function renderLists(): void {
    if (lists === undefined) return;
    const key = JSON.stringify(lists);
    if (veil?.key === key) return;
    const view = renderVeil(doc, lists, veilOpen, () => {
      veilOpen = !veilOpen;
      veil?.view.setExpanded(veilOpen);
    });
    veil = { key, view };
    parts.lists.replaceChildren(view.el);
  }

  function render(justBroken: ReadonlySet<string> = new Set()): void {
    showStatus();
    const snap = snapshot;
    doc.querySelector<HTMLElement>('[data-fault-link]')?.toggleAttribute('hidden', snap?.publicDemo !== true);
    if (snap === undefined) {
      parts.pill.textContent = failedSince === undefined ? 'Connecting' : 'Not connected';
      parts.headline.textContent = '';
      return;
    }
    const specs = snap.specs.length === 0 ? '' : ` · ${snap.specs.join(', ')} ${snap.specs.length === 1 ? 'spec' : 'specs'}`;
    parts.pill.textContent = `${failedSince === undefined ? 'Live' : 'Out of date'}${specs}`;
    const line = statusLine(snap);
    if (parts.headline.textContent !== line) parts.headline.textContent = line;
    setSpanIndicator(doc, snap.spanIndicator.receiving);

    const notices: HTMLElement[] = [];
    if (snap.checks.length === 0) notices.push(renderNotice(doc, 'no-checks'));
    if (snap.spanIndicator.lastSpanAt === undefined) notices.push(renderNotice(doc, 'no-traces'));
    const noticeKey = notices.map((n) => n.dataset.notice).join(',');
    if (parts.notices.dataset.key !== noticeKey) {
      parts.notices.dataset.key = noticeKey;
      parts.notices.replaceChildren(...notices);
    }

    renderBoard(snap, justBroken);
    const ck = JSON.stringify([snap.counts, snap.summary]);
    if (ck !== countsKey) {
      countsKey = ck;
      parts.counts.replaceChildren(renderCounts(doc, snap));
    }
    // The day of each event's time is read against the snapshot's time.
    const ek = JSON.stringify([snap.events, new Date(snap.takenAt).toDateString()]);
    if (ek !== eventsKey) {
      eventsKey = ek;
      parts.events.replaceChildren(renderEvents(doc, snap.events, snap.takenAt));
    }
    renderLists();
  }

  function accept(next: LabSnapshot): void {
    const messages: string[] = [];
    const justBroken = new Set<string>();
    for (const check of next.checks) {
      const before = states.get(check.checkId);
      if (before !== undefined && before !== check.state) {
        messages.push(stateSentence(check, before));
        if (check.state === 'broken') justBroken.add(check.checkId);
      }
      states.set(check.checkId, check.state);
    }
    if (failedSince !== undefined && snapshot !== undefined) messages.unshift('The Lab is up to date again.');
    snapshot = next;
    receivedAt = now();
    failedSince = undefined;
    render(justBroken);
    if (messages.length > 0) announce(doc, messages.join(' '));
  }

  function fail(): void {
    const first = failedSince === undefined;
    if (first) failedSince = now();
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
  const seconds = setInterval(() => {
    const t = serverNow();
    for (const card of cards.values()) card.tick(t);
  }, TICK_MS);
  return {
    async settled() {
      await Promise.allSettled([inFlight, switches?.settled()]);
    },
    stop: () => {
      clearInterval(interval);
      clearInterval(seconds);
      switches?.stop();
    },
  };
}
