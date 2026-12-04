import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { shellHtml } from '../build/shell.js';
import { autopsyRoute, startAutopsy, type AutopsyOptions } from '../src/autopsy/controller.js';
import { parseSuspectedArea } from '../src/autopsy/data.js';
import { NO_REPO_DIR_SENTENCE } from '../src/autopsy/render.js';
import { UNTRUSTED_LABEL } from '../src/render/text.js';

// A Rendered_Spec of the Bugfix_Writer for an error-rate Violation with no Repo_Dir.
const BUGFIX_MD = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'test', 'fixtures', 'bugfix-golden', 'error-rate', 'bugfix.md'),
  'utf8',
);
const OPENED = Date.UTC(2026, 10, 20, 23, 51, 35);
const T1 = 'd4764f16bae45af14e8f60302fd82547';
const T2 = '0272e4e59b4bac9993b83605e40631ca';

function item(id: number, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    violationId: id,
    checkId: `c-${id}`,
    specName: 'demo-shop',
    criterion: '6.2',
    openedAt: OPENED - id * 1000,
    reason: 'not the evaluator format',
    evidenceTraceCount: 2,
    evidenceSpanCount: 3,
    headline: `headline ${id}`,
    ...over,
  };
}

function spanView(traceId: string, n: number, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    traceId,
    spanId: n.toString(16).padStart(16, '0'),
    spanName: 'payment.charge',
    startTime: OPENED + n,
    endTime: OPENED + n + 40,
    durationMs: 40,
    status: 'ERROR',
    attributes: [],
    ...over,
  };
}

const DETAIL = {
  violation: {
    ...item(2),
    closedAt: OPENED + 60_000,
    reason: '20 of 20 "payment.charge" spans failed (100%) in a 30 s window covering span ends 1 to 2, above the 5% ceiling',
  },
  check: {
    checkId: 'c-2',
    shape: 'error-rate',
    specName: 'demo-shop',
    specPath: '.kiro/specs/demo-shop/requirements.md',
    criterion: '6.2',
    requirementText: 'THE payment gateway SHALL keep the failure rate of payment gateway calls below 5% over any 30-second window',
    held: true,
    threshold: { shape: 'error-rate', ceilingPercent: 5, windowMs: 30000, minRequestCount: 10, text: 'below 5% over 30 seconds' },
    bindings: [],
    lineNumber: 88,
  },
  evidenceTraceIds: [T1, T2],
  evidenceSpans: [spanView(T1, 1), spanView(T2, 2, { spanName: '<b>bold</b>' })],
  evidenceSpanTotal: 3,
  missingSpanKeys: [{ traceId: T2, spanId: 'aaaaaaaaaaaaaaaa' }],
  headline: '20 of 20 payment.charge calls failed in 30 s',
};

type Route = (url: string) => Response | Promise<Response>;
let routes: Map<string, Route>;
let fetchMock: ReturnType<typeof vi.fn>;

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

function mount(): void {
  const parsed = new DOMParser().parseFromString(
    `<body>${shellHtml('autopsy')}<main id="main"><div class="site-main__inner"><h1 class="page-title">Autopsies</h1></div></main></body>`,
    'text/html',
  );
  document.body.replaceChildren(...Array.from(parsed.body.childNodes).map((n) => document.importNode(n, true)));
}

async function open(pathname: string, options: AutopsyOptions = {}): Promise<void> {
  await startAutopsy(document, { fetchFn: fetchMock as unknown as typeof fetch, pathname, ...options }).settled();
}

const paths = (): string[] => fetchMock.mock.calls.map(([p]) => p as string);
const text = (selector: string): string => document.querySelector(selector)?.textContent ?? '';
const live = (): string => text('[data-live-region]');

beforeEach(() => {
  mount();
  routes = new Map();
  fetchMock = vi.fn(async (url: string) => {
    const path = url.split('?')[0]!;
    const route = routes.get(path);
    if (route === undefined) return json({ error: { message: 'not found' } }, 404);
    return route(url);
  });
});

describe('autopsyRoute', () => {
  it('accepts only a positive whole-number Violation_Id (7.12)', () => {
    expect(autopsyRoute('/autopsy')).toEqual({ kind: 'index' });
    expect(autopsyRoute('/autopsy/')).toEqual({ kind: 'index' });
    expect(autopsyRoute('/autopsy/2')).toEqual({ kind: 'page', id: 2 });
    for (const bad of ['/autopsy/abc', '/autopsy/0', '/autopsy/-1', '/autopsy/1.5', '/autopsy/02', '/autopsy/2/x', '/autopsy/99999999999999999999']) {
      expect(autopsyRoute(bad)).toEqual({ kind: 'not-found' });
    }
  });
});

describe('the Autopsy_Index', () => {
  it('lists Violations newest first with every field and loads more through nextCursor (7.2, 7.3)', async () => {
    const pages = [
      { items: [item(3), item(2, { closedAt: OPENED })], nextCursor: 'c/1+=' },
      { items: [item(1)] },
    ];
    routes.set('/site-api/v1/violations', () => json(pages.shift()));
    await open('/autopsy');

    expect(paths()).toEqual(['/site-api/v1/violations?limit=20']);
    const rows = (): HTMLElement[] => Array.from(document.querySelectorAll<HTMLElement>('.autopsy-row'));
    expect(rows().map((r) => r.dataset.violationId)).toEqual(['3', '2']);
    const second = rows()[1]!;
    expect(second.querySelector('a')!.getAttribute('href')).toBe('/autopsy/2');
    expect(second.querySelector('.autopsy-row__id')!.textContent).toBe('Violation 2');
    expect(second.querySelector('.autopsy-row__where')!.textContent).toBe('demo-shop 6.2');
    expect(second.querySelector('.state')!.textContent).toBe('Closed');
    expect(second.querySelector('.autopsy-row__times')!.textContent).toBe(
      'Opened 2026-11-20 23:51:33 UTC · closed 2026-11-20 23:51:35 UTC',
    );
    expect(second.querySelector('.autopsy-row__headline')!.textContent).toBe('headline 2');
    expect(rows()[0]!.querySelector('.state')!.textContent).toBe('Open');
    const label = document.querySelector<HTMLElement>('.untrusted-label')!;
    expect(label.textContent).toBe(UNTRUSTED_LABEL);
    expect(label.hidden).toBe(false);
    expect(document.querySelectorAll('h1')).toHaveLength(1);

    const more = document.querySelector<HTMLButtonElement>('.autopsy-more')!;
    expect(more.hidden).toBe(false);
    more.click();
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    expect(paths()[1]).toBe(`/site-api/v1/violations?limit=20&cursor=${encodeURIComponent('c/1+=')}`);
    expect(rows()[2]!.dataset.violationId).toBe('1');
    await vi.waitFor(() => expect(more.hidden).toBe(true));
  });

  it('states that nothing has been violated, linking to For judges only under Public_Demo (7.4)', async () => {
    routes.set('/site-api/v1/violations', () => json({ items: [] }));
    await open('/autopsy');
    expect(text('[data-empty]')).toBe('No requirement has been violated yet.');
    expect(document.querySelector('[data-empty] a')).toBeNull();

    mount();
    await open('/autopsy', { publicDemo: true });
    expect(document.querySelector('[data-empty] a')!.getAttribute('href')).toBe('/judges');
  });

  it('says when the list could not be loaded and offers a retry', async () => {
    routes.set('/site-api/v1/violations', () => json({ error: { message: 'data unavailable' } }, 503));
    await open('/autopsy');
    expect(text('[data-autopsy-status]')).toBe('The violations could not be loaded.');
    expect(document.querySelector<HTMLButtonElement>('.autopsy-more')!.textContent).toBe('Try again');
  });
});

describe('the Autopsy_Page', () => {
  function routeDetail(md: Response | (() => Response) = () => new Response(BUGFIX_MD, { status: 200 })): void {
    routes.set('/site-api/v1/violations/2', () => json(DETAIL));
    routes.set('/site-api/v1/violations/2/bugfix.md', typeof md === 'function' ? md : () => md);
    routes.set(`/site-api/v1/violations/2/traces/${T1}`, () =>
      json({ violationId: 2, traceId: T1, total: 1, items: [spanView(T1, 1)] }),
    );
  }

  it('states not found for `abc` without a request, and for an id not in the store (7.12)', async () => {
    await open('/autopsy/abc');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(text('[data-problem="not-found"]')).toMatch(/^This violation was not found/);
    expect(document.querySelector('[data-problem] a')!.getAttribute('href')).toBe('/autopsy');
    expect(document.querySelectorAll('h1')).toHaveLength(1);

    mount();
    await open('/autopsy/999');
    expect(paths()).toEqual(['/site-api/v1/violations/999']);
    expect(document.querySelector('[data-problem="not-found"]')).not.toBeNull();
  });

  it('labels the headline window and reads the figure from the latest window of an open Violation (7.5, 7.6)', async () => {
    const latestReason =
      '3 of 12 "payment.charge" spans failed (25%) in a 30 s window covering span ends ' +
      '2026-11-20T23:52:00.000Z to 2026-11-20T23:52:20.000Z, above the 5% ceiling';
    const { closedAt: _closed, ...openViolation } = DETAIL.violation;
    routeDetail();
    routes.set('/site-api/v1/violations/2', () =>
      json({
        ...DETAIL,
        violation: openViolation,
        headline: '3 of 12 payment.charge calls failed in 30 s',
        headlineWindow: 'latest',
        headlineAt: OPENED + 30_000,
        latestReason,
      }),
    );
    await open('/autopsy/2');
    expect(text('.autopsy-hero__window')).toBe('Latest window, evaluated 2026-11-20 23:52:05 UTC');
    expect(text('.autopsy-figure__value')).toBe('25%');
    expect(text('.autopsy-hero__headline')).toBe('3 of 12 payment.charge calls failed in 30 s');
    const reasons = Array.from(document.querySelectorAll('.autopsy-hero__reason-text')).map((p) => p.textContent);
    expect(reasons).toEqual([latestReason, DETAIL.violation.reason]);
  });

  it('labels the headline of a closed Violation as from when it opened', async () => {
    routeDetail();
    await open('/autopsy/2');
    expect(text('.autopsy-hero__window')).toBe('When it opened');
  });

  it('shows a load error with a link back to the index (7.11)', async () => {
    routes.set('/site-api/v1/violations/2', () => json({ error: { message: 'data unavailable' } }, 503));
    await open('/autopsy/2');
    expect(text('[data-problem="error"]')).toMatch(/could not be loaded \(the server answered 503\)/);
    expect(document.querySelector('[data-problem] a')!.getAttribute('href')).toBe('/autopsy');
  });

  it('shows every field, the headline figure beside the threshold, the evidence and the missing keys (7.5 to 7.8)', async () => {
    routeDetail();
    await open('/autopsy/2');

    expect(document.querySelectorAll('h1')).toHaveLength(1);
    expect(text('h1')).toBe('Violation 2 · demo-shop 6.2');
    expect(text('.autopsy-figure__value')).toBe('100%');
    expect(text('.autopsy-figure__caption')).toBe('of calls failed · ceiling 5%');
    expect(text('.autopsy-hero__headline')).toBe('20 of 20 payment.charge calls failed in 30 s');
    expect(text('.autopsy-hero__reason-text')).toBe(DETAIL.violation.reason);
    expect(text('.autopsy-hero__requirement')).toBe(DETAIL.check.requirementText);
    expect(text('.autopsy-hero__text .untrusted-label')).toBe(UNTRUSTED_LABEL);
    const facts = Array.from(document.querySelectorAll('.autopsy-fact')).map((f) => f.textContent);
    expect(facts).toEqual([
      'Specdemo-shop',
      'Criterion6.2',
      'Spec path.kiro/specs/demo-shop/requirements.md:88',
      'StateClosed',
      'Opened2026-11-20 23:51:33 UTC',
      'Closed2026-11-20 23:52:35 UTC',
    ]);

    expect(text('[data-evidence-count]')).toBe('2 of 2 traces · 2 of 3 evidence spans listed');
    const traces = Array.from(document.querySelectorAll('.trace-row'));
    expect(traces.map((t) => t.querySelector('.trace-row__id')!.textContent)).toEqual([T1, T2]);
    expect(traces[1]!.querySelector('.trace-row__spans')!.textContent).toBe('<b>bold</b> · ERROR');
    expect(document.querySelector('.trace-row b')).toBeNull();
    expect(text('[data-missing] .autopsy-note')).toBe('1 evidence span is no longer stored:');
    expect(text('.autopsy-missing__key')).toBe(`trace ${T2} span aaaaaaaaaaaaaaaa`);

    // The first trace is drawn with its Evidence_Span marked (8.1, 8.2).
    expect(traces[0]!.getAttribute('aria-pressed')).toBe('true');
    expect(text('#autopsy-trace-title')).toBe('Trace 1');
    expect(document.querySelectorAll('.waterfall__row--evidence')).toHaveLength(1);
  });

  it('shows 5 evidence traces until "Show all" and explains a trace with no listed evidence span', async () => {
    const ids = Array.from({ length: 7 }, (_, i) => `${i}`.padStart(32, 'a'));
    routes.set('/site-api/v1/violations/2', () =>
      json({ ...DETAIL, evidenceTraceIds: ids, evidenceSpans: [spanView(ids[0]!, 1)], evidenceSpanTotal: 7, missingSpanKeys: [{ traceId: ids[1], spanId: 'b'.repeat(16) }] }),
    );
    routes.set('/site-api/v1/violations/2/bugfix.md', () => new Response(BUGFIX_MD));
    await open('/autopsy/2');

    const visible = (): number => Array.from(document.querySelectorAll('.trace-list li')).filter((li) => !(li as HTMLElement).hidden).length;
    expect(visible()).toBe(5);
    expect(text('[data-evidence-count]')).toMatch(/^5 of 7 traces/);
    const rows = document.querySelectorAll('.trace-row');
    expect(rows[1]!.querySelector('.trace-row__note')!.textContent).toBe('Its evidence spans are no longer stored.');
    expect(rows[2]!.querySelector('.trace-row__note')!.textContent).toBe('Its evidence spans are past the first 1 listed; select the row to draw the trace.');

    const all = document.querySelector<HTMLButtonElement>('[data-show-all-traces]')!;
    expect(all.textContent).toBe('Show all 7');
    all.click();
    expect(visible()).toBe(7);
    expect(text('[data-evidence-count]')).toMatch(/^7 of 7 traces/);
    expect(document.querySelector('[data-show-all-traces]')).toBeNull();
    expect(document.activeElement).toBe(rows[5]);
  });

  it('shows the no-Repo_Dir sentence and the Search_Terms, the preview and the MCP call (7.10, 9.5, 9.6)', async () => {
    routeDetail();
    await open('/autopsy/2');
    expect(document.querySelector('[data-area]')!.getAttribute('data-area')).toBe('no-repo-dir');
    expect(text('[data-area] .autopsy-note')).toBe(NO_REPO_DIR_SENTENCE);
    expect(text('.area-terms__label')).toBe('Search terms');
    expect(text('.area-terms__value')).toBe('payment.charge');
    expect(text('.autopsy-hero__reason-label')).toBe('Reason');
    expect(text('[data-preview]')).toBe(BUGFIX_MD);
    expect(document.querySelector('[data-preview]')!.previousElementSibling!.textContent).toBe(UNTRUSTED_LABEL);
    expect(text('.autopsy-spec__mcp-call')).toBe('write_bugfix_spec { "violationId": 2 }');
  });

  it('lists matching files with lines and terms when a Repo_Dir was searched (7.9)', () => {
    const md = BUGFIX_MD.replace(
      /## Suspected Area[\s\S]*$/,
      '## Suspected Area\n\nSpecHunter searched.\n\nSearch terms and matches:\n\n```json\n' +
        JSON.stringify({ terms: ['payment.charge'], files: [{ path: 'src/payment.ts', matches: [{ line: 57, term: 'payment.charge' }] }], stoppedAtLimit: false }) +
        '\n```\n',
    );
    expect(parseSuspectedArea(md)).toEqual({
      kind: 'searched',
      terms: ['payment.charge'],
      files: [{ path: 'src/payment.ts', matches: [{ line: 57, term: 'payment.charge' }] }],
      stoppedAtLimit: false,
    });
    expect(parseSuspectedArea('# no area')).toBeUndefined();
  });

  it('states 1 of 201 spans left out using the trace route total (8.3)', async () => {
    routeDetail();
    routes.set(`/site-api/v1/violations/2/traces/${T1}`, () =>
      json({ violationId: 2, traceId: T1, total: 201, items: Array.from({ length: 200 }, (_, i) => spanView(T1, i)), nextCursor: 'more' }),
    );
    await open('/autopsy/2');
    expect(paths()).toContain(`/site-api/v1/violations/2/traces/${T1}?limit=200`);
    expect(document.querySelectorAll('.waterfall__row')).toHaveLength(200);
    expect(text('[data-waterfall-count]')).toBe('The first 200 of 201 spans in start-time order; 1 left out');
  });

  it('copies the preview and announces "Copied" (9.3)', async () => {
    routeDetail();
    const writeText = vi.fn(async () => undefined);
    await open('/autopsy/2', { clipboard: { writeText } });
    document.querySelector<HTMLButtonElement>('[data-action="copy"]')!.click();
    await vi.waitFor(() => expect(live()).toBe('Copied'));
    expect(writeText).toHaveBeenCalledWith(BUGFIX_MD);
  });

  it('selects the preview and states the failure when copying fails (9.4)', async () => {
    routeDetail();
    const writeText = vi.fn(async () => {
      throw new Error('denied');
    });
    await open('/autopsy/2', { clipboard: { writeText } });
    document.querySelector<HTMLButtonElement>('[data-action="copy"]')!.click();
    await vi.waitFor(() => expect(text('[data-spec-result]')).toMatch(/^Copying failed/));
    expect(document.getSelection()!.toString()).toBe(BUGFIX_MD);
    expect(document.activeElement).toBe(document.querySelector('[data-preview]'));
    expect(live()).toMatch(/^Copying failed/);
  });

  it('downloads the Spec_Archive and bugfix.md, and states the wait on 429 (9.1, 9.2)', async () => {
    routeDetail();
    let limited = false;
    routes.set('/site-api/v1/violations/2/bugfix.zip', () =>
      limited
        ? json({ error: { message: 'too many' } }, 429, { 'Retry-After': '17' })
        : new Response(new Uint8Array([80, 75, 3, 4]), {
            headers: { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="demo-shop-6-2-violation-2.zip"' },
          }),
    );
    routes.set('/site-api/v1/violations/2/bugfix.md', () =>
      new Response(BUGFIX_MD, { headers: { 'Content-Disposition': 'attachment; filename="../evil.md"' } }),
    );
    const saveFile = vi.fn();
    await open('/autopsy/2', { saveFile });

    document.querySelector<HTMLButtonElement>('[data-action="zip"]')!.click();
    await vi.waitFor(() => expect(saveFile).toHaveBeenCalledTimes(1));
    expect(saveFile.mock.calls[0]![1]).toBe('demo-shop-6-2-violation-2.zip');
    expect((saveFile.mock.calls[0]![0] as Blob).size).toBe(4);

    // A file name the page did not expect is replaced by one built from the Violation_Id.
    document.querySelector<HTMLButtonElement>('[data-action="md"]')!.click();
    await vi.waitFor(() => expect(saveFile).toHaveBeenCalledTimes(2));
    expect(saveFile.mock.calls[1]![1]).toBe('violation-2-bugfix.md');

    limited = true;
    document.querySelector<HTMLButtonElement>('[data-action="zip"]')!.click();
    await vi.waitFor(() => expect(text('[data-spec-result]')).toBe('Too many bugfix spec requests from this address. Try again in 17 s.'));
    expect(saveFile).toHaveBeenCalledTimes(2);
  });

  it('disables the downloads when the check has no stored definition (409)', async () => {
    routeDetail(() => json({ error: { message: 'no stored definition' } }, 409));
    await open('/autopsy/2');
    expect(text('[data-preview]')).toMatch(/no stored definition/);
    expect(document.querySelector<HTMLButtonElement>('[data-action="zip"]')!.disabled).toBe(true);
    expect(document.querySelector<HTMLButtonElement>('[data-action="copy"]')!.disabled).toBe(true);
    expect(document.querySelector('[data-area]')!.getAttribute('data-area')).toBe('unavailable');
  });
});
