import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { shellHtml } from '../build/shell.js';
import type { SiteFacts } from '../src/facts/types.js';
import {
  bugfixExcerpt,
  EXPORTER_SETTING,
  HERO_NAME,
  KIRO_CAPTION,
  keyFigures,
  startHome,
  SWITCHES_OFF_STATEMENT,
  toolLine,
  type HomeHandle,
} from '../src/home/controller.js';
import { LAB_PATH, type LabCheck, type TimeToOpenView } from '../src/lab/snapshot.js';
import { FAULTS_PATH } from '../src/render/fault-switch.js';
import { UNTRUSTED_LABEL } from '../src/render/text.js';
import type { SiteConfig } from '../src/shell/config.js';

const NOW = Date.UTC(2026, 10, 20, 12, 0, 0);
const EXCERPT = [
  '# Bugfix Requirements Document',
  '',
  '## Introduction',
  '',
  'SpecHunter recorded violation 7.',
  '',
  '## Bug Analysis',
  '',
  '### Current Behavior (Defect)',
  '',
  '1.1 WHEN the payment gateway handles calls THEN the system fails a share of them',
  '',
  '### Expected Behavior (Correct)',
  '',
  '2.1 WHEN the payment gateway handles calls THEN the system SHALL keep the failure rate below 5%',
  '',
].join('\n');

function facts(over: Partial<SiteFacts> = {}): SiteFacts {
  return {
    kiro: { specs: [], hooks: [], steering: [] },
    mcpTools: [
      { name: 'list_checks', description: 'Lists the checks. More detail here.' },
      { name: 'write_bugfix_spec', description: 'Writes a bugfix spec.' },
    ],
    checkShapes: ['latency', 'error-rate', 'sequence'],
    propertySuiteCount: 53,
    bugfixExample: { source: 'test/fixtures/bugfix-golden/error-rate/bugfix.md', excerpt: EXCERPT },
    builtAt: '2026-11-20T00:00:00.000Z',
    ...over,
  };
}

function labCheck(spec: string, criterion: string, shape: LabCheck['shape'], over: Partial<LabCheck> = {}): LabCheck {
  return {
    checkId: `c-${spec}-${criterion}`,
    shape,
    specName: spec,
    specPath: `.kiro/specs/${spec}/requirements.md`,
    criterion,
    lineNumber: 90 + Number(criterion.split('.')[1]),
    requirementText: `requirement ${spec} ${criterion}`,
    spanName: shape === 'error-rate' ? 'payment.charge' : 'GET /products/:id',
    title: `title ${criterion}`,
    threshold:
      shape === 'latency'
        ? { shape, maxMs: 2000, text: '2 seconds' }
        : shape === 'error-rate'
          ? { shape, ceilingPercent: 5, windowMs: 30000, minRequestCount: 20, text: 'below 5% over 30 seconds' }
          : { shape, windowMs: 30000, text: '30 seconds' },
    status: 'alive',
    state: 'healthy',
    faultOn: false,
    faultOnSince: null,
    caughtAfterMs: null,
    medianTimeToOpenMs: null,
    series: [1, null, 2],
    ...over,
  };
}

let checks: LabCheck[];
let timeToOpen: TimeToOpenView[];
let fetchMock: ReturnType<typeof vi.fn>;
let handle: HomeHandle | undefined;

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function lab(): unknown {
  return {
    takenAt: Date.now(),
    specs: ['demo-shop'],
    counts: { requirements: 3, checks: 3, alive: 3, violated: 0, waiting: 0, unobservable: 0, unbound: 0, parseErrors: 0, compileErrors: 0 },
    checks,
    events: [],
    spanIndicator: { receiving: true, lastSpanAt: Date.now() },
    timeToOpen,
    publicDemo: false,
  };
}

const noSamples: TimeToOpenView = {
  faultName: 'payment-failure',
  spec: 'demo-shop',
  criterion: '6.2',
  sampleCount: 0,
  newestSampleCount: 0,
};

function mount(): void {
  const doc = new DOMParser().parseFromString(
    `<body>${shellHtml('home')}<main id="main"><div class="site-main__inner"><h1>${HERO_NAME}</h1></div></main></body>`,
    'text/html',
  );
  document.body.replaceChildren(...Array.from(doc.body.childNodes).map((n) => document.importNode(n, true)));
}

let clipboard: { writeText: Mock<(data: string) => Promise<void>> };

async function start(config: SiteConfig, f: SiteFacts = facts()): Promise<void> {
  handle = startHome(document, { config, facts: f, fetchFn: fetchMock as unknown as typeof fetch, clipboard });
  await handle.settled();
}

/** The accessible name of an element from its text, leaving out aria-hidden subtrees, as assistive technology reads it. */
function accessibleName(node: Node): string {
  const parts: string[] = [];
  const walk = (n: Node): void => {
    if (n.nodeType === Node.TEXT_NODE) parts.push(n.textContent ?? '');
    if (n instanceof Element && n.getAttribute('aria-hidden') === 'true') return;
    n.childNodes.forEach(walk);
  };
  walk(node);
  return parts.join('').replace(/\s+/g, ' ').trim();
}

const figureKeys = (): string[] =>
  Array.from(document.querySelectorAll<HTMLElement>('.home-figure')).map((f) => f.dataset.figure ?? '');

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  mount();
  checks = [
    labCheck('demo-shop', '6.1', 'latency'),
    labCheck('demo-shop', '6.2', 'error-rate'),
    labCheck('demo-shop', '6.3', 'sequence', { responseSpanName: 'email.sent' }),
  ];
  timeToOpen = [noSamples];
  clipboard = { writeText: vi.fn(async (_data: string) => undefined) };
  fetchMock = vi.fn(async (path: string) => {
    if (path === LAB_PATH) return json(lab());
    if (path === FAULTS_PATH) return json({ faults: [] });
    throw new Error(`unexpected ${path}`);
  });
});

afterEach(() => {
  handle?.stop();
  handle = undefined;
  vi.useRealTimers();
});

describe('Home page', () => {
  it('has one h1 whose accessible name is the hero heading, with its pills and card hidden from it (21.9, 21.10)', async () => {
    await start({ publicDemo: false });
    const h1s = document.querySelectorAll('h1');
    expect(h1s).toHaveLength(1);
    expect(accessibleName(h1s[0]!)).toBe(HERO_NAME);
    expect(document.querySelector('[data-span-indicator]')?.textContent).toBe('Receiving traces');
    expect(h1s[0]!.querySelectorAll('.pill').length).toBeGreaterThan(0);
    for (const object of h1s[0]!.querySelectorAll('.home-hero__pills, .home-hero__card')) {
      expect(object.getAttribute('aria-hidden')).toBe('true');
    }
  });

  it('shows the sections of the reference in order, with the footer after main (15.1)', async () => {
    await start({ publicDemo: false });
    const inner = document.querySelector('#main .site-main__inner')!;
    expect(Array.from(inner.children).map((c) => c.className)).toEqual([
      'home-hero',
      'home-figures',
      'home-how',
      'home-preview',
      'home-break',
      'home-mcp',
    ]);
    expect(document.querySelectorAll('.home-step')).toHaveLength(4);
    expect(document.querySelector('#main + footer')).not.toBeNull();
  });

  it('shows the Site_Facts figures and leaves out the time to red without a sample (15.2, 15.11)', async () => {
    await start({ publicDemo: false });
    expect(figureKeys()).toEqual(['check-shapes', 'property-suites', 'mcp-tools']);
    const text = document.querySelector('.home-figures')!.textContent;
    expect(text).toContain('property-test suites');
    expect(text).toContain('53');
    expect(text).toContain('latency, error rate, sequence');
  });

  it('leaves out every figure that has no source value (15.4)', async () => {
    await start({ publicDemo: false }, facts({ mcpTools: [], checkShapes: [], propertySuiteCount: 0 }));
    expect(figureKeys()).toEqual([]);
    expect(document.querySelector<HTMLElement>('.home-figures')!.hidden).toBe(true);
  });

  it('shows the payment-failure median over its newest samples, labelled with the fault and sample count (15.3)', async () => {
    timeToOpen = [{ ...noSamples, sampleCount: 30, medianMs: 20000, newestSampleCount: 20, newestMedianMs: 15250 }];
    await start({ publicDemo: false });
    const figure = document.querySelector<HTMLElement>('[data-figure="time-to-red"]')!;
    expect(figure.querySelector('.home-figure__value')!.textContent).toBe('15.3 s');
    expect(figure.textContent).toContain('payment-failure');
    expect(figure.textContent).toContain('20 samples');
    expect(figureKeys()[0]).toBe('time-to-red');
  });

  it('builds steps one and two from demo-shop 6.2 when it is held (15.5, 15.6)', async () => {
    checks = [labCheck('other', '1.1', 'latency'), ...checks];
    await start({ publicDemo: false });
    const [one, two] = Array.from(document.querySelectorAll('.home-step'));
    expect(one!.querySelector('.home-step__source')!.textContent).toBe('.kiro/specs/demo-shop/requirements.md · line 92');
    expect(one!.querySelector('.home-step__requirement')!.textContent).toBe('requirement demo-shop 6.2');
    const code = two!.querySelector('.home-step__code')!.textContent!;
    expect(code).toContain('error rate');
    expect(code).toContain('payment.charge');
    expect(code).toContain('5% failing');
    expect(code).toContain('30 s, rolling');
    expect(code).toContain('20 calls');
  });

  it('falls back to the first Held_Check when 6.2 is not held', async () => {
    checks = [labCheck('other', '1.1', 'latency')];
    await start({ publicDemo: false });
    const one = document.querySelector('.home-step')!;
    expect(one.querySelector('.home-step__requirement')!.textContent).toBe('requirement other 1.1');
  });

  it('shows the fixture bugfix excerpt labelled as a test fixture example (15.7)', async () => {
    await start({ publicDemo: false });
    const four = document.querySelectorAll('.home-step')[3]!;
    expect(four.querySelector('.home-spec__source')!.textContent).toContain('test fixture test/fixtures/bugfix-golden/error-rate/bugfix.md');
    expect(four.querySelector('.home-spec__excerpt')!.textContent).toBe(bugfixExcerpt(EXCERPT));
    expect(bugfixExcerpt(EXCERPT)).toMatch(/^# Bugfix Requirements Document\n\n### Current Behavior.*\n1\.1 .*\n\n### Expected Behavior.*\n2\.1 /);
  });

  it('shows step three as a fixed placeholder with a Copy button and the ingest token note', async () => {
    await start({ publicDemo: false });
    const three = document.querySelectorAll('.home-step')[2]!;
    expect(three.querySelector('pre')!.textContent).toBe(EXPORTER_SETTING);
    expect(three.querySelector('.home-step__note')!.textContent).toContain(
      'OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer <token>"',
    );
    const copy = three.querySelector<HTMLButtonElement>('button')!;
    expect(copy.textContent).toBe('Copy');
    copy.click();
    await vi.waitFor(() => expect(document.querySelector('[data-live-region]')!.textContent).toBe('Copied'));
    expect(clipboard.writeText).toHaveBeenCalledWith(EXPORTER_SETTING);
    clipboard.writeText.mockRejectedValueOnce(new Error('denied'));
    copy.click();
    await vi.waitFor(() => expect(document.querySelector('[data-live-region]')!.textContent).toContain('selected'));
    expect(document.getSelection()!.toString()).toBe(EXPORTER_SETTING);
  });

  it('captions step four with the Kiro flow as plain text, with nothing that looks clickable', async () => {
    await start({ publicDemo: false });
    const four = document.querySelectorAll('.home-step')[3]!;
    expect(four.querySelector('.home-spec__caption')!.textContent).toBe(KIRO_CAPTION);
    expect(four.querySelectorAll('button, a, [role="tab"]')).toHaveLength(0);
  });

  it('previews every Held_Check with its state, under the Untrusted_Label (15.8)', async () => {
    checks[1] = { ...checks[1]!, status: 'violated', openViolationId: 7, openedAt: NOW - 60000, headline: '4 of 20 calls failed' };
    await start({ publicDemo: false });
    const cards = Array.from(document.querySelectorAll<HTMLElement>('.home-card'));
    expect(cards.map((c) => c.dataset.status)).toEqual(['alive', 'violated', 'alive']);
    expect(document.querySelector('.home-preview .untrusted-label')!.textContent).toBe(UNTRUSTED_LABEL);
    expect(cards[1]!.querySelector('.home-card__headline')!.textContent).toBe('4 of 20 calls failed');
    expect(cards[1]!.querySelector<HTMLAnchorElement>('a')!.getAttribute('href')).toBe('/autopsy/7');
    expect(cards[0]!.querySelector('svg[role="img"]')).not.toBeNull();
  });

  it('with Public_Demo off links the fault section to For judges and shows no switch (15.10)', async () => {
    await start({ publicDemo: false });
    const section = document.querySelector('.home-break')!;
    expect(section.querySelectorAll('[role="switch"]')).toHaveLength(0);
    expect(section.textContent).toContain(SWITCHES_OFF_STATEMENT);
    expect(section.querySelector<HTMLAnchorElement>('a[href="/judges"]')).not.toBeNull();
    expect(fetchMock.mock.calls.some(([p]) => String(p).startsWith(FAULTS_PATH))).toBe(false);
  });

  it('with Public_Demo on shows the three fault switches (15.10)', async () => {
    await start({ publicDemo: true });
    expect(document.querySelectorAll('.home-break [role="switch"]')).toHaveLength(3);
  });

  it('lists the MCP tools and shows Site_Links in the footer only when set (15.9, 14.10)', async () => {
    await start({ publicDemo: false });
    const names = Array.from(document.querySelectorAll('.home-mcp__name')).map((n) => n.textContent);
    expect(names).toEqual(['list_checks', 'write_bugfix_spec']);
    expect(Array.from(document.querySelectorAll('.home-mcp__desc')).map((d) => d.textContent)).toEqual([
      'Every compiled check',
      'A Kiro bugfix spec, on disk',
    ]);
    expect(toolLine('other_tool', 'Does a thing. More.')).toBe('Does a thing.');
    expect(toolLine('other_tool', `${'a'.repeat(60)}.`)).toBe(`${'a'.repeat(47)}…`);
    const footer = document.querySelector('footer')!;
    expect(footer.textContent).not.toContain('GitHub');
    handle!.stop();
    mount();
    await start({ publicDemo: false, githubUrl: 'https://example.org/repo' });
    const gh = document.querySelector<HTMLAnchorElement>('footer a[href="https://example.org/repo"]')!;
    expect(gh.rel).toBe('noopener noreferrer');
  });

  it('keys the figures to the facts passed in', () => {
    expect(keyFigures(facts(), undefined).map((f) => f.key)).toEqual(['check-shapes', 'property-suites', 'mcp-tools']);
  });
});

describe('Home exporter setting', () => {
  it('keeps the setting on one line from 768px up and lets it wrap below', () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../src/styles/home.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const wide = /(?:^|\})\s*\.home-step__code--env\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(wide).toMatch(/white-space\s*:\s*nowrap/);
    expect(wide).toMatch(/overflow-x\s*:\s*auto/);
    const narrow = /@media\s*\(max-width:\s*767px\)\s*\{\s*\.home-step__code--env\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(narrow).toMatch(/white-space\s*:\s*normal/);
  });
});
describe('Home hero spacing', () => {
  // The human's review decision, which wins over the design reference's 150px: both hero buttons stay on the first
  // screen, without scrolling, at 1440x900 and 1280x720. Measured with the top padding at 40px.
  it('keeps the desktop hero top padding at 40px or less, so both buttons stay on the first screen', () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../src/styles/home.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = /(?:^|\})\s*\.home-hero\s*\{([^}]*)\}/.exec(css);
    const padding = /(?:^|;)\s*padding\s*:\s*([^;]+)/.exec(rule?.[1] ?? '')?.[1]?.trim().split(/\s+/)[0] ?? '';
    expect(padding).toMatch(/^\d+px$/);
    expect(Number.parseInt(padding, 10)).toBeLessThanOrEqual(40);
  });
});
