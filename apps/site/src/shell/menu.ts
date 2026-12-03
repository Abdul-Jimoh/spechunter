/**
 * The Menu button of the shared header. Below 768 px the CSS hides the Menu panel while the header's `data-menu` is
 * `closed`; the button is unhidden here, so without the script the panel simply stays visible under the header row.
 */
export function startMenu(doc: Document): void {
  const header = doc.querySelector<HTMLElement>('.site-header');
  const button = doc.querySelector<HTMLButtonElement>('[data-menu-button]');
  const panel = doc.querySelector<HTMLElement>('[data-menu-panel]');
  if (header === null || button === null || panel === null) return;
  const isOpen = (): boolean => header.dataset.menu === 'open';
  const setOpen = (open: boolean): void => {
    header.dataset.menu = open ? 'open' : 'closed';
    button.setAttribute('aria-expanded', String(open));
  };
  setOpen(false);
  button.hidden = false;
  button.addEventListener('click', () => {
    const open = !isOpen();
    setOpen(open);
    if (open) panel.querySelector<HTMLElement>('a[href]')?.focus();
  });
  // A tap on a link closes the panel; the default action is left alone, so the navigation goes ahead.
  panel.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest('a') !== null) setOpen(false);
  });
  // Tabbing out of the header past the last item closes the panel, so it never covers the focused content.
  header.addEventListener('focusout', (event) => {
    const next = event.relatedTarget;
    if (isOpen() && next instanceof Node && !header.contains(next)) setOpen(false);
  });
  doc.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !isOpen()) return;
    setOpen(false);
    button.focus();
  });
}
