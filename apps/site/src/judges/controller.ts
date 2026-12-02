/**
 * The For judges page (interface 14): the three-step tour, the fault switches or the off statement, the
 * Time_To_Open figures from the Lab_Snapshot, the "Built in Kiro" section from the Site_Facts and the Site_Links.
 */
import type { SiteFacts } from '../facts/types.js';
import { LAB_PATH, parseLabSnapshot, violationIdSegment, type CheckShape, type LabSnapshot } from '../lab/snapshot.js';
import {
  FAULT_NAMES,
  shapeKey,
  faultLabels,
  startFaultSwitches,
  type FaultName,
  type FaultSwitches,
  type FaultView,
} from '../render/fault-switch.js';
import type { SiteConfig } from '../shell/config.js';
import { announce } from '../shell/live.js';
import { setSpanIndicator } from '../shell/span-indicator.js';

export const JUDGES_LAB_POLL_MS = 2000;
const REQUEST_TIMEOUT_MS = 5000;

/** The `curl` command of `demo/shop/README.md` that turns a fault on with `SHOP_ADMIN_TOKEN` (interface 14.3). */
export const SHOP_CURL_COMMAND =
  'curl -X PUT -H "Authorization: Bearer $SHOP_ADMIN_TOKEN" -H "Content-Type: application/json" \\\n' +
  '  -d \'{"enabled": true}\' http://127.0.0.1:3000/admin/faults/slow-db';

export const SWITCHES_OFF_STATEMENT = 'The public fault switches are off on this server.';
export const DIRECT_FAULTS_NOTE =
  "Faults switched on the shop's own admin endpoint are not in The Lab's events feed: the hunt server records only the switches pressed on this site.";

const WAIT_BY_SHAPE: Record<CheckShape, string> = {
  latency: 'its latency requirement turns red once the first slow call has been evaluated, after the hunt waits for late spans',
  'error-rate': "its error-rate requirement turns red once failures fill enough of the check's window to pass the ceiling",
  sequence: "its sequence requirement turns red once a trigger has gone unanswered for the check's whole window",
};
const WAIT_UNKNOWN = 'its requirement turns red once the hunt has evaluated enough of the broken traffic';

export interface JudgesOptions {
  config: SiteConfig;
  facts: SiteFacts;
  fetchFn?: typeof fetch;
}

export interface JudgesHandle {
  settled(): Promise<void>;
  stop(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const e = doc.createElement(tag);
  if (className !== undefined) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

function link(doc: Document, href: string, className: string, text: string, outside = false): HTMLAnchorElement {
  const a = el(doc, 'a', className, text);
  a.href = href;
  if (outside) a.rel = 'noopener noreferrer';
  return a;
}

export function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

/** The Held_Check a Fault_Map entry names, from the Lab_Snapshot. */
function checkFor(snapshot: LabSnapshot, spec: string, criterion: string) {
  return snapshot.checks.find((c) => c.specName === spec && c.criterion === criterion);
}

/** One line per Fault_Name: the median Time_To_Open with its sample count, or the wait without a figure (14.5, 14.6). */
export function renderWaits(doc: Document, snapshot: LabSnapshot | undefined): HTMLElement {
  const list = el(doc, 'ul', 'judges-waits');
  for (const name of FAULT_NAMES) {
    const item = el(doc, 'li', 'judges-waits__item');
    item.dataset.fault = name;
    const figure = snapshot?.timeToOpen.find((t) => t.faultName === name);
    const check = figure === undefined || snapshot === undefined ? undefined : checkFor(snapshot, figure.spec, figure.criterion);
    item.append(el(doc, 'span', 'judges-waits__name', name));
    if (figure !== undefined && figure.sampleCount > 0 && figure.medianMs !== undefined) {
      const samples = `${figure.sampleCount} ${figure.sampleCount === 1 ? 'sample' : 'samples'}`;
      item.append(
        el(doc, 'span', 'judges-waits__figure', `median ${formatSeconds(figure.medianMs)} to red`),
        el(doc, 'span', 'judges-waits__samples', `over ${samples} on this server`),
      );
    } else {
      const wait = check === undefined ? WAIT_UNKNOWN : WAIT_BY_SHAPE[check.shape];
      item.append(el(doc, 'span', 'judges-waits__text', `Not timed on this server yet; ${wait}.`));
    }
    list.append(item);
  }
  return list;
}

/** The "Built in Kiro" section from the Site_Facts (14.7, 14.8). */
export function renderBuiltInKiro(doc: Document, facts: SiteFacts): HTMLElement {
  const section = el(doc, 'section', 'judges-kiro');
  section.setAttribute('aria-labelledby', 'judges-kiro-title');
  const head = el(doc, 'div', 'judges-kiro__head');
  const h2 = el(doc, 'h2', 'judges-kiro__title', 'Built in Kiro, end to end.');
  h2.id = 'judges-kiro-title';
  head.append(h2, el(doc, 'span', 'pill', 'The .kiro folder is in the repo'));
  const grid = el(doc, 'div', 'judges-kiro__grid');

  function column(label: string, title: string, rows: [string, string][], empty: string): HTMLElement {
    const col = el(doc, 'div', 'judges-kiro__col');
    col.append(el(doc, 'span', 'judges-kiro__label', label), el(doc, 'h3', 'judges-kiro__col-title', title));
    if (rows.length === 0) {
      col.append(el(doc, 'p', 'judges-kiro__empty', empty));
      return col;
    }
    const dl = el(doc, 'dl', 'judges-kiro__list');
    for (const [term, detail] of rows) dl.append(el(doc, 'dt', 'judges-kiro__term', term), el(doc, 'dd', 'judges-kiro__detail', detail));
    col.append(dl);
    return col;
  }

  const { specs, hooks, steering } = facts.kiro;
  const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
  grid.append(
    column(
      'SPECS',
      count(specs.length, 'spec', 'specs'),
      specs.map((s) => [s.name, s.specType ?? 'no spec type']),
      'No spec found.',
    ),
    column(
      'HOOKS',
      count(hooks.length, 'hook', 'hooks'),
      hooks.map((h) => [h.name, `on ${h.trigger}, runs ${h.actionType === 'command' ? 'a command' : `a ${h.actionType} action`}`]),
      'No hook found.',
    ),
    column(
      'STEERING',
      count(steering.length, 'steering file', 'steering files'),
      steering.map((s) => [s.file, s.inclusion === null ? 'no inclusion set' : `inclusion: ${s.inclusion}`]),
      'No steering file found.',
    ),
    column(
      'MCP',
      count(facts.mcpTools.length, 'MCP tool', 'MCP tools'),
      facts.mcpTools.map((t) => [t.name, t.description]),
      'No MCP tool found.',
    ),
  );
  section.append(head, grid);
  return section;
}

/** The buttons under the tour: the Site_Links that are set (14.9, 14.10) and the local route to the Docs. */
export function renderLinks(doc: Document, config: SiteConfig): HTMLElement {
  const row = el(doc, 'section', 'judges-links');
  row.setAttribute('aria-label', 'More');
  if (config.videoUrl !== undefined) row.append(link(doc, config.videoUrl, 'btn btn--ink', 'Watch the video', true));
  if (config.githubUrl !== undefined) row.append(link(doc, config.githubUrl, 'btn btn--line', 'Source on GitHub', true));
  row.append(link(doc, '/docs', 'btn btn--line', 'Run it yourself'));
  return row;
}

interface Step {
  card: HTMLElement;
  body: HTMLElement;
}

function step(doc: Document, n: number, title: string, text: string): Step {
  const card = el(doc, 'li', 'judges-step');
  card.append(el(doc, 'span', 'judges-step__number', String(n)));
  card.firstElementChild!.setAttribute('aria-hidden', 'true');
  const h2 = el(doc, 'h2', 'judges-step__title', title);
  const body = el(doc, 'div', 'judges-step__body');
  card.append(h2, el(doc, 'p', 'judges-step__text', text), body);
  return { card, body };
}

export function startJudges(doc: Document, options: JudgesOptions): JudgesHandle {
  const { config, facts } = options;
  const fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
  const inner = doc.querySelector<HTMLElement>('#main .site-main__inner');
  if (inner === null) throw new Error('For judges needs main#main > .site-main__inner');
  const h1 =
    inner.querySelector('h1') ?? Object.assign(doc.createElement('h1'), { className: 'page-title', textContent: 'For judges' });

  const hero = el(doc, 'section', 'judges-hero');
  h1.id = 'judges-title';
  hero.setAttribute('aria-labelledby', 'judges-title');
  hero.append(
    el(doc, 'span', 'pill', 'For judges · no setup'),
    h1,
    el(
      doc,
      'p',
      'judges-hero__lede',
      config.publicDemo
        ? 'This server hunts a real demo shop with live traffic. Break the shop and watch its spec catch it.'
        : 'This server hunts the demo shop’s spec. Break the shop and watch its spec catch it.',
    ),
  );

  const steps = el(doc, 'ol', 'judges-steps');
  steps.setAttribute('aria-label', 'Steps');
  const one = step(
    doc,
    1,
    'Switch on a fault',
    config.publicDemo
      ? 'Each switch breaks one requirement of the demo shop’s spec, and turns itself off after 2 minutes.'
      : 'Each fault breaks one requirement of the demo shop’s spec.',
  );
  const two = step(doc, 2, 'Watch its requirement go red', 'The Lab shows every hunted requirement. The broken one turns red:');
  const three = step(
    doc,
    3,
    'Get the bugfix spec',
    'Open the autopsy, see the failing traces, and download the Kiro bugfix spec it wrote.',
  );
  steps.append(one.card, two.card, three.card);

  let switches: FaultSwitches | undefined;
  const switchSlot = el(doc, 'div', 'judges-switches');
  if (config.publicDemo) {
    one.body.append(switchSlot);
  } else {
    one.body.append(
      el(doc, 'p', 'judges-off', SWITCHES_OFF_STATEMENT),
      el(doc, 'p', 'judges-step__text', 'With the demo running on your machine, turn a fault on with the shop’s admin endpoint:'),
    );
    const pre = el(doc, 'pre', 'judges-curl');
    pre.append(el(doc, 'code', undefined, SHOP_CURL_COMMAND));
    pre.tabIndex = 0;
    pre.setAttribute('aria-label', 'curl command that turns on the slow-db fault');
    one.body.append(pre);
  }
  one.body.append(el(doc, 'p', 'judges-note', DIRECT_FAULTS_NOTE));

  const waitsSlot = el(doc, 'div', 'judges-waits-slot');
  waitsSlot.append(renderWaits(doc, undefined));
  two.body.append(waitsSlot, link(doc, '/lab', 'btn btn--ink', 'Open the Lab'));

  const autopsyLink = link(doc, '/autopsy', 'btn btn--line', 'See the autopsies');
  three.body.append(autopsyLink);

  inner.replaceChildren(hero, steps, renderBuiltInKiro(doc, facts), renderLinks(doc, config));

  // The visitor's own fault-on presses, each with the Open_Violation its check had at that time.
  const pressed = new Map<FaultName, { baseline: number | undefined }>();
  let latest: LabSnapshot | undefined;
  let found: number | undefined;
  let waitsKey = '';
  let faultMap: readonly FaultView[] = [];

  function entryFor(name: FaultName): { spec: string; criterion: string } | undefined {
    const view = faultMap.find((f) => f.name === name);
    if (view?.spec !== undefined && view.criterion !== undefined) return { spec: view.spec, criterion: view.criterion };
    const t = latest?.timeToOpen.find((x) => x.faultName === name);
    return t === undefined ? undefined : { spec: t.spec, criterion: t.criterion };
  }

  function openViolationOf(name: FaultName, snapshot: LabSnapshot | undefined): number | undefined {
    const entry = entryFor(name);
    if (entry === undefined || snapshot === undefined) return undefined;
    return checkFor(snapshot, entry.spec, entry.criterion)?.openViolationId;
  }

  function findVisitorViolation(snapshot: LabSnapshot): void {
    if (found !== undefined) return;
    for (const [name, { baseline }] of pressed) {
      const id = openViolationOf(name, snapshot);
      const segment = violationIdSegment(id);
      if (segment === undefined || id === baseline) continue;
      found = id;
      autopsyLink.href = `/autopsy/${segment}`;
      autopsyLink.textContent = `Open the autopsy of violation ${segment}`;
      autopsyLink.className = 'btn btn--accent';
      announce(doc, `Your ${name} fault opened violation ${segment}. Step three now links to its autopsy.`);
      return;
    }
  }

  function acceptLab(snapshot: LabSnapshot): void {
    latest = snapshot;
    setSpanIndicator(doc, snapshot.spanIndicator.receiving);
    const key = JSON.stringify([snapshot.timeToOpen, snapshot.checks.map((c) => [c.specName, c.criterion, c.shape])]);
    if (key !== waitsKey) {
      waitsKey = key;
      waitsSlot.replaceChildren(renderWaits(doc, snapshot));
    }
    if (switches !== undefined) {
      const shapes = new Map<string, CheckShape>();
      for (const c of snapshot.checks) {
        if (c.specName !== undefined && c.criterion !== undefined) shapes.set(shapeKey(c.specName, c.criterion), c.shape);
      }
      switches.setShapes(shapes);
      switches.setLabels(faultLabels(snapshot));
    }
    findVisitorViolation(snapshot);
  }

  if (config.publicDemo) {
    switches = startFaultSwitches(doc, switchSlot, {
      fetchFn,
      onState: (faults) => {
        faultMap = faults;
      },
      onSwitched: (name, enabled) => {
        if (enabled) pressed.set(name, { baseline: openViolationOf(name, latest) });
      },
    });
  }

  let labInFlight: Promise<void> | undefined;
  async function pollLab(): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetchFn(LAB_PATH, { headers: { Accept: 'application/json' }, signal: controller.signal });
      const snapshot = response.ok ? parseLabSnapshot(await response.json()) : undefined;
      // A failed read keeps the figures already shown; the next poll tries again.
      if (snapshot !== undefined) acceptLab(snapshot);
    } catch {
      // As above.
    } finally {
      clearTimeout(timer);
    }
  }
  function tickLab(): void {
    if (labInFlight !== undefined) return;
    labInFlight = pollLab().finally(() => {
      labInFlight = undefined;
    });
  }
  tickLab();
  // Without Public_Demo no visitor fault can open a Violation here, so one read gives the figures.
  const interval = config.publicDemo ? setInterval(tickLab, JUDGES_LAB_POLL_MS) : undefined;

  return {
    async settled() {
      await Promise.allSettled([labInFlight, switches?.settled()]);
    },
    stop() {
      if (interval !== undefined) clearInterval(interval);
      switches?.stop();
    },
  };
}
