/** The Span_Indicator slot in the shared header (interface 4.9); The Lab fills it from each Lab_Snapshot. */
export function setSpanIndicator(doc: Document, receiving: boolean): void {
  const slot = doc.querySelector<HTMLElement>('[data-span-indicator]');
  if (slot === null) return;
  slot.classList.toggle('span-indicator--receiving', receiving);
  slot.classList.toggle('span-indicator--quiet', !receiving);
  // A text label, so the state does not rest on the dot's colour alone (23.9).
  slot.textContent = receiving ? 'Receiving spans' : 'No spans in the last 30 s';
  slot.hidden = false;
}
