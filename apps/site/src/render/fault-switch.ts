/**
 * The fault switches (interface 11.11 to 11.13, 13.6, 23.4), used by For judges, Home and The Lab. Each switch is a
 * `button` with `role="switch"` whose state comes from `GET /site-api/v1/faults`; a press sends
 * `POST /site-api/v1/faults/<Fault_Name>`. Nothing here is telemetry: the names are the fixed Fault_Names, and every
 * message is composed by the Site.
 */
import { announce } from '../shell/live.js';

export const FAULTS_PATH = '/site-api/v1/faults';
export const FAULT_NAMES = ['slow-db', 'payment-failure', 'skip-email'] as const;
export type FaultName = (typeof FAULT_NAMES)[number];
export type FaultShape = 'latency' | 'error-rate' | 'sequence';

export const FAULT_POLL_MS = 2000;
export const FAULT_REQUEST_TIMEOUT_MS = 8000;

/** One fault as the Fault_Proxy reports it. */
export interface FaultView {
  name: FaultName;
  enabled: boolean;
  autoOffInMs?: number;
  /** How long ago the fault was switched on, while the Fault_Proxy holds it. */
  onForMs?: number;
  spec?: string;
  criterion?: string;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export function isFaultName(v: unknown): v is FaultName {
  return typeof v === 'string' && (FAULT_NAMES as readonly string[]).includes(v);
}

/** The `faults` of a Fault_Proxy answer, keeping only Fault_Names; undefined when the body has another shape. */
export function parseFaults(body: unknown): FaultView[] | undefined {
  if (!isObj(body) || !Array.isArray(body.faults)) return undefined;
  const out: FaultView[] = [];
  for (const f of body.faults) {
    if (!isObj(f) || !isFaultName(f.name) || typeof f.enabled !== 'boolean') return undefined;
    const view: FaultView = { name: f.name, enabled: f.enabled };
    if (typeof f.autoOffInMs === 'number' && Number.isFinite(f.autoOffInMs) && f.autoOffInMs >= 0) {
      view.autoOffInMs = f.autoOffInMs;
    }
    if (typeof f.onForMs === 'number' && Number.isFinite(f.onForMs) && f.onForMs >= 0) view.onForMs = f.onForMs;
    if (typeof f.spec === 'string') view.spec = f.spec;
    if (typeof f.criterion === 'string') view.criterion = f.criterion;
    out.push(view);
  }
  return out;
}

/** Whole seconds from a `Retry-After` header given in seconds, or undefined. */
export function retryAfterSeconds(header: string | null): number | undefined {
  if (header === null || !/^\d+$/.test(header.trim())) return undefined;
  return Number(header.trim());
}

const SHAPE_TEXT: Record<FaultShape, string> = { latency: 'latency', 'error-rate': 'error rate', sequence: 'sequence' };

export function shapeText(shape: FaultShape): string {
  return SHAPE_TEXT[shape];
}

/** Time left as M:SS, rounded up to the second: "1:58", "0:07". */
export function formatTimeLeft(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/**
 * The state line of a switch that is on (interface 11.16). The public demo is shared, so it says whether this
 * browser switched the fault on or someone else did, how long ago, and how long is left before it turns off.
 */
export function onStateText(owner: 'you' | 'someone', onForMs: number | undefined, autoOffInMs: number | undefined): string {
  if (autoOffInMs === undefined) return 'On';
  const who = owner === 'you' ? 'You switched this on' : 'Someone else switched this on';
  const ago = onForMs === undefined ? '' : ` ${Math.floor(Math.max(0, onForMs) / 1000)} s ago`;
  return `${who}${ago}; it turns off on its own in ${formatTimeLeft(autoOffInMs)}`;
}

/** The sessionStorage key holding, per Fault_Name, when this browser switched it on (its own clock, Unix ms). */
export const OWN_SWITCHES_KEY = 'spechunter.fault-switches.mine';
/**
 * A record of this browser's own switch-on counts only while it agrees with the Fault_Proxy's on-time to within
 * this much, so a record left from an earlier hold does not claim a fault someone else switched on later.
 */
export const OWN_MATCH_MS = 10_000;

export type OwnStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** sessionStorage, or undefined where the browser refuses it (private modes, blocked storage). */
function sessionStore(): OwnStorage | undefined {
  try {
    const store = globalThis.sessionStorage;
    store.getItem(OWN_SWITCHES_KEY);
    return store;
  } catch {
    return undefined;
  }
}

/**
 * When this browser switched each fault on. Kept in `storage` so a reload in the same tab still knows; without
 * storage, or when it throws, the record lives in memory for the page's life.
 */
function ownSwitches(storage: OwnStorage | undefined) {
  let memory: Record<string, number> = {};
  const read = (): Record<string, number> => {
    if (storage === undefined) return memory;
    try {
      const parsed: unknown = JSON.parse(storage.getItem(OWN_SWITCHES_KEY) ?? '{}');
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
      const out: Record<string, number> = {};
      for (const [k, v] of Object.entries(parsed)) if (isFaultName(k) && typeof v === 'number' && Number.isFinite(v)) out[k] = v;
      return out;
    } catch {
      return memory;
    }
  };
  const write = (next: Record<string, number>): void => {
    memory = next;
    if (storage === undefined) return;
    try {
      if (Object.keys(next).length === 0) storage.removeItem(OWN_SWITCHES_KEY);
      else storage.setItem(OWN_SWITCHES_KEY, JSON.stringify(next));
    } catch {
      // The in-memory copy still holds it.
    }
  };
  return {
    onAt: (name: FaultName): number | undefined => read()[name],
    set(name: FaultName, at: number): void {
      write({ ...read(), [name]: at });
    },
    clear(name: FaultName): void {
      const current = read();
      if (!(name in current)) return;
      const { [name]: _gone, ...rest } = current;
      write(rest);
    },
  };
}

export interface FaultSwitchOptions {
  fetchFn?: typeof fetch;
  /** Called when the Fault_Proxy confirms a change the visitor asked for. */
  onSwitched?: (name: FaultName, enabled: boolean) => void;
  /** Called with every state the Fault_Proxy reports. */
  onState?: (faults: readonly FaultView[]) => void;
  /** Default `Date.now`. */
  now?: () => number;
  /** The switches to show, in order; default all three. */
  names?: readonly FaultName[];
  /**
   * Puts each switch somewhere other than the list in `container`, as The Lab does with one switch per card. The
   * status line stays in `container`, and each placed switch is hidden until the first state arrives.
   */
  place?: (name: FaultName, row: HTMLElement) => void;
  /** False leaves out the "Breaks ..." line and the requirement reference under each switch; default true. */
  showMeta?: boolean;
  /** Where this browser remembers the faults it switched on; default sessionStorage, `null` for memory only. */
  storage?: OwnStorage | null;
}

/** What a switch says: its Fault_Map switch label and the title of the requirement it breaks. */
export interface FaultLabel {
  switchLabel: string;
  title?: string;
}

export interface FaultSwitches {
  /** Switch labels and requirement titles by Fault_Name, from the Lab_Snapshot; a switch without one shows its name. */
  setLabels(labels: ReadonlyMap<string, FaultLabel>): void;
  /** Resolves when every request in flight has been handled. */
  settled(): Promise<void>;
  stop(): void;
}

/** The switch labels and requirement titles of the Lab_Snapshot's checks, by Fault_Name. */
export function faultLabels(snapshot: { checks: readonly { title: string; fault?: { name: string; switchLabel: string } }[] }): Map<string, FaultLabel> {
  const labels = new Map<string, FaultLabel>();
  for (const c of snapshot.checks) {
    if (c.fault !== undefined && !labels.has(c.fault.name)) labels.set(c.fault.name, { switchLabel: c.fault.switchLabel, title: c.title });
  }
  return labels;
}

/** Where a requirement lives, in words: "Requirement 6.2 in the shop's spec". */
export function requirementRef(spec: string | undefined, criterion: string | undefined): string {
  const where = spec === undefined ? undefined : spec === 'demo-shop' ? "the shop's spec" : `the ${spec} spec`;
  if (criterion === undefined) return where === undefined ? '' : `In ${where}`;
  return where === undefined ? `Requirement ${criterion}` : `Requirement ${criterion} in ${where}`;
}

interface SwitchParts {
  row: HTMLElement;
  button: HTMLButtonElement;
  label: HTMLElement;
  meta: HTMLElement;
  ref: HTMLElement;
  state: HTMLElement;
  error: HTMLElement;
}

function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, className: string): HTMLElementTagNameMap[K] {
  const e = doc.createElement(tag);
  e.className = className;
  return e;
}

function buildSwitch(doc: Document, name: FaultName): SwitchParts {
  const row = el(doc, 'div', 'fault-switch');
  row.dataset.fault = name;
  const button = el(doc, 'button', 'fault-switch__button');
  button.type = 'button';
  button.setAttribute('role', 'switch');
  button.setAttribute('aria-checked', 'false');
  const label = el(doc, 'span', 'fault-switch__name');
  label.textContent = name;
  const track = el(doc, 'span', 'fault-switch__track');
  track.setAttribute('aria-hidden', 'true');
  track.append(el(doc, 'span', 'fault-switch__knob'));
  button.append(label, track);
  const meta = el(doc, 'p', 'fault-switch__meta');
  const ref = el(doc, 'p', 'fault-switch__ref');
  meta.hidden = true;
  ref.hidden = true;
  const state = el(doc, 'p', 'fault-switch__state');
  const error = el(doc, 'p', 'fault-switch__error');
  error.hidden = true;
  const ids = ['meta', 'ref', 'state', 'error'].map((part) => `fault-${name}-${part}`);
  [meta.id, ref.id, state.id, error.id] = ids as [string, string, string, string];
  button.setAttribute('aria-describedby', ids.join(' '));
  row.append(button, meta, ref, state, error);
  return { row, button, label, meta, ref, state, error };
}

function failureMessage(status: number | undefined, retry: number | undefined): string {
  if (status === 429) {
    return retry === undefined
      ? 'Too many switch requests. Try again shortly.'
      : `Too many switch requests. Try again in ${retry} s.`;
  }
  if (status === 502) return 'The shop could not be reached. The switch is unchanged.';
  if (status === undefined) return 'The hunt server did not answer. The switch is unchanged.';
  return `The switch request failed with status ${status}. The switch is unchanged.`;
}

/**
 * Mounts the three switches in `container` and keeps them in step with the Fault_Proxy, polling every
 * FAULT_POLL_MS. A switch with a request in flight is busy: it shows the requested state, ignores presses and is
 * skipped by the poll; on failure it returns to the last reported state with the error beside it.
 */
export function startFaultSwitches(doc: Document, container: HTMLElement, options: FaultSwitchOptions = {}): FaultSwitches {
  const fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
  const now = options.now ?? Date.now;
  const parts = new Map<FaultName, SwitchParts>();
  const reported = new Map<FaultName, { view: FaultView; at: number }>();
  const busy = new Set<FaultName>();
  const inFlight = new Set<Promise<void>>();
  let labels: ReadonlyMap<string, FaultLabel> = new Map();
  const names = options.names ?? FAULT_NAMES;
  const showMeta = options.showMeta ?? true;
  const shown = (name: FaultName): string => labels.get(name)?.switchLabel ?? name;
  const spoken = (name: FaultName): string => (labels.has(name) ? `"${shown(name)}"` : name);
  let polling: Promise<void> | undefined;
  let loadFailed = false;
  const own = ownSwitches(options.storage === null ? undefined : (options.storage ?? sessionStore()));

  const status = el(doc, 'p', 'fault-switches__status');
  status.textContent = 'Reading the fault switches…';
  const list = el(doc, 'div', 'fault-switches__list');
  for (const name of names) {
    const p = buildSwitch(doc, name);
    parts.set(name, p);
    p.button.addEventListener('click', () => press(name));
    if (options.place === undefined) list.append(p.row);
    else {
      p.row.hidden = true;
      options.place(name, p.row);
    }
  }
  list.hidden = true;
  container.replaceChildren(status, list);

  function showChecked(name: FaultName, enabled: boolean): void {
    const p = parts.get(name)!;
    p.button.setAttribute('aria-checked', String(enabled));
    p.row.classList.toggle('fault-switch--on', enabled);
  }

  function render(name: FaultName): void {
    const p = parts.get(name)!;
    const last = reported.get(name);
    p.button.setAttribute('aria-busy', String(busy.has(name)));
    p.row.classList.toggle('fault-switch--busy', busy.has(name));
    if (p.label.textContent !== shown(name)) p.label.textContent = shown(name);
    if (last === undefined) return;
    const { view, at } = last;
    if (!busy.has(name)) showChecked(name, view.enabled);
    // The plain title comes first; the spec reference follows once, on its own muted line.
    const title = labels.get(name)?.title;
    const breaks = showMeta && title !== undefined ? `Breaks ${title}` : '';
    const ref = showMeta ? requirementRef(view.spec, view.criterion) : '';
    if (p.meta.textContent !== breaks) p.meta.textContent = breaks;
    p.meta.hidden = breaks === '';
    if (p.ref.textContent !== ref) p.ref.textContent = ref;
    p.ref.hidden = ref === '';
    if (busy.has(name)) {
      p.state.textContent = p.button.getAttribute('aria-checked') === 'true' ? 'Turning on…' : 'Turning off…';
    } else if (view.enabled) {
      const text = onLine(name, view, at);
      if (p.state.textContent !== text) p.state.textContent = text;
    } else p.state.textContent = 'Off';
  }

  function onLine(name: FaultName, view: FaultView, at: number): string {
    const elapsed = now() - at;
    const mine = own.onAt(name);
    const onFor = view.onForMs !== undefined ? view.onForMs + elapsed : mine === undefined ? undefined : now() - mine;
    const left = view.autoOffInMs === undefined ? undefined : view.autoOffInMs - elapsed;
    return onStateText(mine === undefined ? 'someone' : 'you', onFor, left);
  }

  /** Forgets this browser's record of a fault that is off, or that the Fault_Proxy says went on at another time. */
  function checkOwn(view: FaultView, at: number): void {
    const mine = own.onAt(view.name);
    if (mine === undefined) return;
    if (!view.enabled) own.clear(view.name);
    else if (view.onForMs !== undefined && Math.abs(at - view.onForMs - mine) > OWN_MATCH_MS) own.clear(view.name);
  }

  function renderAll(): void {
    for (const name of names) render(name);
  }

  /** `pressed` names the switch this browser just pressed; `send` announces its change, not this. */
  function accept(faults: readonly FaultView[], pressed?: FaultName): void {
    const at = now();
    const messages: string[] = [];
    if (loadFailed) messages.push('The fault switches are reachable again.');
    for (const view of faults) {
      if (busy.has(view.name)) continue;
      const before = reported.get(view.name)?.view.enabled;
      checkOwn(view, at);
      reported.set(view.name, { view, at });
      // Announced once per change seen by a poll; the countdown is never announced.
      if (before === undefined || before === view.enabled || view.name === pressed || !names.includes(view.name)) continue;
      if (!view.enabled) messages.push(`${spoken(view.name)} is off.`);
      else if (own.onAt(view.name) === undefined) {
        const left = view.autoOffInMs === undefined ? '' : `; it turns off on its own in ${formatTimeLeft(view.autoOffInMs)}`;
        messages.push(`Someone else switched ${spoken(view.name)} on${left}.`);
      }
    }
    if (messages.length > 0) announce(doc, messages.join(' '));
    loadFailed = false;
    list.hidden = options.place !== undefined;
    for (const p of parts.values()) p.row.hidden = false;
    status.hidden = true;
    status.textContent = '';
    renderAll();
    options.onState?.(faults);
  }

  function announceIf(when: boolean, message: string): void {
    if (when) announce(doc, message);
  }

  async function request(path: string, init: RequestInit = {}): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FAULT_REQUEST_TIMEOUT_MS);
    try {
      return await fetchFn(path, { ...init, headers: { Accept: 'application/json', ...init.headers }, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  async function poll(): Promise<void> {
    try {
      const response = await request(FAULTS_PATH);
      const faults = response.ok ? parseFaults(await response.json()) : undefined;
      if (faults === undefined) throw new Error('bad answer');
      accept(faults);
    } catch {
      if (reported.size === 0) {
        status.hidden = false;
        status.textContent = 'The fault switches could not be read. Retrying every 2 s.';
      }
      announceIf(!loadFailed, 'The fault switches could not be read; retrying.');
      loadFailed = true;
    }
  }

  function tick(): void {
    // Between polls only the time left moves.
    renderAll();
    if (polling !== undefined) return;
    polling = poll().finally(() => {
      polling = undefined;
    });
  }

  function press(name: FaultName): void {
    const last = reported.get(name);
    if (busy.has(name) || last === undefined) return;
    const enabled = !last.view.enabled;
    const p = parts.get(name)!;
    busy.add(name);
    p.error.hidden = true;
    p.error.textContent = '';
    showChecked(name, enabled);
    render(name);
    const done = send(name, enabled).finally(() => {
      inFlight.delete(done);
    });
    inFlight.add(done);
  }

  async function send(name: FaultName, enabled: boolean): Promise<void> {
    let statusCode: number | undefined;
    let retry: number | undefined;
    let faults: FaultView[] | undefined;
    try {
      const response = await request(`${FAULTS_PATH}/${name}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      });
      statusCode = response.status;
      if (response.status === 429) retry = retryAfterSeconds(response.headers.get('Retry-After'));
      if (response.ok) faults = parseFaults(await response.json());
    } catch {
      faults = undefined;
    }
    busy.delete(name);
    const p = parts.get(name)!;
    const confirmed = faults?.find((f) => f.name === name);
    if (faults !== undefined && confirmed !== undefined) {
      // A fault that was already on when this press reached the proxy was switched on by someone else first.
      const switchedHere = confirmed.enabled && enabled && (confirmed.onForMs ?? 0) <= OWN_MATCH_MS;
      if (switchedHere) own.set(name, now() - (confirmed.onForMs ?? 0));
      accept(faults, name);
      const time = confirmed.autoOffInMs === undefined ? '' : `; it turns off on its own in ${formatTimeLeft(confirmed.autoOffInMs)}`;
      announce(
        doc,
        !confirmed.enabled
          ? `${spoken(name)} is off.`
          : switchedHere
            ? `You switched ${spoken(name)} on${time}.`
            : `${spoken(name)} was already on; someone else switched it on${time}.`,
      );
      if (confirmed.enabled === enabled) options.onSwitched?.(name, enabled);
      return;
    }
    const message = failureMessage(statusCode === undefined || (statusCode >= 200 && statusCode < 300) ? undefined : statusCode, retry);
    p.error.textContent = message;
    p.error.hidden = false;
    render(name);
    announce(doc, `${spoken(name)} could not be switched ${enabled ? 'on' : 'off'}. ${message}`);
  }

  tick();
  const interval = setInterval(tick, FAULT_POLL_MS);
  const countdown = setInterval(renderAll, 1000);

  return {
    setLabels(next) {
      labels = next;
      renderAll();
    },
    async settled() {
      while (polling !== undefined || inFlight.size > 0) {
        await Promise.allSettled([polling, ...inFlight]);
      }
    },
    stop() {
      clearInterval(interval);
      clearInterval(countdown);
    },
  };
}
