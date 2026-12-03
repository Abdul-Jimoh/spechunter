import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import type Lenis from 'lenis';
import { prefersReducedMotion } from './reduced.js';

/** Below this width the how-it-works steps stay in normal scrolling (interface 22.9). */
export const PIN_MIN_WIDTH = 768;
/** Pinning needs a viewport tall enough to hold the section head and the tallest step. */
const PIN_QUERY = `(min-width: ${PIN_MIN_WIDTH}px) and (min-height: 640px)`;
export const PINNED_CLASS = 'home-how--pinned';

export interface HomeMotionOptions {
  lenis?: Lenis | undefined;
}

export interface HomeMotion {
  stop(): void;
}

/**
 * The Home page motion (interface 22.3, 22.4, 22.5, 22.7). Every element is in its final state in the markup; the
 * motion only starts from another state once this runs, so a page whose script fails still shows everything.
 * Under Reduced_Motion nothing is set up (22.8).
 */
export function startHomeMotion(doc: Document, options: HomeMotionOptions = {}): HomeMotion | undefined {
  const win = doc.defaultView;
  if (win === null || prefersReducedMotion(win)) return undefined;
  gsap.registerPlugin(ScrollTrigger);
  const lenis = options.lenis;
  const update = (): void => ScrollTrigger.update();
  lenis?.on('scroll', update);

  const ctx = gsap.context(() => {
    heartbeat(doc);
    wordmark(doc);
  });
  const mm = gsap.matchMedia();
  const pinSection = doc.querySelector<HTMLElement>('[data-motion="pin-steps"]');
  if (pinSection !== null) mm.add(PIN_QUERY, () => pinSteps(win, pinSection, lenis));
  const counts = countUps(doc);
  const refresh = refreshOnResize(doc);

  return {
    stop() {
      lenis?.off('scroll', update);
      refresh?.disconnect();
      counts.stop();
      mm.revert();
      ctx.revert();
    },
  };
}

/** Draws the hero heartbeat in from left to right, then its flatline (22.3). */
function heartbeat(doc: Document): void {
  const tl = gsap.timeline({ delay: 0.2 });
  const parts: [string, number][] = [
    ['heartbeat', 1.4],
    ['flatline', 0.5],
  ];
  for (const [name, duration] of parts) {
    const path = doc.querySelector<SVGPathElement>(`[data-motion="${name}"]`);
    if (path === null || typeof path.getTotalLength !== 'function') continue;
    const length = path.getTotalLength() + 1;
    tl.fromTo(
      path,
      { strokeDasharray: length, strokeDashoffset: length },
      { strokeDashoffset: 0, duration, ease: name === 'heartbeat' ? 'none' : 'power2.in', clearProps: 'strokeDasharray,strokeDashoffset' },
    );
  }
}

/** Raises the footer wordmark into place once, when it scrolls into view (22.7). */
function wordmark(doc: Document): void {
  const word = doc.querySelector<HTMLElement>('[data-motion="wordmark"]');
  if (word === null) return;
  gsap.from(word, {
    yPercent: 40,
    opacity: 0,
    duration: 0.9,
    ease: 'power3.out',
    clearProps: 'transform,opacity',
    scrollTrigger: { trigger: word, start: 'top bottom-=40', once: true },
  });
}

/** How far a covered step card shrinks, and how much ink is laid over it. */
export const COVERED_SCALE = 0.95;
export const COVERED_SHADE = 0.12;

/**
 * Pins the how-it-works section and advances its steps with the scroll position (22.4). While pinned the step cards
 * share one place: each later card slides up from below the screen and covers the one before, which shrinks and dims.
 * The cards are opaque and later ones sit above earlier ones (home.css), so two steps' text never shows at once. The
 * step in view takes pointer input, and focus moving into another step scrolls to it.
 */
function pinSteps(win: Window, section: HTMLElement, lenis: Lenis | undefined): (() => void) | undefined {
  const steps = [...section.querySelectorAll<HTMLElement>('[data-step]')];
  if (steps.length < 2) return undefined;
  section.classList.add(PINNED_CLASS);
  // A section taller than the viewport would hide part of it while pinned, so it stays in normal scrolling.
  if (section.offsetHeight > win.innerHeight) {
    section.classList.remove(PINNED_CLASS);
    return undefined;
  }
  const last = steps.length - 1;
  const setActive = (index: number): void => {
    steps.forEach((s, i) => {
      if (i === index) s.dataset.active = 'true';
      else delete s.dataset.active;
    });
  };
  setActive(0);
  const tl = gsap.timeline({
    defaults: { ease: 'none', duration: 1 },
    scrollTrigger: {
      trigger: section,
      start: 'top top',
      end: () => `+=${win.innerHeight * last}`,
      pin: true,
      // ScrollTrigger turns pin spacing off by default inside a flex parent, which Home's column is.
      pinSpacing: true,
      scrub: true,
      invalidateOnRefresh: true,
      onUpdate: (self) => setActive(Math.round(self.progress * last)),
    },
  });
  // A card waiting its turn sits one screen below its place, so it is off screen until it slides in. Each step holds
  // for part of its scroll segment, so it is read on its own.
  const below = (): number => win.innerHeight;
  for (let i = 1; i <= last; i++) {
    const at = i - 0.85;
    tl.fromTo(steps[i]!, { y: below }, { y: 0, duration: 0.7 }, at).to(
      steps[i - 1]!,
      { scale: COVERED_SCALE, '--home-step-shade': COVERED_SHADE, duration: 0.7 },
      at,
    );
  }
  tl.set({}, {}, last);
  const onFocus = (event: FocusEvent): void => {
    const st = tl.scrollTrigger;
    const step = (event.target as Element | null)?.closest<HTMLElement>('[data-step]');
    if (st === undefined || step === null || step === undefined || step.dataset.active === 'true') return;
    const index = steps.indexOf(step);
    if (index < 0) return;
    const y = st.start + ((st.end - st.start) * index) / last;
    if (lenis !== undefined) lenis.scrollTo(y, { immediate: true });
    else win.scrollTo(0, y);
  };
  section.addEventListener('focusin', onFocus);
  return () => {
    section.removeEventListener('focusin', onFocus);
    section.classList.remove(PINNED_CLASS);
    for (const s of steps) delete s.dataset.active;
    // Reverting leaves a no-op transform on a step the timeline has not rendered yet; in flow the steps carry none.
    gsap.set(steps, { clearProps: 'all' });
  };
}

/** Counts each key figure up to its value once, when it first scrolls into view (22.5). */
function countUps(doc: Document): { stop(): void } {
  const counted = new Set<string>();
  const armed = new Map<string, { el: HTMLElement; trigger: ScrollTrigger }>();
  const arm = (): void => {
    for (const el of doc.querySelectorAll<HTMLElement>('[data-count-up]')) {
      const key = el.closest<HTMLElement>('[data-figure]')?.dataset.figure ?? el.dataset.countUp ?? '';
      if (counted.has(key) || armed.get(key)?.el === el) continue;
      armed.get(key)?.trigger.kill();
      const trigger = ScrollTrigger.create({
        trigger: el,
        start: 'top bottom-=40',
        once: true,
        onEnter: () => {
          if (counted.has(key)) return;
          counted.add(key);
          armed.delete(key);
          countUp(el);
        },
      });
      armed.set(key, { el, trigger });
    }
  };
  arm();
  // Home re-renders the figures when a live one changes or first arrives.
  const section = doc.querySelector('.home-figures');
  const win = doc.defaultView;
  const observer = section === null || win === null ? undefined : new win.MutationObserver(arm);
  if (section !== null) observer?.observe(section, { childList: true, subtree: true });
  return {
    stop() {
      observer?.disconnect();
      for (const { trigger } of armed.values()) trigger.kill();
    },
  };
}

function countUp(el: HTMLElement): void {
  const final = el.textContent ?? '';
  const raw = el.dataset.countUp ?? '';
  const target = Number(raw);
  const decimals = raw.split('.')[1]?.length ?? 0;
  const shown = Number.isFinite(target) ? target.toFixed(decimals) : '';
  const at = shown === '' ? -1 : final.indexOf(shown);
  if (at < 0) return;
  const state = { value: 0 };
  const write = (v: string): void => {
    if (el.isConnected) el.textContent = final.slice(0, at) + v + final.slice(at + shown.length);
  };
  write((0).toFixed(decimals));
  gsap.to(state, {
    value: target,
    duration: 1.2,
    ease: 'power2.out',
    onUpdate: () => write(state.value.toFixed(decimals)),
    onComplete: () => {
      if (el.isConnected) el.textContent = final;
    },
  });
}

/** The Home page fills in from the Lab_Snapshot after load, which moves the trigger positions. */
function refreshOnResize(doc: Document): ResizeObserver | undefined {
  if (typeof ResizeObserver !== 'function') return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let height = -1;
  const observer = new ResizeObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const next = doc.body.scrollHeight;
      if (next === height) return;
      height = next;
      ScrollTrigger.refresh();
      height = doc.body.scrollHeight;
    }, 200);
  });
  const main = doc.querySelector('main#main');
  if (main !== null) observer.observe(main);
  return observer;
}
