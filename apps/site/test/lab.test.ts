import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shellHtml } from '../build/shell.js';
import { POLL_INTERVAL_MS, startLab, type LabHandle } from '../src/lab/controller.js';
import { renderSeriesChart } from '../src/lab/chart.js';
import { DOCS_SEND_TRACES, DOCS_WATCHABLE, formatClock, renderCheckCard } from '../src/lab/render.js';
import { LAB_PATH, REQUIREMENTS_PATH, type LabCheck, type LabSnapshot } from '../src/lab/snapshot.js';
import { UNTRUSTED_LABEL } from '../src/render/text.js';

const NOW = Date.UTC(2026, 10, 20, 12, 0, 0);

function check(over: Partial<LabCheck> = {}): LabCheck {
  return {
    checkId: 'c-latency',
    shape: 'latency',
    specName: 'demo-shop',
    criterion: '6.1',
    requirementText: 'WHEN a visitor opens a product page THE Demo_Shop SHALL respond within 2 seconds',
    spanName: 'GET /products/:id',
    title: 'GET /products/:id within 2 seconds',
    threshold: { shape: 'latency', maxMs: 2000, text: '2 seconds' },
    status: 'alive',
    series: [120, 410, null, 300],
    ...over,
  };
}

const violatedCheck = (over: Partial<LabCheck> = {}): LabCheck =>
  check({
    checkId: 'c-errors',
    shape: 'error-rate',
    criterion: '6.2',
    requirementText: 'THE payment gateway SHALL keep the failure rate below 5% over any 30-second window',
    spanName: 'payment.charge',
    title: 'payment.charge failures below 5% over 30 seconds',
    threshold: { shape: 'error-rate', ceilingPercent: 5, windowMs: 30000, minRequestCount: 10, text: 'below 5% over 30 seconds' },
    status: 'violated',
    openViolationId: 42,
    openedAt: NOW - 4 * 60_000,
    headline: '20 of 20 payment.charge calls failed in 30 s',
    series: [0, 0, 100],
    ...over,
  });

function snapshot(over: Partial<LabSnapshot> = {}): LabSnapshot {
  const checks = over.checks ?? [check(), violatedCheck()];
  return {
    takenAt: NOW,
    specs: ['demo-shop'],
    counts: {
      requirements: 79,
      checks: checks.length,
      alive: checks.filter((c) => c.status === 'alive').length,
      violated: checks.filter((c) => c.status === 'violated').length,
      waiting: 0,
      unobservable: 2,
      unbound: 0,
      parseErrors: 0,
      compileErrors: 0,
    },
    checks,
    events: [{ kind: 'violation-opened', at: NOW - 1000, violationId: 42, criterion: '6.2' }],
    spanIndicator: { receiving: true, lastSpanAt: NOW - 500 },
    timeToOpen: [],
    publicDemo: false,
    ...over,
  };
}

const LISTS = {
  counts: {},
  unobservable: [
    { specName: 'demo-shop', criterion: '1.7', requirementText: 'THE Demo_Shop SHALL escape every value', reason: 'Not a latency, error-rate or sequence shape' },
    { specName: 'demo-shop', criterion: '3.8', requirementText: 'THE Demo_Shop SHALL store no card number', reason: 'No span can show this' },
  ],
  unbound: [{ specName: 'demo-shop', criterion: '5.2', requirementText: 'WHEN a refund ...', missingBindings: ['refund'] }],
  compileErrors: [],
};

type Answer = unknown | Error | Promise<never>;
let labAnswers: Answer[];
let fetchMock: ReturnType<typeof vi.fn>;
let lab: LabHandle | undefined;

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

function mountPage(): void {
  const doc = new DOMParser().parseFromString(
    `<body>${shellHtml('lab')}<main id="main"><div class="site-main__inner"><h1 class="page-title">The Lab</h1></div></main></body>`,
    'text/html',
  );
  document.body.replaceChildren(...Array.from(doc.body.childNodes).map((n) => document.importNode(n, true)));
}

async function start(): Promise<void> {
  lab = startLab(document, { fetchFn: fetchMock as unknown as typeof fetch });
  await lab.settled();
}

async function nextPoll(): Promise<void> {
  await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
  await lab?.settled();
}

const calls = (path: string): number => fetchMock.mock.calls.filter(([p]) => p === path).length;
const main = (): HTMLElement => document.querySelector<HTMLElement>('#main')!;
const status = (): HTMLElement => document.querySelector<HTMLElement>('[data-lab-status]')!;
const live = (): string => document.querySelector('[data-live-region]')?.textContent ?? '';
const visibleCards = (): string[] =>
  document.querySelector<HTMLElement>('.lab-board')!.hidden
    ? []
    : Array.from(document.querySelectorAll<HTMLElement>('.lab-board .check-card')).map((c) => c.dataset.checkId!);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  mountPage();
  labAnswers = [];
  fetchMock = vi.fn(async (path: string) => {
    if (path === REQUIREMENTS_PATH) return json(LISTS);
    if (path !== LAB_PATH) throw new Error(`unexpected ${path}`);
    const answer = labAnswers.length > 1 ? labAnswers.shift() : labAnswers[0];
    if (answer instanceof Promise) return answer;
    if (answer instanceof Error) throw answer;
    return json(answer);
  });
});

afterEach(() => {
  lab?.stop();
  lab = undefined;
  vi.useRealTimers();
});

describe('The Lab page', () => {
  it('shows a loading state with no figure until the first snapshot arrives, with one request in flight', async () => {
    labAnswers = [new Promise<never>(() => {})];
    lab = startLab(document, { fetchFn: fetchMock as unknown as typeof fetch });
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3);
    expect(status().dataset.labStatus).toBe('loading');
    expect(status().textContent).toMatch(/Loading/);
    expect(document.querySelectorAll('.lab-count, .check-card, .lab-filters')).toHaveLength(0);
    expect(main().textContent).not.toMatch(/\d/);
    expect(calls(LAB_PATH)).toBe(1);
  });

  it('shows the Lab_Counts, the cards, the events and the requirement lists, each card under the Untrusted_Label', async () => {
    labAnswers = [snapshot()];
    await start();
    expect(status().dataset.labStatus).toBe('live');
    const counts = Array.from(document.querySelectorAll<HTMLElement>('.lab-count')).map((c) => [
      c.dataset.count,
      c.querySelector('dd')?.textContent,
    ]);
    expect(counts).toEqual([
      ['requirements', '79'],
      ['checks', '2'],
      ['alive', '1'],
      ['violated', '1'],
      ['waiting', '0'],
      ['unobservable', '2'],
    ]);
    // Violated cards come first.
    expect(visibleCards()).toEqual(['c-errors', 'c-latency']);
    for (const card of document.querySelectorAll('.check-card')) {
      expect(card.querySelector('.untrusted-label')?.textContent).toBe(UNTRUSTED_LABEL);
      expect(card.querySelector('.untrusted-label')?.nextElementSibling?.querySelector('svg')).not.toBeNull();
    }
    const alive = document.querySelector('[data-check-id="c-latency"]')!;
    expect(alive.querySelector('.check-card__meta')?.textContent).toBe('6.1 · latency · GET /products/:id');
    expect(alive.querySelector('.state')?.textContent).toBe('Alive');
    expect(alive.querySelector('h2')?.textContent).toBe('GET /products/:id within 2 seconds');
    expect(alive.querySelector('.check-card__latest')?.textContent).toBe('Latest 300 ms · limit 2 seconds');
    expect(alive.querySelector('svg')?.getAttribute('aria-label')).toBe(
      'GET /products/:id within 2 seconds. Latest: 300 ms. Threshold: limit 2 seconds.',
    );
    expect(document.querySelector('.lab-event')?.textContent).toContain('Violation 42 opened on 6.2');
    expect(document.querySelector('.span-indicator')?.textContent).toBe('Receiving spans');
    const veil = Array.from(document.querySelectorAll('.lab-veil .req-row')).map((r) => r.textContent);
    expect(veil[0]).toContain('Not a latency, error-rate or sequence shape');
    expect(veil[2]).toContain('Unbound phrases: refund');
    expect(calls(REQUIREMENTS_PATH)).toBe(1);
  });

  it('shows the unbound, parse-error and compile-error counts only when there are some', async () => {
    const base = snapshot();
    labAnswers = [snapshot({ counts: { ...base.counts, unbound: 1, parseErrors: 2, compileErrors: 3 } })];
    await start();
    const keys = Array.from(document.querySelectorAll<HTMLElement>('.lab-count')).map((c) => c.dataset.count);
    expect(keys.slice(-3)).toEqual(['unbound', 'parseErrors', 'compileErrors']);
  });

  it('links a violated card to the Autopsy_Page of its Violation_Id, with the time since opening and the headline', async () => {
    labAnswers = [snapshot()];
    await start();
    const card = document.querySelector('[data-check-id="c-errors"]')!;
    expect(card.querySelector('.state')?.textContent).toBe('Violated · 4 min');
    expect(card.querySelector('.check-card__headline')?.textContent).toBe('20 of 20 payment.charge calls failed in 30 s');
    expect(card.querySelector('a')?.getAttribute('href')).toBe('/autopsy/42');

    const unsafe = renderCheckCard(document, violatedCheck({ openViolationId: 1.5 }), NOW);
    expect(unsafe.querySelector('a')).toBeNull();
  });

  it('states that no requirement compiled into a check and links to the Docs_Page', async () => {
    labAnswers = [snapshot({ checks: [] })];
    await start();
    const notice = document.querySelector('[data-notice="no-checks"]');
    expect(notice?.textContent).toContain('No requirement compiled into a check.');
    expect(notice?.querySelector('a')?.getAttribute('href')).toBe(DOCS_WATCHABLE);
    expect(document.querySelector('[data-notice="no-traces"]')).toBeNull();
  });

  it('states that no traces have arrived yet and links to the Docs_Page', async () => {
    labAnswers = [snapshot({ spanIndicator: { receiving: false } })];
    await start();
    const notice = document.querySelector('[data-notice="no-traces"]');
    expect(notice?.textContent).toContain('No traces have arrived yet.');
    expect(notice?.querySelector('a')?.getAttribute('href')).toBe(DOCS_SEND_TRACES);
    expect(document.querySelector('.span-indicator')?.textContent).toBe('No spans in the last 30 s');
  });

  it('keeps the last snapshot marked out of date with its time when a poll fails, and retries', async () => {
    labAnswers = [snapshot(), new Error('down'), new Error('down'), snapshot({ takenAt: NOW + 4500 })];
    await start();
    await nextPoll();
    expect(status().dataset.labStatus).toBe('stale');
    expect(status().textContent).toContain(formatClock(NOW));
    expect(status().textContent).toMatch(/Out of date/);
    expect(visibleCards()).toEqual(['c-errors', 'c-latency']);
    expect(live()).toMatch(/out of date/);
    await nextPoll();
    expect(status().dataset.labStatus).toBe('stale');
    await nextPoll();
    expect(status().dataset.labStatus).toBe('live');
    expect(live()).toBe('The Lab is up to date again.');
    expect(calls(LAB_PATH)).toBe(4);
  });

  it('filters the cards and shows every unobservable requirement under the Unobservable filter', async () => {
    labAnswers = [snapshot()];
    await start();
    const button = (f: string): HTMLButtonElement => document.querySelector<HTMLButtonElement>(`[data-filter="${f}"]`)!;
    expect(['all', 'violated', 'alive', 'unobservable'].map((f) => button(f).textContent)).toEqual([
      'Watched · 2',
      'Violated · 1',
      'Alive · 1',
      'Unobservable · 2',
    ]);
    expect(button('all').getAttribute('aria-pressed')).toBe('true');
    button('violated').click();
    expect(visibleCards()).toEqual(['c-errors']);
    expect(button('violated').getAttribute('aria-pressed')).toBe('true');
    button('alive').click();
    expect(visibleCards()).toEqual(['c-latency']);
    button('unobservable').click();
    expect(visibleCards()).toEqual([]);
    expect(document.querySelectorAll('.lab-veil:not(.lab-veil--unbound) .req-row')).toHaveLength(2);
    // The choice survives the next poll.
    await nextPoll();
    expect(button('unobservable').getAttribute('aria-pressed')).toBe('true');
    expect(visibleCards()).toEqual([]);
  });

  it('announces a state change and marks the card that just became violated', async () => {
    labAnswers = [
      snapshot({ checks: [check()] }),
      snapshot({ checks: [check({ status: 'violated', openViolationId: 7, openedAt: NOW, headline: 'slow' })] }),
    ];
    await start();
    expect(document.querySelector('[data-just-violated]')).toBeNull();
    await nextPoll();
    expect(live()).toBe('6.1 is violated');
    expect(document.querySelector<HTMLElement>('[data-check-id="c-latency"]')?.dataset.justViolated).toBe('true');
  });

  it('keeps an unchanged card node across polls, so focus inside it survives', async () => {
    labAnswers = [snapshot()];
    await start();
    const link = document.querySelector<HTMLAnchorElement>('[data-check-id="c-errors"] a')!;
    link.focus();
    await nextPoll();
    expect(document.activeElement).toBe(link);
  });
});

describe('series chart', () => {
  it('draws a gap for a bucket with no value and a labelled threshold line', () => {
    const svg = renderSeriesChart(document, check({ series: [100, 200, null, 300, 400, null, 500] }));
    expect(svg.querySelectorAll('path.chart__line')).toHaveLength(2);
    expect(svg.querySelectorAll('circle.chart__dot')).toHaveLength(1);
    expect(svg.querySelector('.chart__threshold')).not.toBeNull();
    expect(svg.querySelector('.chart__threshold-label')?.textContent).toBe('limit 2 seconds');
    expect(svg.getAttribute('style')).toBeNull();
  });
});
