/** The Span_Indicator's text for each state; the dot beside it only repeats the state in colour (23.9). */
export const SPAN_LABELS = {
  checking: 'Checking…',
  receiving: 'Receiving traces',
  quiet: 'No traces in the last 30 s',
} as const;

/**
 * The Span_Indicator in the shared header (interface 4.9). It shows "Checking…" until the page's first Lab_Snapshot;
 * the pages that poll the snapshot fill it from each one.
 */
export function setSpanIndicator(doc: Document, receiving: boolean): void {
  const slot = doc.querySelector<HTMLElement>('[data-span-indicator]');
  const label = slot?.querySelector<HTMLElement>('[data-span-label]');
  if (slot == null || label == null) return;
  const state = receiving ? 'receiving' : 'quiet';
  slot.dataset.state = state;
  label.textContent = SPAN_LABELS[state];
}
