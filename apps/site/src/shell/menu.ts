/**
 * The Menu button of the shared header. Below 768 px the CSS hides the navigation while the header's `data-menu`
 * is `closed`; the button is unhidden here, so without the script the navigation simply stays visible.
 */
export function startMenu(doc: Document): void {
  const header = doc.querySelector<HTMLElement>('.site-header');
  const button = doc.querySelector<HTMLButtonElement>('[data-menu-button]');
  const nav = doc.getElementById('site-nav');
  if (header === null || button === null || nav === null) return;
  const setOpen = (open: boolean): void => {
    header.dataset.menu = open ? 'open' : 'closed';
    button.setAttribute('aria-expanded', String(open));
  };
  setOpen(false);
  button.hidden = false;
  button.addEventListener('click', () => setOpen(header.dataset.menu !== 'open'));
  nav.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest('a') !== null) setOpen(false);
  });
  doc.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || header.dataset.menu !== 'open') return;
    setOpen(false);
    button.focus();
  });
}
