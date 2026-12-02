import Lenis from 'lenis';
import { prefersReducedMotion } from './reduced.js';

export type MotionPage = 'home' | 'judges' | 'docs' | 'lab' | 'autopsy';

/** The Smooth_Scroll_Pages (interface 22.1, 22.2). The Lab and Autopsy pages scroll natively. */
export const SMOOTH_SCROLL_PAGES: ReadonlySet<MotionPage> = new Set(['home', 'judges', 'docs']);

export interface SmoothScrollDeps {
  Lenis?: typeof Lenis;
}

/** Starts Lenis on a Smooth_Scroll_Page unless Reduced_Motion is on; returns it, or `undefined` when not started. */
export function startSmoothScroll(win: Window, page: MotionPage, deps: SmoothScrollDeps = {}): Lenis | undefined {
  if (!SMOOTH_SCROLL_PAGES.has(page) || prefersReducedMotion(win)) return undefined;
  const Ctor = deps.Lenis ?? Lenis;
  // Lenis' own anchor handling is left off so the skip link still moves focus to the main content.
  return new Ctor({ wrapper: win, content: win.document.documentElement, autoRaf: true, allowNestedScroll: true });
}
