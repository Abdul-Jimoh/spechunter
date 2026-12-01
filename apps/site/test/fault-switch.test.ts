import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shellHtml } from '../build/shell.js';
import {
  FAULT_POLL_MS,
  FAULTS_PATH,
  shapeKey,
  startFaultSwitches,
  type FaultSwitches,
} from '../src/render/fault-switch.js';

const NOW = Date.UTC(2026, 10, 20, 12, 0, 0);

type Faults = Record<string, boolean>;
let shop: Faults;
let postAnswer: (name: string, enabled: boolean) => Promise<Response>;
let fetchMock: ReturnType<typeof vi.fn>;
let handle: FaultSwitches | undefined;

const MAP: Record<string, [string, string]> = {
  'slow-db': ['demo-shop', '6.1'],
  'payment-failure': ['demo-shop', '6.2'],
  'skip-email': ['demo-shop', '6.3'],
};

function faultsBody(autoOffInMs = 120_000): unknown {
  return {
    faults: Object.entries(shop).map(([name, enabled]) => ({
      name,
      enabled,
      ...(enabled && { autoOffInMs }),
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

async function start(): Promise<void> {
  handle = startFaultSwitches(document, mount(), { fetchFn: fetchMock as unknown as typeof fetch });
  await handle.settled();
}

const button = (name: string): HTMLButtonElement =>
  document.querySelector<HTMLButtonElement>(`[data-fault="${name}"] button`)!;
const row = (name: string): HTMLElement => document.querySelector<HTMLElement>(`[data-fault="${name}"]`)!;
const posts = (): unknown[][] => fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST');
const live = (): string => document.querySelector('[data-live-region]')?.textContent ?? '';

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  shop = { 'slow-db': false, 'payment-failure': false, 'skip-email': false };
  postAnswer = async (name, enabled) => {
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
  it('renders one role="switch" button per Fault_Name with aria-checked and the name, criterion and shape', async () => {
    shop['slow-db'] = true;
    await start();
    const switches = document.querySelectorAll('[role="switch"]');
    expect(switches).toHaveLength(3);
    expect(button('slow-db').tagName).toBe('BUTTON');
    expect(button('slow-db').textContent).toContain('slow-db');
    expect(button('slow-db').getAttribute('aria-checked')).toBe('true');
    expect(button('payment-failure').getAttribute('aria-checked')).toBe('false');
    handle!.setShapes(new Map([[shapeKey('demo-shop', '6.2'), 'error-rate']]));
    expect(row('payment-failure').querySelector('.fault-switch__meta')!.textContent).toBe('Breaks demo-shop 6.2 · error rate');
    expect(row('slow-db').querySelector('.fault-switch__state')!.textContent).toBe('On · turns off on its own in 2 min 00 s');
    await vi.advanceTimersByTimeAsync(1000);
    expect(row('slow-db').querySelector('.fault-switch__state')!.textContent).toMatch(/1 min 5[89] s/);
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
    expect(live()).toBe('payment-failure is on; it turns off on its own in 2 min 00 s.');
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
