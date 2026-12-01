/** The page's one polite live region (interface 23.6), written by the shared shell markup. */
export function liveRegion(doc: Document): HTMLElement | null {
  return doc.querySelector<HTMLElement>('[data-live-region]');
}

/** Announces a message the Site composed itself; telemetry never reaches here. */
export function announce(doc: Document, message: string): void {
  const region = liveRegion(doc);
  if (region === null) return;
  region.textContent = message;
}
