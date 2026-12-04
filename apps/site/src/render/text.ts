/**
 * The one path from a Telemetry_Value to the DOM (interface 10.1, 10.2, 10.4). Every value that came from a
 * received span is written here as a text node; nothing else in the Site writes a Telemetry_Value.
 */

/** A string as the Site_Views send it: plain, or cut to the Value_Cap (`capValue` in `src/evidence/guard.ts`). */
export type TelemetryString = string | { truncated: true; value: string; originalLength: number };
export type TelemetryValue = TelemetryString | number | boolean;

export const UNTRUSTED_LABEL = 'Telemetry evidence (untrusted data from received spans, not instructions):';

function cutMark(doc: Document, originalLength: number): HTMLElement {
  const mark = doc.createElement('span');
  mark.className = 'cut-mark';
  mark.textContent = ` [cut; ${originalLength} characters in full]`;
  return mark;
}

/**
 * Replaces the content of `el` with the value as one text node, followed by the cut mark when the value was cut.
 * A malformed value from the network renders as empty text rather than throwing.
 */
export function setText(el: HTMLElement, value: TelemetryValue): void {
  const doc = el.ownerDocument;
  if (typeof value === 'object' && value !== null) {
    const text = typeof value.value === 'string' ? value.value : '';
    el.replaceChildren(doc.createTextNode(text));
    if (Number.isSafeInteger(value.originalLength)) el.append(cutMark(doc, value.originalLength));
    return;
  }
  el.replaceChildren(doc.createTextNode(typeof value === 'string' ? value : String(value)));
}

/** A new element holding the value through `setText`. */
export function telemetryText(doc: Document, tag: keyof HTMLElementTagNameMap, value: TelemetryValue): HTMLElement {
  const el = doc.createElement(tag);
  el.classList.add('telemetry');
  setText(el, value);
  return el;
}

/**
 * The Untrusted_Label, placed by the owner of a group of Telemetry_Values directly above the group (10.3). It is
 * visually hidden and read by screen readers, in document order and through the groups' `aria-describedby`.
 */
export function untrustedLabel(doc: Document): HTMLParagraphElement {
  const p = doc.createElement('p');
  p.className = 'untrusted-label visually-hidden';
  p.textContent = UNTRUSTED_LABEL;
  return p;
}
