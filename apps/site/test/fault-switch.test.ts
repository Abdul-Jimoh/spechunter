import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shellHtml } from '../build/shell.js';
import {
  FAULT_POLL_MS,
  FAULTS_PATH,
  onStateText,
  OWN_SWITCHES_KEY,
  startFaultSwitches,
  type FaultSwitches,
  type OwnStorage,
} from '../src/render/fault-switch.js';

const NOW = Date.UTC(2026, 10, 20, 12, 0, 0);

type Faults = Record<string, boolean>;
let shop: Faults;
/** When each fault went on, by the test clock; one missing from here went on just now. */
let onAt: Record<string, number>;
const HOLD = 120_000;
let postAnswer: (name: string, enabled: boolean) => Promise<Response>;
let fetchMock: ReturnType<typeof vi.fn>;
let handle: FaultSwitches | undefined;

const MAP: Record<string, [string, string]> = {
  'slow-db': ['demo-shop', '6.1'],
  'payment-failure': ['demo-shop', '6.2'],
  'skip-email': ['demo-shop', '6.3'],
};

function faultsBody(): unknown {
  return {
    faults: Object.entries(shop).map(([name, enabled]) => ({
      name,
      enabled,
      ...(enabled && { autoOffInMs: HOLD - (Date.now() - (onAt[name] ?? Date.now())), onForMs: Date.now() - (onAt[name] ?? Date.now()) }),
      spec: MAP[name]![0],
      criterion: MAP[name]![1],
    })),
  };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

function mount(): HTMLElement {
  const doc = new DOMParser().parseFromString(`<body>${shellHtml('judges')}<div id="slot"></div></body>`, 'text/html');
  document.body.replaceChildren(...Array.from(doc.body.childNodes).map((n) => document.importNode(n, true)));
  return document.getElementById('slot')!;
}

async function start(storage?: OwnStorage | null): Promise<void> {
  handle = startFaultSwitches(document, mount(), {
    fetchFn: fetchMock as unknown as typeof fetch,
    ...(storage !== undefined && { storage }),
  });
  await handle.settled();
}

const stateText = (name: string): string => row(name).querySelector('.fault-switch__state')!.textContent ?? '';

const button = (name: string): HTMLButtonElement =>
  document.querySelector<HTMLButtonElement>(`[data-fault="${name}"] button`)!;
const row = (name: string): HTMLElement => document.querySelector<HTMLElement>(`[data-fault="${name}"]`)!;
const posts = (): unknown[][] => fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST');
const live = (): string => document.querySelector('[data-live-region]')?.textContent ?? '';

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  shop = { 'slow-db': false, 'payment-failure': false, 'skip-email': false };
  onAt = {};
  sessionStorage.clear();
  postAnswer = async (name, enabled) => {
    if (enabled && !shop[name]) onAt[name] = Date.now();
    shop[name] = enabled;
    return json(faultsBody());
  };
  fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === FAULTS_PATH) return json(faultsBody());
    const name = path.slice(FAULTS_PATH.length + 1);
    const { enabled } = JSON.parse(String(init?.body)) as { enabled: boolean };
    return postAnswer(name, enabled);
  });
});

afterEach(() => {
  handle?.stop();
  handle = undefined;
  vi.useRealTimers();
});

describe('fault switches', () => {
  it('renders one role="switch" button per Fault_Name with aria-checked, the plain title and the spec reference', async () => {
    shop['slow-db'] = true;
    await start();
    const switches = document.querySelectorAll('[role="switch"]');
    expect(switches).toHaveLength(3);
    expect(button('slow-db').tagName).toBe('BUTTON');
    expect(button('slow-db').textContent).toContain('slow-db');
    expect(button('slow-db').getAttribute('aria-checked')).toBe('true');
    expect(button('payment-failure').getAttribute('aria-checked')).toBe('false');
    // Before the titles arrive only the reference shows; no spec id stands in for the plain name.
    expect(row('payment-failure').querySelector<HTMLElement>('.fault-switch__meta')!.hidden).toBe(true);
    expect(row('payment-failure').querySelector('.fault-switch__ref')!.textContent).toBe("Requirement 6.2 in the shop's spec");
    handle!.setLabels(new Map([['payment-failure', { switchLabel: 'Make payments fail', title: 'Card payments' }]]));
    expect(row('payment-failure').querySelector('.fault-switch__meta')!.textContent).toBe('Breaks Card payments');
    expect(stateText('slow-db')).toBe('Someone else switched this on 0 s ago; it turns off on its own in 2:00');
    await vi.advanceTimersByTimeAsync(1000);
    expect(stateText('slow-db')).toMatch(/on 1 s ago; it turns off on its own in 1:5[89]$/);
  });

  it('keeps spec ids out of the main text and names the requirement at most once per switch', async () => {
    await start();
    handle!.setLabels(
      new Map([
        ['slow-db', { switchLabel: 'Slow down the database', title: 'Product page speed' }],
        ['payment-failure', { switchLabel: 'Make payments fail', title: 'Card payments' }],
        ['skip-email', { switchLabel: 'Stop sending emails', title: 'Order confirmation email' }],
      ]),
    );
    const metas = ['slow-db', 'payment-failure', 'skip-email'].map((n) => row(n).querySelector('.fault-switch__meta')!.textContent);
    expect(metas).toEqual(['Breaks Product page speed', 'Breaks Card payments', 'Breaks Order confirmation email']);
    for (const name of ['slow-db', 'payment-failure', 'skip-email']) {
      const main = [...row(name).querySelectorAll('button, p:not(.fault-switch__ref)')].map((e) => e.textContent ?? '');
      for (const line of main) expect(line).not.toMatch(/demo-shop 6\.|error rate|latency|sequence/);
      expect(row(name).textContent!.match(/Requirement 6\.\d/g)).toHaveLength(1);
    }
  });
  it('sends one POST and announces the result when a switch is pressed', async () => {
    await start();
    button('payment-failure').click();
    await handle!.settled();
    expect(posts()).toHaveLength(1);
    const [path, init] = posts()[0] as [string, RequestInit];
    expect(path).toBe('/site-api/v1/faults/payment-failure');
    expect(init.body).toBe('{"enabled":true}');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    expect(button('payment-failure').getAttribute('aria-checked')).toBe('true');
    expect(live()).toBe('You switched payment-failure on; it turns off on its own in 2:00.');
  });

  it('words the state of a switch that is on by who switched it and how long is left (11.16)', () => {
    expect(onStateText('you', 4_200, 115_800)).toBe('You switched this on 4 s ago; it turns off on its own in 1:56');
    expect(onStateText('someone', 63_000, 57_000)).toBe('Someone else switched this on 63 s ago; it turns off on its own in 0:57');
    expect(onStateText('someone', undefined, 9_500)).toBe('Someone else switched this on; it turns off on its own in 0:10');
    expect(onStateText('you', 1_000, undefined)).toBe('On');
  });

  it('says someone else switched a fault on, from the on-time the Fault_Proxy reports, and counts both times', async () => {
    shop['skip-email'] = true;
    onAt['skip-email'] = NOW - 30_000;
    await start();
    expect(stateText('skip-email')).toBe('Someone else switched this on 30 s ago; it turns off on its own in 1:30');
    await vi.advanceTimersByTimeAsync(1000);
    expect(stateText('skip-email')).toBe('Someone else switched this on 31 s ago; it turns off on its own in 1:29');
  });

  it('remembers in sessionStorage that this browser switched a fault on, across a reload, until it is off', async () => {
    await start();
    button('payment-failure').click();
    await handle!.settled();
    expect(stateText('payment-failure')).toBe('You switched this on 0 s ago; it turns off on its own in 2:00');
    expect(JSON.parse(sessionStorage.getItem(OWN_SWITCHES_KEY)!)).toEqual({ 'payment-failure': NOW });

    handle!.stop();
    await vi.advanceTimersByTimeAsync(5000);
    await start();
    expect(stateText('payment-failure')).toBe('You switched this on 5 s ago; it turns off on its own in 1:55');

    // Turned off on its own: the record goes, and a later switch-on by someone else is theirs.
    shop['payment-failure'] = false;
    await vi.advanceTimersByTimeAsync(FAULT_POLL_MS);
    await handle!.settled();
    expect(sessionStorage.getItem(OWN_SWITCHES_KEY)).toBeNull();
    shop['payment-failure'] = true;
    onAt['payment-failure'] = Date.now();
    await vi.advanceTimersByTimeAsync(FAULT_POLL_MS);
    await handle!.settled();
    expect(stateText('payment-failure')).toMatch(/^Someone else switched this on/);
  });

  it('drops a record from an earlier hold that does not match the reported on-time', async () => {
    sessionStorage.setItem(OWN_SWITCHES_KEY, JSON.stringify({ 'slow-db': NOW - 600_000 }));
    shop['slow-db'] = true;
    onAt['slow-db'] = NOW - 2_000;
    await start();
    expect(stateText('slow-db')).toBe('Someone else switched this on 2 s ago; it turns off on its own in 1:58');
    expect(sessionStorage.getItem(OWN_SWITCHES_KEY)).toBeNull();
  });

  it('still knows its own switch for the page when storage is unavailable', async () => {
    const refusing: OwnStorage = {
      getItem: () => {
        throw new DOMException('denied', 'SecurityError');
      },
      setItem: () => {
        throw new DOMException('denied', 'SecurityError');
      },
      removeItem: () => {
        throw new DOMException('denied', 'SecurityError');
      },
    };
    await start(refusing);
    button('skip-email').click();
    await handle!.settled();
    expect(stateText('skip-email')).toBe('You switched this on 0 s ago; it turns off on its own in 2:00');
    handle!.stop();
    await start(null);
    expect(stateText('skip-email')).toMatch(/^Someone else switched this on/);
  });

  it("announces another visitor's switch once, not on every tick or poll", async () => {
    await start();
    expect(live()).toBe('');
    shop['payment-failure'] = true;
    onAt['payment-failure'] = Date.now();
    await vi.advanceTimersByTimeAsync(FAULT_POLL_MS);
    await handle!.settled();
    expect(live()).toBe('Someone else switched payment-failure on; it turns off on its own in 1:58.');
    document.querySelector('[data-live-region]')!.textContent = '';
    await vi.advanceTimersByTimeAsync(3 * FAULT_POLL_MS);
    await handle!.settled();
    expect(live()).toBe('');
    shop['payment-failure'] = false;
    await vi.advanceTimersByTimeAsync(FAULT_POLL_MS);
    await handle!.settled();
    expect(live()).toBe('payment-failure is off.');
  });

  it('marks a switch busy while its request is in flight and ignores further presses', async () => {
    await start();
    let release!: () => void;
    postAnswer = (name, enabled) =>
      new Promise((resolve) => {
        release = () => {
          shop[name] = enabled;
          resolve(json(faultsBody()));
        };
      });
    button('skip-email').click();
    button('skip-email').click();
    button('skip-email').click();
    expect(button('skip-email').getAttribute('aria-busy')).toBe('true');
    expect(button('skip-email').getAttribute('aria-checked')).toBe('true');
    // A poll while busy does not overwrite the requested state.
    await vi.advanceTimersByTimeAsync(FAULT_POLL_MS);
    expect(button('skip-email').getAttribute('aria-checked')).toBe('true');
    expect(posts()).toHaveLength(1);
    release();
    await handle!.settled();
    expect(button('skip-email').getAttribute('aria-busy')).toBe('false');
    expect(button('skip-email').getAttribute('aria-checked')).toBe('true');
  });

  it('returns to the last reported state with the error beside the switch when the request fails', async () => {
    await start();
    postAnswer = async () => json({ error: { message: 'the shop could not be reached' } }, 502);
    button('slow-db').click();
    await handle!.settled();
    expect(button('slow-db').getAttribute('aria-checked')).toBe('false');
    const error = row('slow-db').querySelector<HTMLElement>('.fault-switch__error')!;
    expect(error.hidden).toBe(false);
    expect(error.textContent).toBe('The shop could not be reached. The switch is unchanged.');
    expect(live()).toContain('slow-db could not be switched on');

    postAnswer = async () => {
      throw new TypeError('network down');
    };
    button('slow-db').click();
    await handle!.settled();
    expect(button('slow-db').getAttribute('aria-checked')).toBe('false');
    expect(error.textContent).toBe('The hunt server did not answer. The switch is unchanged.');
  });

  it('shows the Retry-After seconds beside the switch on 429', async () => {
    await start();
    postAnswer = async () => json({ error: { message: 'too many' } }, 429, { 'Retry-After': '37' });
    button('payment-failure').click();
    await handle!.settled();
    expect(button('payment-failure').getAttribute('aria-checked')).toBe('false');
    expect(row('payment-failure').querySelector('.fault-switch__error')!.textContent).toBe(
      'Too many switch requests. Try again in 37 s.',
    );
  });

  it('states that the switches could not be read when the first read fails', async () => {
    fetchMock = vi.fn(async () => json({ error: { message: 'the shop could not be reached' } }, 502));
    await start();
    expect(document.querySelector<HTMLElement>('.fault-switches__list')!.hidden).toBe(true);
    expect(document.querySelector('.fault-switches__status')!.textContent).toMatch(/could not be read/);
    button('slow-db').click();
    expect(posts()).toHaveLength(0);
  });
});
