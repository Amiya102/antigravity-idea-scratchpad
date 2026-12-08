import { button, element } from './ui.js';

let active;

export function createDropdown(trigger, getItems) {
  const menu = element('div', 'menu');
  menu.id = `${trigger.id}-menu`;
  menu.hidden = true;
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-labelledby', trigger.id);
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-controls', menu.id);
  document.body.append(menu);

  let items = [];

  function place() {
    if (menu.hidden) return;
    const margin = 6;
    const gap = 4;
    const width = document.documentElement.clientWidth;
    const height = document.documentElement.clientHeight;
    const anchor = trigger.getBoundingClientRect();
    const below = height - anchor.bottom - margin - gap;
    const above = anchor.top - margin - gap;
    menu.style.maxWidth = `${Math.max(1, width - margin * 2)}px`;
    menu.style.minWidth = `${Math.min(145, width - margin * 2)}px`;
    menu.style.maxHeight = 'none';
    const flip = below < menu.offsetHeight && above > below;
    menu.style.maxHeight = `${Math.max(0, flip ? above : below)}px`;
    const left = Math.max(margin, Math.min(anchor.left, width - margin - menu.offsetWidth));
    const top = flip ? anchor.top - gap - menu.offsetHeight : anchor.bottom + gap;
    menu.style.left = `${left}px`;
    menu.style.top = `${Math.max(margin, top)}px`;
  }

  function close(restoreFocus = false) {
    menu.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (active === close) active = undefined;
    if (restoreFocus) trigger.focus();
  }

  function open(last = false) {
    active?.();
    active = close;
    menu.replaceChildren();
    items = [];
    for (const item of getItems()) {
      const option = button(item.label, () => {
        close(true);
        item.action();
      }, { disabled: item.disabled });
      option.setAttribute('role', item.selected === undefined ? 'menuitem' : 'menuitemradio');
      option.tabIndex = -1;
      if (item.selected !== undefined) {
        option.setAttribute('aria-checked', String(item.selected));
        option.dataset.selected = String(item.selected);
      }
      if (item.count !== undefined) option.append(element('span', 'count', item.count));
      menu.append(option);
      if (!option.disabled) items.push(option);
    }
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    place();
    (last ? items.at(-1) : items[0])?.focus();
  }

  trigger.addEventListener('click', () => menu.hidden ? open() : close(true));
  trigger.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      open(event.key === 'ArrowUp');
    } else if (event.key === 'Escape' && !menu.hidden) {
      event.preventDefault();
      close(true);
    }
  });
  menu.addEventListener('keydown', event => {
    const index = items.indexOf(document.activeElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
    } else if (event.key === 'Tab') {
      close(true);
    } else if (items.length && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      if (event.key === 'Home') items[0].focus();
      if (event.key === 'End') items.at(-1).focus();
      if (event.key === 'ArrowDown') items[(index + 1) % items.length].focus();
      if (event.key === 'ArrowUp') items[(index - 1 + items.length) % items.length].focus();
    }
  });
  document.addEventListener('pointerdown', event => {
    if (!menu.hidden && !menu.contains(event.target) && !trigger.contains(event.target)) close();
  });
  document.addEventListener('focusin', event => {
    if (!menu.hidden && !menu.contains(event.target) && event.target !== trigger) close();
  });
  window.addEventListener('resize', place);
  window.addEventListener('scroll', place);
}
