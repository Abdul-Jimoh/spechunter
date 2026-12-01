/**
 * The Autopsy pages. `/autopsy` is the Autopsy_Index (interface 7.1 to 7.4); `/autopsy/<Violation_Id>` is the
 * Autopsy_Page (7.5 to 7.12) with its Waterfall (R8) and the bugfix handoff (9.1 to 9.6). Both are served by
 * `autopsy.html`, so the page reads which one it is from the path.
 */
import { announce } from '../shell/live.js';
import { layoutWaterfall, renderWaterfall, WATERFALL_LIMIT, type DrawnSpan } from '../render/waterfall.js';
import { setText, untrustedLabel } from '../render/text.js';
import {
  parseSuspectedArea,
  parseTracePage,
  parseViolationDetail,
  parseViolationPage,
  plain,
  VIOLATIONS_PATH,
  type SpanView,
  type ViolationDetail,
} from './data.js';
import {
  backLink,
  INDEX_PATH,
  mcpCall,
  node,
  renderArea,
  renderAutopsyHero,
  renderEvidence,
  renderIndexEmpty,
  renderIndexRow,
  renderPageProblem,
} from './render.js';

export const REQUEST_TIMEOUT_MS = 10000;
export const INDEX_PAGE_SIZE = 20;
// Trace ids as the OTLP receiver stores them; any other value is not put into a request path.
const TRACE_ID = /^[0-9a-f]{32}$/;
const DOWNLOAD_NAME = /^[a-z0-9][a-z0-9-]*(\.zip|-bugfix\.md)$/;

export type AutopsyRoute = { kind: 'index' } | { kind: 'page'; id: number } | { kind: 'not-found' };

/** The route of an `/autopsy` path. Only a positive whole number is a Violation_Id (interface 7.12). */
export function autopsyRoute(pathname: string): AutopsyRoute {
  const rest = pathname.replace(/^\/autopsy/, '').replace(/\/+$/, '');
  if (rest === '') return { kind: 'index' };
  const m = /^\/([1-9][0-9]*)$/.exec(rest);
  const id = m === null ? NaN : Number(m[1]);
  return Number.isSafeInteger(id) ? { kind: 'page', id } : { kind: 'not-found' };
}

export interface AutopsyOptions {
  fetchFn?: typeof fetch;
  pathname?: string;
  publicDemo?: boolean;
  clipboard?: Pick<Clipboard, 'writeText'>;
  /** Hands a downloaded file to the browser; the default clicks a link to an object URL. */
  saveFile?: (blob: Blob, name: string) => void;
}

export interface AutopsyHandle {
  /** Resolves when every request started so far has been handled. */
  settled(): Promise<void>;
}

class HttpError extends Error {
  constructor(readonly status: number, readonly retryAfter?: string) {
    super(`answered ${status}`);
  }
}

function defaultSaveFile(doc: Document): (blob: Blob, name: string) => void {
  return (blob, name) => {
    const url = URL.createObjectURL(blob);
    const a = doc.createElement('a');
    a.href = url;
    a.download = name;
    a.hidden = true;
    doc.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
}

function innerOf(doc: Document): { inner: HTMLElement; h1: HTMLElement } {
  const inner = doc.querySelector<HTMLElement>('#main .site-main__inner');
  if (inner === null) throw new Error('Autopsy needs main#main > .site-main__inner');
  const h1 = inner.querySelector('h1') ?? Object.assign(doc.createElement('h1'), { className: 'page-title' });
  return { inner, h1 };
}

export function startAutopsy(doc: Document = document, options: AutopsyOptions = {}): AutopsyHandle {
  const fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
  const pending = new Set<Promise<unknown>>();
  const track = <T>(p: Promise<T>): Promise<T> => {
    pending.add(p);
    void p.finally(() => pending.delete(p)).catch(() => undefined);
    return p;
  };

  async function request(path: string, accept: string): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetchFn(path, { headers: { Accept: accept }, signal: controller.signal });
      if (!response.ok) throw new HttpError(response.status, response.headers.get('Retry-After') ?? undefined);
      return response;
    } finally {
      clearTimeout(timer);
    }
  }
  const getJson = async (path: string): Promise<unknown> => (await request(path, 'application/json')).json();

  const route = autopsyRoute(options.pathname ?? doc.location?.pathname ?? INDEX_PATH);
  const { inner, h1 } = innerOf(doc);
  if (route.kind === 'index') startIndex();
  else if (route.kind === 'not-found') showProblem('not-found');
  else startPage(route.id);

  function showProblem(kind: 'not-found' | 'error', detail?: string): void {
    h1.className = 'page-title';
    h1.textContent = kind === 'not-found' ? 'Violation not found' : 'Autopsy unavailable';
    inner.replaceChildren(backLink(doc), h1, renderPageProblem(doc, kind, detail));
  }

  // ---------------------------------------------------------------- Autopsy_Index

  function startIndex(): void {
    h1.textContent = 'Autopsies';
    const hero = node(doc, 'section', 'autopsy-index__hero');
    hero.append(node(doc, 'span', 'pill', 'Every violation, newest first'), h1);
    const status = node(doc, 'p', 'autopsy-status', 'Loading the violations…');
    status.dataset.autopsyStatus = 'loading';
    const label = untrustedLabel(doc);
    label.hidden = true;
    const list = node(doc, 'ol', 'autopsy-list');
    const more = node(doc, 'button', 'btn btn--ink autopsy-more', 'More');
    more.type = 'button';
    more.hidden = true;
    inner.replaceChildren(hero, status, label, list, more);

    let cursor: string | undefined;
    let loading = false;

    const load = async (): Promise<void> => {
      if (loading) return;
      loading = true;
      more.disabled = true;
      const query = `?limit=${INDEX_PAGE_SIZE}${cursor === undefined ? '' : `&cursor=${encodeURIComponent(cursor)}`}`;
      try {
        const page = parseViolationPage(await getJson(`${VIOLATIONS_PATH}${query}`));
        if (page === undefined) throw new Error('unexpected answer');
        const first = list.children.length === 0;
        for (const item of page.items) list.append(renderIndexRow(doc, item));
        cursor = page.nextCursor;
        more.hidden = cursor === undefined;
        status.dataset.autopsyStatus = 'ready';
        if (list.children.length === 0) {
          status.replaceChildren(renderIndexEmpty(doc, options.publicDemo === true));
          status.dataset.autopsyStatus = 'empty';
        } else {
          status.textContent = '';
          label.hidden = false;
          if (!first) announce(doc, `${page.items.length} more ${page.items.length === 1 ? 'violation' : 'violations'} loaded.`);
        }
      } catch {
        status.dataset.autopsyStatus = 'error';
        status.textContent =
          list.children.length === 0 ? 'The violations could not be loaded.' : 'More violations could not be loaded.';
        more.hidden = false;
        more.textContent = list.children.length === 0 ? 'Try again' : 'More';
        announce(doc, status.textContent);
      } finally {
        loading = false;
        more.disabled = false;
        if (list.children.length > 0 && cursor !== undefined) more.textContent = 'More';
      }
    };
    more.addEventListener('click', () => void track(load()));
    void track(load());
  }

  // ---------------------------------------------------------------- Autopsy_Page

  function startPage(id: number): void {
    h1.textContent = `Violation ${id}`;
    const status = node(doc, 'p', 'autopsy-status', `Loading violation ${id}…`);
    status.dataset.autopsyStatus = 'loading';
    inner.replaceChildren(backLink(doc), h1, status);
    void track(
      getJson(`${VIOLATIONS_PATH}/${id}`).then(
        (body) => {
          const detail = parseViolationDetail(body);
          if (detail === undefined) showProblem('error', 'unexpected answer');
          else showPage(id, detail);
        },
        (error: unknown) => {
          if (error instanceof HttpError && error.status === 404) showProblem('not-found');
          else showProblem('error', error instanceof HttpError ? `the server answered ${error.status}` : 'no answer');
        },
      ),
    );
  }

  function showPage(id: number, detail: ViolationDetail): void {
    doc.title = `Violation ${id} · Autopsies · SpecHunter`;
    const hero = renderAutopsyHero(doc, detail, h1);

    const waterfall = node(doc, 'section', 'autopsy-card');
    waterfall.setAttribute('aria-labelledby', 'autopsy-trace-title');
    const traceTitle = node(doc, 'h2', 'autopsy-card__title', 'Trace');
    traceTitle.id = 'autopsy-trace-title';
    const traceBody = node(doc, 'div', 'autopsy-card__body');
    waterfall.append(traceTitle, traceBody);
    waterfall.hidden = true;

    const evidence = renderEvidence(doc, detail, (i) => selectTrace(i));

    const area = node(doc, 'section', 'autopsy-section');
    area.setAttribute('aria-labelledby', 'autopsy-area-title');
    const areaTitle = node(doc, 'h2', 'autopsy-section__title', 'Suspected area');
    areaTitle.id = 'autopsy-area-title';
    let areaBody = renderArea(doc, { kind: 'loading' });
    area.append(areaTitle, areaBody);
    const setArea = (next: HTMLElement): void => {
      areaBody.replaceWith(next);
      areaBody = next;
    };

    const main = node(doc, 'div', 'autopsy-main');
    main.append(evidence, waterfall, area);
    const panel = specPanel(id, (outcome) => {
      if (outcome.kind === 'text') {
        const parsed = parseSuspectedArea(outcome.text);
        setArea(renderArea(doc, parsed ?? { kind: 'unavailable', message: 'The suspected area could not be read from the bugfix spec.' }));
      } else setArea(renderArea(doc, { kind: 'unavailable', message: outcome.message }));
    });
    const grid = node(doc, 'div', 'autopsy-grid');
    grid.append(main, panel);
    inner.replaceChildren(backLink(doc), hero, grid);

    let selected = -1;
    let drawSeq = 0;
    function selectTrace(index: number): void {
      const traceId = detail.evidenceTraceIds[index];
      if (traceId === undefined) return;
      selected = index;
      const seq = ++drawSeq;
      for (const b of evidence.querySelectorAll<HTMLButtonElement>('button[data-trace-index]')) {
        b.setAttribute('aria-pressed', String(b.dataset.traceIndex === String(selected)));
      }
      waterfall.hidden = false;
      traceTitle.textContent = `Trace ${index + 1}`;
      const id = plain(traceId);
      if (typeof traceId !== 'string' || !TRACE_ID.test(id)) {
        traceBody.replaceChildren(node(doc, 'p', 'autopsy-note', 'This trace id is not in the stored form, so its spans cannot be read.'));
        return;
      }
      traceBody.replaceChildren(node(doc, 'p', 'autopsy-note', 'Loading the spans…'));
      void track(
        loadTrace(detail.violation.violationId, id).then(
          ({ spans, total }) => {
            if (seq !== drawSeq) return;
            const evidenceKeys = new Set(detail.evidenceSpans.map((s) => `${plain(s.traceId)}:${plain(s.spanId)}`));
            const drawn: DrawnSpan[] = spans.map((s) => drawnSpan(s, evidenceKeys.has(`${id}:${plain(s.spanId)}`)));
            traceBody.replaceChildren(renderWaterfall(doc, layoutWaterfall(drawn, { limit: WATERFALL_LIMIT, total }), Math.max(total, drawn.length)));
          },
          (error: unknown) => {
            if (seq !== drawSeq) return;
            traceBody.replaceChildren(
              node(
                doc,
                'p',
                'autopsy-note',
                error instanceof HttpError && error.status === 404
                  ? 'This trace is no longer stored.'
                  : 'The spans of this trace could not be loaded.',
              ),
            );
          },
        ),
      );
    }
    if (detail.evidenceTraceIds.length > 0) selectTrace(0);
  }

  /** The first Waterfall_Limit spans of a trace in start-time order, across pages when a page ended early. */
  async function loadTrace(violationId: number, traceId: string): Promise<{ spans: SpanView[]; total: number }> {
    const spans: SpanView[] = [];
    let cursor: string | undefined;
    let total: number | undefined;
    do {
      const query = `?limit=${WATERFALL_LIMIT - spans.length}${cursor === undefined ? '' : `&cursor=${encodeURIComponent(cursor)}`}`;
      const page = parseTracePage(await getJson(`${VIOLATIONS_PATH}/${violationId}/traces/${traceId}${query}`));
      if (page === undefined) throw new Error('unexpected answer');
      spans.push(...page.items);
      total ??= page.total;
      cursor = page.nextCursor;
      if (page.items.length === 0) break;
    } while (cursor !== undefined && spans.length < WATERFALL_LIMIT);
    return { spans, total: total ?? spans.length + (cursor === undefined ? 0 : 1) };
  }

  function drawnSpan(s: SpanView, evidence: boolean): DrawnSpan {
    return {
      spanId: plain(s.spanId),
      ...(s.parentSpanId !== undefined && { parentSpanId: plain(s.parentSpanId) }),
      startTime: s.startTime,
      endTime: s.endTime,
      durationMs: s.durationMs,
      name: s.spanName,
      status: s.status,
      evidence,
    };
  }

  // ---------------------------------------------------------------- Bugfix handoff

  type PreviewOutcome = { kind: 'text'; text: string } | { kind: 'failed'; message: string };

  function failureMessage(error: unknown, what: string): string {
    if (error instanceof HttpError) {
      if (error.status === 409) return 'The check of this violation has no stored definition, so no bugfix spec can be written for it.';
      if (error.status === 429) {
        const s = Number(error.retryAfter);
        return `Too many bugfix spec requests from this address. Try again in ${Number.isFinite(s) && s > 0 ? `${Math.ceil(s)} s` : 'a minute'}.`;
      }
      if (error.status === 404) return 'This violation is no longer stored.';
      return `The ${what} could not be loaded: the server answered ${error.status}.`;
    }
    return `The ${what} could not be loaded: the server did not answer.`;
  }

  function specPanel(id: number, onPreview: (outcome: PreviewOutcome) => void): HTMLElement {
    const aside = node(doc, 'aside', 'autopsy-spec');
    aside.setAttribute('aria-labelledby', 'autopsy-spec-title');
    const top = node(doc, 'div', 'autopsy-spec__top');
    const title = node(doc, 'h2', 'autopsy-spec__title', 'Hand it to Kiro.');
    title.id = 'autopsy-spec-title';
    const write = node(doc, 'button', 'btn btn--accent autopsy-spec__write', 'Write bugfix spec');
    write.type = 'button';
    write.dataset.action = 'zip';
    const download = node(doc, 'button', 'btn btn--ghost', 'Download');
    download.type = 'button';
    download.dataset.action = 'md';
    const copy = node(doc, 'button', 'btn btn--ghost', 'Copy');
    copy.type = 'button';
    copy.dataset.action = 'copy';
    copy.disabled = true;
    const pair = node(doc, 'div', 'autopsy-spec__pair');
    pair.append(download, copy);
    const result = node(doc, 'p', 'autopsy-spec__result');
    result.dataset.specResult = '';
    top.append(
      node(doc, 'span', 'pill pill--light', 'Kiro bugfix spec'),
      title,
      node(doc, 'p', 'autopsy-spec__lede', 'Written from this violation. Open it in Kiro and continue to design and tasks.'),
      write,
      pair,
      result,
    );

    const previewWrap = node(doc, 'div', 'autopsy-spec__preview');
    const label = untrustedLabel(doc);
    const pre = node(doc, 'pre', 'autopsy-spec__text telemetry', 'Loading the bugfix spec…');
    pre.dataset.preview = '';
    pre.tabIndex = 0;
    pre.setAttribute('aria-label', 'bugfix.md preview');
    previewWrap.append(label, pre);

    const mcp = node(doc, 'div', 'autopsy-spec__mcp');
    mcp.append(node(doc, 'span', 'autopsy-spec__mcp-label', 'Or from Kiro, over MCP'), node(doc, 'code', 'autopsy-spec__mcp-call', mcpCall(id)));
    aside.append(top, previewWrap, mcp);

    let previewText: string | undefined;
    const say = (message: string, kind: 'ok' | 'error'): void => {
      result.textContent = message;
      result.dataset.specResult = kind;
      announce(doc, message);
    };

    void track(
      request(`${VIOLATIONS_PATH}/${id}/bugfix.md`, 'text/markdown')
        .then((r) => r.text())
        .then(
          (text) => {
            previewText = text;
            setText(pre, text);
            copy.disabled = false;
            onPreview({ kind: 'text', text });
          },
          (error: unknown) => {
            const message = failureMessage(error, 'bugfix spec');
            pre.textContent = message;
            if (error instanceof HttpError && error.status === 409) {
              write.disabled = true;
              download.disabled = true;
            }
            onPreview({ kind: 'failed', message });
          },
        ),
    );

    const save = options.saveFile ?? defaultSaveFile(doc);
    const fetchFile = async (format: 'zip' | 'md', button: HTMLButtonElement): Promise<void> => {
      button.disabled = true;
      try {
        const response = await request(`${VIOLATIONS_PATH}/${id}/bugfix.${format}`, format === 'zip' ? 'application/zip' : 'text/markdown');
        const disposition = /filename="([^"]*)"/.exec(response.headers.get('Content-Disposition') ?? '')?.[1];
        const fallback = format === 'zip' ? `violation-${id}.zip` : `violation-${id}-bugfix.md`;
        const name = disposition !== undefined && DOWNLOAD_NAME.test(disposition) ? disposition : fallback;
        save(await response.blob(), name);
        say(format === 'zip' ? `Downloaded ${name}. Unzip it at the root of your repository.` : `Downloaded ${name}.`, 'ok');
      } catch (error) {
        say(failureMessage(error, 'bugfix spec'), 'error');
      } finally {
        button.disabled = false;
      }
    };
    write.addEventListener('click', () => void track(fetchFile('zip', write)));
    download.addEventListener('click', () => void track(fetchFile('md', download)));

    copy.addEventListener('click', () => {
      if (previewText === undefined) return;
      const clipboard = options.clipboard ?? doc.defaultView?.navigator.clipboard;
      const copied = clipboard === undefined ? Promise.reject(new Error('no clipboard')) : clipboard.writeText(previewText);
      void track(
        copied.then(
          () => say('Copied', 'ok'),
          () => {
            // Focus first: moving focus afterwards can collapse the selection.
            pre.focus();
            const selection = doc.getSelection();
            const range = doc.createRange();
            range.selectNodeContents(pre);
            selection?.removeAllRanges();
            selection?.addRange(range);
            say('Copying failed. The preview text is selected; copy it with Ctrl+C or Cmd+C.', 'error');
          },
        ),
      );
    });
    return aside;
  }

  return {
    settled: async () => {
      while (pending.size > 0) await Promise.allSettled([...pending]);
    },
  };
}
