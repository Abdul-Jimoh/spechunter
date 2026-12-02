import { gsap } from 'gsap';
import { prefersReducedMotion } from './reduced.js';

export interface JoltDeps {
  gsap?: Pick<typeof gsap, 'to'>;
}

/**
 * Jolts a Lab card once each time The Lab marks it `data-just-violated="true"` (interface 22.6). The Lab keeps the
 * attribute while the card stays broken, so only a change from unset to "true" counts as a new transition.
 */
export function startLabJolt(doc: Document, deps: JoltDeps = {}): MutationObserver | undefined {
  const win = doc.defaultView;
  if (win === null || prefersReducedMotion(win)) return undefined;
  const g = deps.gsap ?? gsap;
  const observer = new win.MutationObserver((records) => {
    for (const record of records) {
      const target = record.target as HTMLElement;
      if (record.oldValue === 'true' || target.dataset.justViolated !== 'true') continue;
      g.to(target, { keyframes: { x: [0, -8, 7, -5, 3, 0] }, duration: 0.5, ease: 'none', clearProps: 'transform' });
    }
  });
  observer.observe(doc.body, {
    subtree: true,
    attributes: true,
    attributeFilter: ['data-just-violated'],
    attributeOldValue: true,
  });
  return observer;
}
