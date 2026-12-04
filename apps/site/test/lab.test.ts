import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shellHtml } from '../build/shell.js';
import { POLL_INTERVAL_MS, startLab, type LabHandle } from '../src/lab/controller.js';
import { chartSpanMs, COLLECTING_TEXT, renderSeriesChart, thresholdLabel } from '../src/lab/chart.js';
import {
  CARDS_CAPTION_ID,
  DOCS_SEND_TRACES,
  DOCS_WATCHABLE,
  EVENTS_CAPTION_ID,
  formatClock,
  formatEventTime,
  renderCheckCard,
  stateBadge,
  statusLine,
  SWITCHES_OFF_TEXT,
  UNBOUND_HEADING,
} from '../src/lab/render.js';
import { LAB_PATH, REQUIREMENTS_PATH, type LabCheck, type LabSnapshot, type ThresholdView } from '../src/lab/snapshot.js';
import { FAULTS_PATH } from '../src/render/fault-switch.js';
import { UNTRUSTED_LABEL } from '../src/render/text.js';

const NOW = Date.UTC(2026, 10, 20, 12, 0, 0);
/** A full Chart_Window of buckets with a value in each. */
const full = (v: number): number[] => Array.from({ length: 60 }, () => v);

function check(over: Partial<LabCheck> = {}): LabCheck {
  return {
    checkId: 'c-latency',
    shape: 'latency',
    specName: 'demo-shop',
    criterion: '6.1',
    requirementText: 'WHEN a visitor opens a product page THE Demo_Shop SHALL respond within 2 seconds',
    spanName: 'GET /products/:id',
    title: 'Product page speed',
    threshold: { shape: 'latency', maxMs: 2000, text: 'within 2 seconds' },
    status: 'alive',
    state: 'healthy',
    series: [...full(120).slice(0, 59), 300],
    fault: { name: 'slow-db', switchLabel: 'Slow down the database' },
    faultOn: false,
    faultOnSince: null,
    caughtAfterMs: null,
    medianTimeToOpenMs: 16_000,
    ...over,
  };
}

const ERROR_RATE: ThresholdView = {
  shape: 'error-rate',
  ceilingPercent: 5,
  windowMs: 30000,
  minRequestCount: 10,
  text: 'below 5% over any 30-second window',
};
const SEQUENCE: ThresholdView = { shape: 'sequence', windowMs: 30000, text: 'within 30 seconds' };

const brokenCheck = (over: Partial<LabCheck> = {}): LabCheck =>
  check({
    checkId: 'c-errors',
    shape: 'error-rate',
    criterion: '6.2',
    requirementText: 'THE payment gateway SHALL keep the failure rate below 5% over any 30-second window',
    spanName: 'payment.charge',
    title: 'Card payments',
    threshold: ERROR_RATE,
    status: 'violated',
    state: 'broken',
    openViolationId: 42,
    openedAt: NOW - 4 * 60_000,
    headline: '20 of 20 payment.charge calls failed in 30 s',
    series: [...full(0).slice(0, 57), 100, 100, 100],
    fault: { name: 'payment-failure', switchLabel: 'Make payments fail' },
    faultOn: true,
    faultOnSince: NOW - 4 * 60_000 - 16_000,
    caughtAfterMs: 16_000,
    ...over,
  });

const emailCheck = (over: Partial<LabCheck> = {}): LabCheck =>
  check({
    checkId: 'c-email',
    shape: 'sequence',
    criterion: '6.3',
    requirementText: 'WHEN an order is placed THE Demo_Shop SHALL send a confirmation email within 30 seconds',
    spanName: 'order.place',
    responseSpanName: 'email.send',
    title: 'Order confirmation email',
    threshold: SEQUENCE,
    series: [...full(0).slice(0, 57), null, null, null],
    fault: { name: 'skip-email', switchLabel: 'Stop sending emails' },
    ...over,
  });

function snapshot(over: Partial<LabSnapshot> = {}): LabSnapshot {
  const checks = over.checks ?? [check(), brokenCheck(), emailCheck()];
  const count = (s: LabCheck['state']): number => checks.filter((c) => c.state === s).length;
  return {
    takenAt: NOW,
    specs: ['demo-shop'],
    counts: {
      requirements: 79,
      checks: checks.length,
      alive: checks.filter((c) => c.status === 'alive').length,
      violated: checks.filter((c) => c.status === 'violated').length,
      waiting: checks.filter((c) => c.status === 'waiting').length,
      unobservable: 2,
      unbound: 1,
      parseErrors: 0,
      compileErrors: 0,
    },
    summary: {
      healthy: count('healthy'),
      breaking: count('breaking'),
      broken: count('broken'),
      recovering: count('recovering'),
      watched: checks.length,
    },
    checks,
    events: [
      { kind: 'violation-opened', at: NOW - 1000, text: 'SpecHunter caught Card payments breaking (16 s)', violationId: 42, criterion: '6.2' },
      { kind: 'fault-on', at: NOW - 17_000, text: '"Make payments fail" was switched on from the site', faultName: 'payment-failure' },
    ],
    spanIndicator: { receiving: true, lastSpanAt: NOW - 500 },
    timeToOpen: [],
    publicDemo: false,
    ...over,
  };
}

const REASON_SHAPE = 'Not a latency, error-rate or sequence shape';
const LISTS = {
  counts: {},
  unobservable: [
    { specName: 'demo-shop', criterion: '1.7', requirementText: 'THE Demo_Shop SHALL escape every value', reason: REASON_SHAPE },
    { specName: 'demo-shop', criterion: '1.8', requirementText: 'THE Demo_Shop SHALL log every order', reason: REASON_SHAPE },
    { specName: 'demo-shop', criterion: '3.8', requirementText: 'THE Demo_Shop SHALL store no card number', reason: 'No span can show this' },
  ],
  unobservableGroups: [
    {
      reason: REASON_SHAPE,
      count: 2,
      items: [
        { specName: 'demo-shop', criterion: '1.7', requirementText: 'THE Demo_Shop SHALL escape every value' },
        { specName: 'demo-shop', criterion: '1.8', requirementText: 'THE Demo_Shop SHALL log every order' },
      ],
    },
    { reason: 'No span can show this', count: 1, items: [{ specName: 'demo-shop', criterion: '3.8', requirementText: 'THE Demo_Shop SHALL store no card number' }] },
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
const headline = (): string => document.querySelector('[data-lab-headline]')?.textContent ?? '';
const live = (): string => document.querySelector('[data-live-region]')?.textContent ?? '';
const card = (id: string): HTMLElement => document.querySelector<HTMLElement>(`[data-check-id="${id}"]`)!;
const cardIds = (): string[] =>
  Array.from(document.querySelectorAll<HTMLElement>('.lab-board .check-card')).map((c) => c.dataset.checkId!);
const badge = (el: Element): string => el.querySelector('.state')?.textContent ?? '';
const note = (el: Element): string => el.querySelector('.check-card__note')?.textContent ?? '';

/** The first word said twice in a row, ignoring case, as in test/site/phrases.test.ts. */
function repeatedWord(phrase: string): string | undefined {
  const words = phrase.toLowerCase().split(/\s+/).filter((w) => w !== '');
  return words.find((w, i) => i > 0 && w === words[i - 1]);
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  mountPage();
  labAnswers = [];
  fetchMock = vi.fn(async (path: string) => {
    if (path === REQUIREMENTS_PATH) return json(LISTS);
    if (path === FAULTS_PATH) {
      return json({
        faults: [
          { name: 'slow-db', enabled: false, spec: 'demo-shop', criterion: '6.1' },
          { name: 'payment-failure', enabled: true, autoOffInMs: 60_000, spec: 'demo-shop', criterion: '6.2' },
          { name: 'skip-email', enabled: false, spec: 'demo-shop', criterion: '6.3' },
        ],
      });
    }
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
    expect(document.querySelectorAll('.lab-count, .check-card')).toHaveLength(0);
    expect(main().textContent).not.toMatch(/\d/);
    expect(calls(LAB_PATH)).toBe(1);
  });

  it('shows the status line, the three steps, three cards in spec order and one caption per section', async () => {
    labAnswers = [snapshot()];
    await start();
    expect(status().dataset.labStatus).toBe('live');
    expect(headline()).toBe('Card payments are broken. SpecHunter caught it 16 s after the fault went on.');
    expect(Array.from(document.querySelectorAll('.lab-step')).map((s) => s.textContent)).toEqual([
      'Pick a requirement',
      'Break it with its switch',
      'Watch SpecHunter catch it and open the autopsy',
    ]);
    expect(cardIds()).toEqual(['c-latency', 'c-errors', 'c-email']);

    // The Untrusted_Label once above the cards and once above the events, not on each card.
    const captions = Array.from(document.querySelectorAll('.untrusted-label'));
    expect(captions.map((c) => [c.id, c.textContent])).toEqual([
      [CARDS_CAPTION_ID, UNTRUSTED_LABEL],
      [EVENTS_CAPTION_ID, UNTRUSTED_LABEL],
    ]);
    // Hidden from sight, kept for screen readers (10.3).
    for (const c of captions) expect(c.classList.contains('visually-hidden')).toBe(true);
    for (const c of document.querySelectorAll('.check-card')) {
      expect(c.querySelector('.untrusted-label')).toBeNull();
      const group = c.querySelector('[role="group"]')!;
      expect(group.getAttribute('aria-describedby')).toBe(CARDS_CAPTION_ID);
      expect(group.querySelector('svg')).not.toBeNull();
    }
    expect(document.querySelector('.lab-events__list')!.getAttribute('aria-describedby')).toBe(EVENTS_CAPTION_ID);

    const speed = card('c-latency');
    expect(speed.querySelector('h2')?.textContent).toBe('Product page speed');
    expect(speed.querySelector('.check-card__where')?.textContent).toBe("Requirement 6.1 in the shop's spec");
    expect(speed.querySelector('.check-card__text')?.textContent).toBe(check().requirementText);
    expect(speed.querySelector('.check-card__latest')?.textContent).toBe('Latest 300 ms · limit 2 s');
    expect(speed.querySelector('svg')?.getAttribute('aria-label')).toBe(
      'Product page speed, span GET /products/:id. Latest: 300 ms. Threshold: limit 2 s.',
    );
    expect(card('c-email').querySelector('svg')?.getAttribute('aria-label')).toMatch(
      /^Order confirmation email, spans order\.place then email\.send\. /,
    );

    const counts = Array.from(document.querySelectorAll<HTMLElement>('.lab-count')).map((c) => [
      c.dataset.count,
      c.querySelector('dd')?.textContent,
    ]);
    expect(counts).toEqual([
      ['requirements', '79'],
      ['checks', '3'],
      ['healthy', '2'],
      ['broken', '1'],
      ['unobservable', '2'],
      ['unbound', '1'],
    ]);
    expect(Array.from(document.querySelectorAll('.lab-event__text')).map((e) => e.textContent)).toEqual([
      'SpecHunter caught Card payments breaking (16 s)',
      '"Make payments fail" was switched on from the site',
    ]);
    expect(document.querySelector('.span-indicator')?.textContent).toBe('Receiving traces');
    expect(document.querySelectorAll('[data-filter]')).toHaveLength(0);
  });

  it('without Public_Demo shows no switch, a muted line linking to For judges, and reads no fault state', async () => {
    labAnswers = [snapshot({ checks: [check(), check({ checkId: 'c-plain', criterion: '7.1', title: 'Search', fault: undefined })] })];
    await start();
    expect(document.querySelectorAll('[role="switch"]')).toHaveLength(0);
    const off = card('c-latency').querySelector('.check-card__switch-off')!;
    expect(off.textContent).toBe(`${SWITCHES_OFF_TEXT} Break it from For judges`);
    expect(off.querySelector('a')?.getAttribute('href')).toBe('/judges');
    // A check with no fault mapping still renders, with no switch line.
    expect(card('c-plain').querySelector<HTMLElement>('.check-card__switch')!.hidden).toBe(true);
    expect(calls(FAULTS_PATH)).toBe(0);
  });

  it('under Public_Demo gives each card its own switch, labelled with its switch label', async () => {
    labAnswers = [snapshot({ publicDemo: true })];
    await start();
    await vi.advanceTimersByTimeAsync(0);
    await lab!.settled();
    const switches = ['c-latency', 'c-errors', 'c-email'].map((id) => card(id).querySelector<HTMLButtonElement>('[role="switch"]')!);
    expect(switches.map((s) => s.textContent)).toEqual(['Slow down the database', 'Make payments fail', 'Stop sending emails']);
    expect(switches.map((s) => s.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);
    expect(switches.every((s) => s.tagName === 'BUTTON')).toBe(true);
    expect(card('c-errors').querySelector('.fault-switch__meta')!.hasAttribute('hidden')).toBe(true);
    // The card names its requirement once; the switch inside it does not repeat the reference or a spec id.
    for (const id of ['c-latency', 'c-errors', 'c-email']) {
      expect(card(id).textContent!.match(/Requirement 6\.\d/g) ?? []).toHaveLength(1);
      expect(card(id).querySelector('.fault-switch')!.textContent).not.toMatch(/Requirement|demo-shop 6\./);
    }
  });

  it('shows each state badge with its note, and the autopsy button on a broken card', () => {
    const healthy = renderCheckCard(document, check(), NOW);
    expect([badge(healthy), note(healthy)]).toEqual(['Healthy', '']);

    const breaking = check({ state: 'breaking', faultOn: true, faultOnSince: NOW - 12_400 });
    expect(stateBadge(breaking, NOW)).toEqual({ badge: 'Breaking… 12 s', note: 'usually caught in ~16 s' });
    expect(stateBadge({ ...breaking, medianTimeToOpenMs: null }, NOW)).toEqual({ badge: 'Breaking… 12 s', note: '' });

    const broken = renderCheckCard(document, brokenCheck(), NOW);
    expect([badge(broken), note(broken)]).toEqual(['Broken', 'caught 16 s after the fault went on']);
    const button = broken.querySelector<HTMLAnchorElement>('.check-card__autopsy')!;
    expect([button.textContent, button.getAttribute('href'), button.className]).toEqual([
      'Open the autopsy',
      '/autopsy/42',
      'btn btn--accent check-card__autopsy',
    ]);
    expect(broken.querySelector('.check-card__headline')?.textContent).toBe('20 of 20 payment.charge calls failed in 30 s');
    expect(broken.querySelector('.check-card__headline')?.classList.contains('telemetry')).toBe(true);
    expect(stateBadge(brokenCheck({ caughtAfterMs: null }), NOW).note).toBe('open for 4 min');
    // The latest figure comes from the headline's window, not the newest series bucket (4.22).
    const latest = renderCheckCard(document, brokenCheck({ headline: '4 of 10 payment.charge calls failed in 30 s', windowFailedPercent: 40 }), NOW);
    expect(latest.querySelector('.check-card__latest')?.textContent).toBe('Latest 40% failed · ceiling 5%');
    expect(broken.querySelector('.check-card__latest')?.textContent).toBe('Latest 100% failed · ceiling 5%');

    const recovering = renderCheckCard(document, brokenCheck({ state: 'recovering', faultOn: false, faultOnSince: null }), NOW);
    expect([badge(recovering), note(recovering)]).toEqual(['Recovering', 'closes after a clean 30 s window']);

    const waiting = renderCheckCard(document, check({ status: 'waiting', state: 'waiting', series: [] }), NOW);
    expect([badge(waiting), note(waiting)]).toEqual(['Waiting', 'no data yet']);
    expect(waiting.querySelector<HTMLElement>('.check-card__autopsy')!.hidden).toBe(true);

    expect(renderCheckCard(document, brokenCheck({ openViolationId: 1.5 }), NOW).querySelector('a[href^="/autopsy"]')).toBeNull();
  });

  it('ticks the seconds of a breaking card each second between polls', async () => {
    labAnswers = [snapshot({ checks: [check({ state: 'breaking', faultOn: true, faultOnSince: NOW - 3000 })] })];
    await start();
    expect(badge(card('c-latency'))).toBe('Breaking… 3 s');
    await vi.advanceTimersByTimeAsync(1000);
    expect(badge(card('c-latency'))).toBe('Breaking… 4 s');
    expect(headline()).toBe('Product page speed is breaking. Waiting for evidence…');
  });

  it('collapses Beyond the veil behind a real button and groups the requirements by reason', async () => {
    labAnswers = [snapshot()];
    await start();
    const veil = document.querySelector('.lab-veil')!;
    expect(veil.querySelector('h2')?.textContent).toBe('Beyond the veil');
    expect(veil.querySelector('.lab-veil__lede')?.textContent).toBe("4 requirements can't be watched from traces");
    const button = veil.querySelector<HTMLButtonElement>('button.lab-veil__toggle')!;
    const body = veil.querySelector<HTMLElement>('.lab-veil__body')!;
    expect([button.textContent, button.getAttribute('aria-expanded'), body.hidden]).toEqual(['Show them', 'false', true]);
    expect(button.getAttribute('aria-controls')).toBe(body.id);

    button.click();
    expect([button.textContent, button.getAttribute('aria-expanded'), body.hidden]).toEqual(['Hide them', 'true', false]);
    const groups = Array.from(body.querySelectorAll('.veil-group')).map((g) => [
      g.querySelector('h3')?.textContent,
      Array.from(g.querySelectorAll('.req-row__criterion')).map((c) => c.textContent),
    ]);
    expect(groups).toEqual([
      [`${REASON_SHAPE} (2)`, ['1.7', '1.8']],
      ['No span can show this (1)', ['3.8']],
      [`${UNBOUND_HEADING} (1)`, ['5.2']],
    ]);
    const row = body.querySelector('.req-row')!;
    expect(row.querySelector('.req-row__spec')?.textContent).toBe('demo-shop');
    expect(row.querySelector('.req-row__text')?.textContent).toBe('THE Demo_Shop SHALL escape every value');
    expect(body.querySelector('.veil-group:last-child .req-row__note')?.textContent).toBe('Unbound phrases: refund');

    // The choice and the focused button survive the next poll.
    button.focus();
    await nextPoll();
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    button.click();
    expect(body.hidden).toBe(true);
    expect(calls(REQUIREMENTS_PATH)).toBe(1);
  });

  it('states that no requirement compiled into a check and links to the Docs_Page', async () => {
    labAnswers = [snapshot({ checks: [] })];
    await start();
    const notice = document.querySelector('[data-notice="no-checks"]');
    expect(notice?.textContent).toContain('No requirement compiled into a check.');
    expect(notice?.querySelector('a')?.getAttribute('href')).toBe(DOCS_WATCHABLE);
    expect(document.querySelector('[data-notice="no-traces"]')).toBeNull();
    expect(headline()).toBe('Waiting for evidence…');
  });

  it('states that no traces have arrived yet and links to the Docs_Page', async () => {
    labAnswers = [snapshot({ spanIndicator: { receiving: false } })];
    await start();
    const notice = document.querySelector('[data-notice="no-traces"]');
    expect(notice?.textContent).toContain('No traces have arrived yet.');
    expect(notice?.querySelector('a')?.getAttribute('href')).toBe(DOCS_SEND_TRACES);
    expect(document.querySelector('.span-indicator')?.textContent).toBe('No traces in the last 30 s');
  });

  it('keeps the last snapshot marked out of date with its time when a poll fails, and retries', async () => {
    labAnswers = [snapshot(), new Error('down'), new Error('down'), snapshot({ takenAt: NOW + 4500 })];
    await start();
    await nextPoll();
    expect(status().dataset.labStatus).toBe('stale');
    expect(status().textContent).toContain(formatClock(NOW));
    expect(status().textContent).toMatch(/Out of date/);
    expect(cardIds()).toEqual(['c-latency', 'c-errors', 'c-email']);
    expect(live()).toMatch(/out of date/);
    await nextPoll();
    expect(status().dataset.labStatus).toBe('stale');
    await nextPoll();
    expect(status().dataset.labStatus).toBe('live');
    expect(live()).toBe('The Lab is up to date again.');
    expect(calls(LAB_PATH)).toBe(4);
  });

  it('announces a state change and marks the card that just broke', async () => {
    labAnswers = [
      snapshot({ checks: [check()] }),
      snapshot({ checks: [check({ state: 'breaking', faultOn: true, faultOnSince: NOW })] }),
      snapshot({
        checks: [
          check({ status: 'violated', state: 'broken', openViolationId: 7, openedAt: NOW, headline: 'slow', caughtAfterMs: 9000 }),
        ],
      }),
      snapshot({ checks: [check()] }),
    ];
    await start();
    expect(document.querySelector('[data-just-violated]')).toBeNull();
    await nextPoll();
    expect(live()).toBe('Product page speed is breaking.');
    await nextPoll();
    expect(live()).toBe('Product page speed is broken. SpecHunter caught it 9 s after the fault went on.');
    expect(card('c-latency').dataset.justViolated).toBe('true');
    await nextPoll();
    expect(live()).toBe('Product page speed is healthy again.');
    expect(card('c-latency').dataset.justViolated).toBeUndefined();
  });

  it('keeps an unchanged card node across polls, so focus inside it survives', async () => {
    labAnswers = [snapshot()];
    await start();
    const link = card('c-errors').querySelector<HTMLAnchorElement>('a.check-card__autopsy')!;
    link.focus();
    await nextPoll();
    expect(document.activeElement).toBe(link);
  });

  it('writes no inline style anywhere on the page', async () => {
    labAnswers = [snapshot({ publicDemo: true })];
    await start();
    expect(document.querySelectorAll('[style]')).toHaveLength(0);
  });
});

describe('status line', () => {
  it('says how many watched requirements are healthy', () => {
    expect(statusLine(snapshot({ checks: [check(), check({ checkId: 'b' }), check({ checkId: 'c' })] }))).toBe(
      'All 3 watched requirements are healthy.',
    );
    expect(statusLine(snapshot({ checks: [check()] }))).toBe('The 1 watched requirement is healthy.');
  });

  it('says what is broken and how fast it was caught, dropping the second sentence without a figure', () => {
    expect(statusLine(snapshot({ checks: [check(), brokenCheck()] }))).toBe(
      'Card payments are broken. SpecHunter caught it 16 s after the fault went on.',
    );
    expect(statusLine(snapshot({ checks: [brokenCheck({ title: 'Order confirmation email', caughtAfterMs: null })] }))).toBe(
      'Order confirmation email is broken.',
    );
  });

  it('says what is breaking, and with no data that it waits for evidence', () => {
    expect(statusLine(snapshot({ checks: [check({ state: 'breaking' })] }))).toBe(
      'Product page speed is breaking. Waiting for evidence…',
    );
    expect(statusLine(undefined)).toBe('Waiting for evidence…');
    expect(statusLine(snapshot({ checks: [check({ status: 'waiting', state: 'waiting' })] }))).toBe('Waiting for evidence…');
  });

  it('describes the worst first when several are in trouble', () => {
    const line = statusLine(
      snapshot({ checks: [check({ state: 'breaking' }), brokenCheck(), emailCheck({ state: 'recovering' })] }),
    );
    expect(line).toBe(
      'Card payments are broken. SpecHunter caught it 16 s after the fault went on. ' +
        'Product page speed is breaking too. Order confirmation email is recovering too.',
    );
    expect(statusLine(snapshot({ checks: [check({ state: 'broken' }), brokenCheck()] }))).toBe(
      'Product page speed and Card payments are broken.',
    );
  });
});

describe('event times', () => {
  it('shows HH:MM:SS for today and the day and month for other days, in local time', () => {
    const at = new Date(2026, 11, 3, 14, 2, 11).getTime();
    expect(formatEventTime(at, new Date(2026, 11, 3, 23, 0, 0).getTime())).toBe('14:02:11');
    expect(formatEventTime(at, new Date(2026, 11, 4, 9, 0, 0).getTime())).toBe('3 Dec 14:02:11');
  });
});

describe('series chart', () => {
  const lineStarts = (svg: SVGSVGElement): string[] =>
    Array.from(svg.querySelectorAll('path.chart__line')).map((p) => p.getAttribute('d')!.split(' L')[0]!);

  it('draws a gap for a bucket with no value and a labelled threshold line, with no inline style', () => {
    const series = [...Array<null>(53).fill(null), 100, 200, null, 300, 400, null, 500];
    const svg = renderSeriesChart(document, check({ series }));
    expect(svg.querySelectorAll('path.chart__line')).toHaveLength(3);
    expect(svg.querySelector('.chart__threshold')).not.toBeNull();
    expect(svg.querySelector('.chart__threshold-label')?.textContent).toBe('limit 2 s');
    expect(svg.getAttribute('style')).toBeNull();
  });

  it('scales the time axis from the first value to now, between 2 and 10 minutes', () => {
    expect(chartSpanMs([...Array<null>(54).fill(null), 1, 1, 1, 1, 1, 1])).toBe(120_000);
    expect(chartSpanMs([...Array<null>(30).fill(null), ...full(1).slice(0, 30)])).toBe(290_000);
    expect(chartSpanMs(full(1))).toBe(590_000);
    // Six buckets in a two-minute axis: the line starts 50 s before now, not at the left edge.
    const recent = renderSeriesChart(document, check({ series: [...Array<null>(54).fill(null), 1, 1, 1, 1, 1, 1] }));
    expect(lineStarts(recent)).toHaveLength(1);
    expect(lineStarts(recent)[0]).toMatch(/^M233\.3 /);
    expect(Array.from(recent.querySelectorAll('.chart__axis-label')).map((t) => t.textContent)).toEqual(['2 min ago', 'now']);
    expect(lineStarts(renderSeriesChart(document, check({ series: full(1) })))[0]).toMatch(/^M0 /);
  });

  it('says it is collecting, with no line, below three values', () => {
    const svg = renderSeriesChart(document, check({ series: [...Array<null>(58).fill(null), 100, 200] }));
    expect(svg.querySelectorAll('path.chart__line')).toHaveLength(0);
    expect(svg.querySelector('.chart__collecting')?.textContent).toBe(COLLECTING_TEXT);
    expect(svg.getAttribute('aria-label')).toMatch(/Collecting…$/);
  });

  it('draws a sequence check as a line through its runs, with null buckets as gaps', () => {
    const series = [...Array<null>(40).fill(null), ...full(0).slice(0, 10), null, 0, 1, 0, 0, 0, 0, null, null, null];
    const svg = renderSeriesChart(document, emailCheck({ series }));
    const paths = Array.from(svg.querySelectorAll('path.chart__line')).map((p) => p.getAttribute('d')!.split(' L').length);
    expect(paths).toEqual([10, 6]);
    expect(svg.querySelectorAll('circle')).toHaveLength(0);
    expect(svg.querySelector('.chart__threshold-label')?.textContent).toBe('30 s to answer');
  });

  it('builds threshold labels and chart texts that repeat no word back to back', () => {
    const latency: ThresholdView = { shape: 'latency', maxMs: 2000, text: 'within 2 seconds' };
    expect([latency, ERROR_RATE, SEQUENCE].map(thresholdLabel)).toEqual(['limit 2 s', 'ceiling 5%', '30 s to answer']);
    const checks = [check(), brokenCheck(), emailCheck({ series: full(0) })];
    for (const c of checks) {
      const svg = renderSeriesChart(document, c);
      const texts = [svg.getAttribute('aria-label')!, ...Array.from(svg.querySelectorAll('text')).map((t) => t.textContent!)];
      for (const t of texts) expect(repeatedWord(t), t).toBeUndefined();
    }
  });
});
