export const $ = id => document.getElementById(id);

export function element(name, className, text) {
  const node = document.createElement(name);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function button(text, action, { className, label, disabled = false } = {}) {
  const node = element('button', className, text);
  node.type = 'button';
  node.disabled = disabled;
  if (label) {
    node.title = label;
    node.setAttribute('aria-label', label);
  }
  node.addEventListener('click', action);
  return node;
}

export function autoGrow(textarea) {
  textarea.style.height = 'auto';
  textarea.style.height = `${textarea.scrollHeight + textarea.offsetHeight - textarea.clientHeight}px`;
}

export function formatTime(value) {
  const date = new Date(value);
  const minutes = Math.floor((Date.now() - date.getTime()) / 60_000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const pad = number => String(number).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function inlineTagMatches(text) {
  return [...text.matchAll(/(?<![\p{L}\p{N}_#-])#([\p{L}\p{N}_-]{1,24})(?![\p{L}\p{N}_-])/gu)];
}

function luminance(channels) {
  const linear = channels.map(value => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
}

export function syncTheme() {
  const root = document.documentElement;
  const preference = matchMedia('(prefers-color-scheme: dark)');
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const color = canvas.getContext('2d', { willReadFrequently: true });
  let reportedTheme;
  let reportedBackground;
  let frame;

  function update() {
    const background = getComputedStyle(root).getPropertyValue('--background').trim() || reportedBackground;
    let theme = reportedTheme;
    if (color && background && CSS.supports('color', background)) {
      color.clearRect(0, 0, 1, 1);
      color.fillStyle = background;
      color.fillRect(0, 0, 1, 1);
      const [r, g, b, alpha] = color.getImageData(0, 0, 1, 1).data;
      if (alpha > 0) theme = luminance([r, g, b]) < 0.18 ? 'dark' : 'light';
    }
    theme ??= preference.matches ? 'dark' : 'light';
    if (root.dataset.theme !== theme) root.dataset.theme = theme;
  }

  function schedule() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(update);
  }

  window.addEventListener('message', event => {
    if (event.source !== window.parent || event.data?.type !== 'theme-change') return;
    const theme = event.data.theme ?? event.data.data?.theme ?? event.data.payload?.theme;
    const variables = event.data.payload?.cssVariables ?? event.data.variables ?? event.data.payload?.variables ?? theme;
    if (theme === 'dark' || theme === 'light') reportedTheme = theme;
    if (typeof variables?.['--background'] === 'string') reportedBackground = variables['--background'];
    schedule();
  });
  new MutationObserver(schedule).observe(root, { attributes: true });
  preference.addEventListener('change', schedule);
  update();
}

export async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Some host frames disable the Clipboard API.
    }
  }
  const previous = document.activeElement;
  const field = element('textarea', 'sr-only');
  field.value = text;
  document.body.append(field);
  field.select();
  try {
    if (!document.execCommand('copy')) throw new Error('无法访问剪贴板。');
  } finally {
    field.remove();
    previous?.focus();
  }
}

export function downloadMarkdown(text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  const link = element('a');
  link.href = url;
  link.download = 'idea-scratchpad.md';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
