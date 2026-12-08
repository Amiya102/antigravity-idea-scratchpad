// The auxiliary pane uses the browser's top layer. The full-page MCP editor
// shares the same textarea and draft controller in its inline drawer.
export function bindCaptureView({ trigger, panel, focusDraft, inline = false }) {
  const floating = !inline && typeof panel.showPopover === 'function';
  const isOpen = () => floating ? panel.matches(':popover-open') : !panel.hidden;
  const sync = () => trigger.setAttribute('aria-expanded', String(isOpen()));

  function place() {
    if (!floating || !isOpen()) return;
    const bounds = trigger.getBoundingClientRect();
    panel.style.setProperty('--capture-top', Math.min(bounds.bottom + 6, window.innerHeight - 8) + 'px');
  }

  function close(restoreFocus = false) {
    if (!isOpen()) return;
    if (floating) panel.hidePopover();
    else panel.hidden = true;
    sync();
    if (restoreFocus) trigger.focus({ preventScroll: true });
  }

  if (floating) {
    panel.setAttribute('popover', 'manual');
    panel.setAttribute('role', 'dialog');
    trigger.setAttribute('aria-haspopup', 'dialog');
    panel.addEventListener('toggle', sync);
    window.addEventListener('resize', place);
    document.addEventListener('scroll', place, { capture: true, passive: true });
    document.addEventListener('pointerdown', event => {
      if (isOpen() && !panel.contains(event.target) && !trigger.contains(event.target)) close();
    });
    document.addEventListener('keydown', event => {
      if (isOpen() && !event.isComposing && event.key === 'Escape') {
        event.preventDefault();
        close(true);
      }
    });
  }
  sync();
  trigger.addEventListener('click', () => {
    if (isOpen()) return close(true);
    if (floating) panel.showPopover();
    else panel.hidden = false;
    place();
    sync();
    focusDraft();
  });
  return { isOpen, saved() { if (floating) close(true); } };
}
