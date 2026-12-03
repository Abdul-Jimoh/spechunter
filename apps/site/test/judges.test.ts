import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shellHtml } from '../build/shell.js';
import type { SiteFacts } from '../src/facts/types.js';
import {
  DIRECT_FAULTS_NOTE,
  JUDGES_LAB_POLL_MS,
  SHOP_CURL_COMMAND,
  startJudges,
  SWITCHES_OFF_STATEMENT,
  type JudgesHandle,
} from '../src/judges/controller.js';
import type { LabCheck, TimeToOpenView } from '../src/lab/snapshot.js';
import { LAB_PATH } from '../src/lab/snapshot.js';
import { FAULTS_PATH } from '../src/render/fault-switch.js';
import type { SiteConfig } from '../src/shell/config.js';

const NOW = Date.UTC(2026, 10, 20, 12, 0, 0);

const FACTS: SiteFacts = {
  kiro: {
    specs: [
      { name: 'demo-shop', specType: 'feature', files: { requirements: true, bugfix: false, design: true, tasks: true } },
      { name: 'old-bug', specType: null, files: { requirements: false, bugfix: true, design: false, tasks: false } },
    ],
    hooks: [{ file: 'recompile-on-save.json', name: 'Recompile', trigger: 'PostFileSave', actionType: 'command' }],
    steering: [
      { file: 'product.md', inclusion: 'always' },
      { file: 'notes.md', inclusion: null },
    ],
  },
  mcpTools: [{ name: 'list_checks', description: 'List the compiled checks.' }],
  checkShapes: ['latency', 'error-rate', 'sequence'],
  propertySuiteCount: 3,
  bugfixExample: { source: 'test/fixtures/bugfix-golden/error-rate/bugfix.md', excerpt: '# Bugfix' },
  builtAt: '2026-11-20T00:00:00.000Z',
};

function labCheck(criterion: string, shape: LabCheck['shape'], over: Partial<LabCheck> = {}): LabCheck {
  return {
    checkId: `c-${criterion}`,
    shape,
    specName: 'demo-shop',
    criterion,
    requirementText: 'text',
    spanName: 'span',
    title: 'title',
    threshold:
      shape === 'latency'
        ? { shape, maxMs: 2000, text: '2 seconds' }
        : shape === 'error-rate'
          ? { shape, ceilingPercent: 5, windowMs: 30000, minRequestCount: 10, text: 'below 5%' }
          : { shape, windowMs: 30000, text: '30 seconds' },
    status: 'alive',
    state: 'healthy',
    faultOn: false,
    faultOnSince: null,
    caughtAfterMs: null,
    medianTimeToOpenMs: null,
    series: [],
    ...over,
  };
}

const ttoEmpty = (faultName: string, criterion: string): TimeToOpenView => ({
  faultName,
  spec: 'demo-shop',
  criterion,
  sampleCount: 0,
  newestSampleCount: 0,
});

let paymentCheck: LabCheck;
let timeToOpen: TimeToOpenView[];
let shop: Record<string, boolean>;
let fetchMock: ReturnType<typeof vi.fn>;
let handle: JudgesHandle | undefined;

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function lab(): unknown {
  return {
    takenAt: Date.now(),
    specs: ['demo-shop'],
    counts: { requirements: 3, checks: 3, alive: 3, violated: 0, waiting: 0, unobservable: 0, unbound: 0, parseErrors: 0, compileErrors: 0 },
    checks: [
      labCheck('6.1', 'latency', { title: 'Product page speed', fault: { name: 'slow-db', switchLabel: 'Slow down the database' } }),
      paymentCheck,
      labCheck('6.3', 'sequence', { title: 'Order confirmation email', fault: { name: 'skip-email', switchLabel: 'Stop sending emails' } }),
    ],
    events: [],
    spanIndicator: { receiving: true, lastSpanAt: Date.now() },
    timeToOpen,
    publicDemo: true,
  };
}

const CRITERIA: Record<string, string> = { 'slow-db': '6.1', 'payment-failure': '6.2', 'skip-email': '6.3' };
const faults = (): unknown => ({
  faults: Object.entries(shop).map(([name, enabled]) => ({ name, enabled, spec: 'demo-shop', criterion: CRITERIA[name] })),
});

function mount(): void {
  const doc = new DOMParser().parseFromString(
    `<body>${shellHtml('judges')}<main id="main"><div class="site-main__inner"><h1 class="page-title">See it work</h1></div></main></body>`,
    'text/html',
  );
  document.body.replaceChildren(...Array.from(doc.body.childNodes).map((n) => document.importNode(n, true)));
}

async function start(config: SiteConfig): Promise<void> {
  handle = startJudges(document, { config, facts: FACTS, fetchFn: fetchMock as unknown as typeof fetch });
  await handle.settled();
}

const main = (): HTMLElement => document.querySelector<HTMLElement>('#main')!;
const wait = (name: string): HTMLElement => document.querySelector<HTMLElement>(`.judges-waits [data-fault="${name}"]`)!;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  mount();
  shop = { 'slow-db': false, 'payment-failure': false, 'skip-email': false };
  paymentCheck = labCheck('6.2', 'error-rate', { title: 'Card payments', fault: { name: 'payment-failure', switchLabel: 'Make payments fail' } });
  timeToOpen = [ttoEmpty('slow-db', '6.1'), ttoEmpty('payment-failure', '6.2'), ttoEmpty('skip-email', '6.3')];
  fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === LAB_PATH) return json(lab());
    if (path === FAULTS_PATH) return json(faults());
    if (path.startsWith(`${FAULTS_PATH}/`) && init?.method === 'POST') {
      shop[path.slice(FAULTS_PATH.length + 1)] = (JSON.parse(String(init.body)) as { enabled: boolean }).enabled;
      return json(faults());
    }
    throw new Error(`unexpected ${path}`);
  });
});

afterEach(() => {
  handle?.stop();
  handle = undefined;
  vi.useRealTimers();
});

describe('For judges page', () => {
  it('shows the three steps in order with one h1', async () => {
    await start({ publicDemo: true });
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    const titles = Array.from(document.querySelectorAll('.judges-step__title')).map((h) => h.textContent);
    expect(titles).toEqual(['Switch on a fault', 'Watch its requirement go red', 'Get the bugfix spec']);
    expect(document.querySelector<HTMLAnchorElement>('.judges-step a[href="/lab"]')).not.toBeNull();
    expect(document.querySelector('[data-span-indicator]')?.textContent).toBe('Receiving traces');
  });

  it('with Public_Demo off states the switches are off and shows the shop README curl command', async () => {
    await start({ publicDemo: false });
    expect(document.querySelectorAll('[role="switch"]')).toHaveLength(0);
    expect(main().textContent).toContain(SWITCHES_OFF_STATEMENT);
    expect(document.querySelector('.judges-curl code')!.textContent).toBe(SHOP_CURL_COMMAND);
    expect(SHOP_CURL_COMMAND).toContain('$SHOP_ADMIN_TOKEN');
    expect(main().textContent).toContain(DIRECT_FAULTS_NOTE);
    expect(fetchMock.mock.calls.some(([p]) => String(p).startsWith(FAULTS_PATH))).toBe(false);
  });

  it('with Public_Demo on shows the three switches in step one beside the direct-faults note', async () => {
    await start({ publicDemo: true });
    const first = document.querySelector('.judges-step')!;
    expect(first.querySelectorAll('[role="switch"]')).toHaveLength(3);
    expect(first.textContent).toContain(DIRECT_FAULTS_NOTE);
    expect(main().textContent).not.toContain(SWITCHES_OFF_STATEMENT);
    const payment = first.querySelector('[data-fault="payment-failure"]')!;
    expect(payment.querySelector('.fault-switch__meta')!.textContent).toBe('Breaks Card payments');
    expect(payment.querySelector('.fault-switch__ref')!.textContent).toBe("Requirement 6.2 in the shop's spec");
    expect(payment.textContent).not.toContain('demo-shop 6.');
  });

  it('shows no Time_To_Open figure without samples and describes the wait instead', async () => {
    timeToOpen[1] = { ...ttoEmpty('payment-failure', '6.2'), sampleCount: 7, medianMs: 15_234, newestSampleCount: 7, newestMedianMs: 15_234 };
    await start({ publicDemo: false });
    expect(wait('payment-failure').textContent).toBe('Card paymentsmedian 15.2 s to redover 7 samples on this server');
    for (const name of ['slow-db', 'skip-email']) {
      expect(wait(name).querySelector('.judges-waits__figure')).toBeNull();
      expect(wait(name).textContent).not.toMatch(/\d+(\.\d+)? s\b/);
      expect(wait(name).textContent).toContain('Not timed on this server yet');
    }
    expect(wait('slow-db').textContent).toContain('latency requirement');
    expect(wait('skip-email').textContent).toContain('sequence requirement');
  });

  it("links step three to the Violation the visitor's fault opened, not one open before the press", async () => {
    paymentCheck = labCheck('6.2', 'error-rate', { status: 'violated', openViolationId: 5, openedAt: NOW - 60_000 });
    await start({ publicDemo: true });
    const step3 = (): HTMLAnchorElement => document.querySelectorAll<HTMLAnchorElement>('.judges-step')[2]!.querySelector('a')!;
    expect(step3().getAttribute('href')).toBe('/autopsy');

    document.querySelector<HTMLButtonElement>('[data-fault="payment-failure"] button')!.click();
    await handle!.settled();
    await vi.advanceTimersByTimeAsync(JUDGES_LAB_POLL_MS);
    await handle!.settled();
    // Violation 5 was already open when the visitor pressed the switch.
    expect(step3().getAttribute('href')).toBe('/autopsy');

    paymentCheck = { ...paymentCheck, openViolationId: 9, openedAt: NOW + 15_000 };
    await vi.advanceTimersByTimeAsync(JUDGES_LAB_POLL_MS);
    await handle!.settled();
    expect(step3().getAttribute('href')).toBe('/autopsy/9');
    expect(step3().textContent).toBe('Open the autopsy of violation 9');
    expect(document.querySelector('[data-live-region]')!.textContent).toContain('opened violation 9');
  });

  it('lists the Kiro_Inventory and the MCP_Tool_List from the Site_Facts', async () => {
    await start({ publicDemo: false });
    const kiro = document.querySelector<HTMLElement>('.judges-kiro')!;
    const text = kiro.textContent!;
    for (const part of [
      'demo-shop',
      'feature',
      'old-bug',
      'no spec type',
      'Recompile',
      'on PostFileSave, runs a command',
      'product.md',
      'inclusion: always',
      'notes.md',
      'no inclusion set',
      'list_checks',
      'List the compiled checks.',
    ]) {
      expect(text).toContain(part);
    }
    expect(kiro.querySelector('h2')!.textContent).toBe('Built in Kiro, end to end.');
  });

  it('shows Site_Links only when set, opened with rel="noopener noreferrer"', async () => {
    await start({ publicDemo: false });
    const links = (): string[] => Array.from(document.querySelectorAll('.judges-links a')).map((a) => a.textContent!);
    expect(links()).toEqual(['Run it yourself']);
    expect(document.querySelector<HTMLAnchorElement>('.judges-links a')!.getAttribute('href')).toBe('/docs');
    handle!.stop();
    mount();
    await start({ publicDemo: false, videoUrl: 'https://videos.example/demo', githubUrl: 'https://code.example/spechunter' });
    expect(links()).toEqual(['Watch the video', 'Source on GitHub', 'Run it yourself']);
    const video = document.querySelector<HTMLAnchorElement>('.judges-links a')!;
    expect(video.href).toBe('https://videos.example/demo');
    expect(video.rel).toBe('noopener noreferrer');
  });
});
