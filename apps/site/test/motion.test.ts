import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gsap } from 'gsap';
import Lenis from 'lenis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PINNED_CLASS, startHomeMotion } from '../src/motion/home.js';
import { startLabJolt } from '../src/motion/jolt.js';
import { REDUCED_MOTION_QUERY } from '../src/motion/reduced.js';
import { SMOOTH_SCROLL_PAGES, startSmoothScroll, type MotionPage } from '../src/motion/smooth.js';

// jsdom gives import.meta.url no file path; Vitest runs from the repository root.
const PAGES_DIR = join(process.cwd(), 'apps', 'site', 'src', 'pages');

function stubMatchMedia(reduced: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === REDUCED_MOTION_QUERY ? reduced : false,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  }));
}

/** A Lenis that records being constructed and never touches the page. */
function countingLenis(): { Ctor: typeof Lenis; count: () => number } {
  let n = 0;
  const Ctor = function () {
    n += 1;
  } as unknown as typeof Lenis;
  return { Ctor, count: () => n };
}

function homeMarkup(): void {
  document.body.replaceChildren();
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  for (const name of ['heartbeat', 'flatline']) {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('data-motion', name);
    path.setAttribute('d', 'M0 0 L10 0');
    svg.append(path);
  }
  const main = document.createElement('main');
  main.id = 'main';
  const how = document.createElement('section');
  how.dataset.motion = 'pin-steps';
  for (const n of [1, 2, 3, 4]) {
    const li = document.createElement('li');
    li.dataset.step = String(n);
    how.append(li);
  }
  const figures = document.createElement('section');
  figures.className = 'home-figures';
  const figure = document.createElement('div');
  figure.dataset.figure = 'check-shapes';
  const value = document.createElement('dd');
  value.dataset.countUp = '3';
  value.textContent = '3';
  figure.append(value);
  figures.append(figure);
  const word = document.createElement('div');
  word.dataset.motion = 'wordmark';
  main.append(svg, figures, how);
  document.body.append(main, word);
}

const nextMutations = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe('Reduced_Motion (interface 22.8)', () => {
  it('sets up no Smooth_Scroll, Home motion or jolt, and leaves every element as it is', async () => {
    stubMatchMedia(true);
    homeMarkup();
    const before = document.body.outerHTML;
    const lenis = countingLenis();
    const calls = [vi.spyOn(gsap, 'to'), vi.spyOn(gsap, 'from'), vi.spyOn(gsap, 'fromTo'), vi.spyOn(gsap, 'timeline')];
    const register = vi.spyOn(gsap, 'registerPlugin');

    for (const page of SMOOTH_SCROLL_PAGES) expect(startSmoothScroll(window, page, { Lenis: lenis.Ctor })).toBeUndefined();
    expect(startHomeMotion(document)).toBeUndefined();
    expect(startLabJolt(document)).toBeUndefined();
    const card = document.createElement('article');
    document.body.append(card);
    card.dataset.justViolated = 'true';
    await nextMutations();

    expect(lenis.count()).toBe(0);
    expect(register).not.toHaveBeenCalled();
    for (const spy of calls) expect(spy).not.toHaveBeenCalled();
    card.remove();
    expect(document.body.outerHTML).toBe(before);
  });
});

describe('how-it-works stacking cards (interface 22.4)', () => {
  it('starts each later step one screen below its place, fades nothing, and clears every style on stop', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query !== REDUCED_MOTION_QUERY && query.includes('min-width'),
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }));
    homeMarkup();
    const motion = startHomeMotion(document);
    const how = document.querySelector<HTMLElement>('[data-motion="pin-steps"]')!;
    const steps = [...how.querySelectorAll<HTMLElement>('[data-step]')];
    expect(how.classList.contains(PINNED_CLASS)).toBe(true);
    expect(steps[0]!.dataset.active).toBe('true');
    expect(steps[0]!.style.transform).not.toContain(`${window.innerHeight}px`);
    for (const s of steps.slice(1)) expect(s.style.transform).toContain(`${window.innerHeight}px`);
    for (const s of steps) expect(s.style.opacity).toBe('');
    motion?.stop();
    expect(how.classList.contains(PINNED_CLASS)).toBe(false);
    for (const s of steps) {
      expect(s.style.transform).toBe('');
      expect(s.style.getPropertyValue('--home-step-shade')).toBe('');
    }
  });
  it('makes every step an opaque card, alternating card and panel, each later step above the one before', () => {
    const css = readFileSync(join(process.cwd(), 'apps', 'site', 'src', 'styles', 'home.css'), 'utf8');
    expect(css).toMatch(/\.home-step \{[^}]*background: var\(--card\);/);
    expect(css).toMatch(/\.home-step:nth-child\(even\) \{\s*background: var\(--panel\);/);
    for (const n of [1, 2, 3, 4]) {
      expect(css).toMatch(new RegExp(`\\.home-how--pinned \\.home-step:nth-child\\(${n}\\) \\{\\s*z-index: ${n};`));
    }
  });
});
describe('Smooth_Scroll pages (interface 22.1, 22.2)', () => {
  it('starts Lenis on Home, For judges and Docs, and never on The Lab or Autopsy', () => {
    stubMatchMedia(false);
    const started = (page: MotionPage): number => {
      const lenis = countingLenis();
      startSmoothScroll(window, page, { Lenis: lenis.Ctor });
      return lenis.count();
    };
    expect(started('home')).toBe(1);
    expect(started('judges')).toBe(1);
    expect(started('docs')).toBe(1);
    expect(started('lab')).toBe(0);
    expect(started('autopsy')).toBe(0);
  });

  it('keeps Lenis out of the Lab and Autopsy page scripts', () => {
    for (const page of ['lab', 'autopsy']) {
      const source = readFileSync(join(PAGES_DIR, `${page}.ts`), 'utf8');
      expect(source).not.toMatch(/motion\/smooth|lenis/i);
    }
  });
});

describe('Lab card jolt (interface 22.6)', () => {
  it('jolts a card once per change to broken, not on every poll that keeps it broken', async () => {
    stubMatchMedia(false);
    const to = vi.fn();
    const observer = startLabJolt(document, { gsap: { to } as unknown as Pick<typeof gsap, 'to'> });
    expect(observer).toBeDefined();
    const card = document.createElement('article');
    document.body.append(card);

    card.dataset.justViolated = 'true';
    await nextMutations();
    expect(to).toHaveBeenCalledTimes(1);
    expect(to.mock.calls[0]?.[0]).toBe(card);

    // Later polls set the attribute again while the card stays broken.
    card.dataset.justViolated = 'true';
    card.dataset.justViolated = 'true';
    await nextMutations();
    expect(to).toHaveBeenCalledTimes(1);

    // It recovers, then breaks again: a second transition.
    delete card.dataset.justViolated;
    await nextMutations();
    card.dataset.justViolated = 'true';
    await nextMutations();
    expect(to).toHaveBeenCalledTimes(2);
    observer?.disconnect();
  });
});
