function mountScratchpadToolbar(binding, css) {
  const key = '__ideaScratchpadToolbar';
  if (globalThis[key]) return;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const pending = new Map();
  const shell = document.createElement('span');
  shell.dataset.ideaScratchpadToolbar = '';
  const root = shell.attachShadow({ mode: 'open' });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  root.adoptedStyleSheets = [sheet];
  const make = (tag, attrs = {}, text) => {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    if (text) node.textContent = text;
    return node;
  };
  const trigger = make('button', {
    type: 'button', class: 'trigger', title: '随手记', 'aria-label': '随手记',
    'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-controls': 'quick-capture'
  });
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('aria-hidden', 'true');
  const line = document.createElementNS(icon.namespaceURI, 'path');
  line.setAttribute('d', 'M12 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-6M9 15l1-4 8-8 3 3-8 8z');
  icon.append(line);
  trigger.append(icon);
  const panel = make('section', {
    popover: 'manual', id: 'quick-capture', role: 'dialog', 'aria-labelledby': 'capture-heading'
  });
  const title = make('h2', { id: 'capture-heading' }, '随手记');
  const input = make('textarea', { maxlength: '50000', rows: '4', 'aria-label': '草稿正文',
    placeholder: '记下灵光一现的想法… 支持 #标签' });
  const footer = make('div', { class: 'footer' });
  const status = make('span', { role: 'status' });
  const save = make('button', { type: 'button', class: 'save', 'aria-keyshortcuts': 'Control+Enter Meta+Enter' }, '存入灵感');
  footer.append(status, save);
  panel.append(title, input, footer);
  root.append(trigger, panel);

  let sequence = 0, revision = 0, timer, tags = [], dirty = false, busy = false, loaded = false;
  let expanded = false;
  let writes = Promise.resolve();
  const open = () => panel.matches(':popover-open');
  const describe = value => { status.textContent = value; };
  const controls = () => {
    input.readOnly = busy || !loaded;
    save.disabled = input.readOnly || !input.value.trim();
  };
  const call = (action, data) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const deadline = setTimeout(() => { pending.delete(id); reject(new Error('暂时无法连接草稿本。')); }, 7500);
    pending.set(id, { resolve, reject, deadline });
    try { globalThis[binding](JSON.stringify({ id, action, ...data })); }
    catch (error) { clearTimeout(deadline); pending.delete(id); reject(error); }
  });
  const body = () => ({ text: input.value, tags });

  function flush() {
    clearTimeout(timer);
    const version = revision;
    const payload = body();
    writes = writes.then(async () => {
      if (!dirty || version !== revision) return;
      try {
        await call('draft', payload);
        if (version === revision) { dirty = false; describe('已自动保存'); }
      } catch (error) { if (version === revision) describe(error.message); }
    });
    return writes;
  }

  function place() {
    if (!open() || !trigger.isConnected) return;
    const anchor = trigger.getBoundingClientRect();
    panel.style.setProperty('--sp-top', Math.max(8, Math.min(anchor.bottom + 7, innerHeight - 126)) + 'px');
    panel.style.setProperty('--sp-right', Math.max(8, innerWidth - anchor.right) + 'px');
    panel.style.setProperty('--sp-width', Math.min(352, innerWidth - 16, Math.max(160, anchor.right - 8)) + 'px');
    if (anchor.right < 168) panel.style.setProperty('--sp-right', Math.max(8, innerWidth - 168) + 'px');
  }
  function close(restoreFocus) {
    if (!expanded) return;
    expanded = false;
    if (open()) panel.hidePopover();
    trigger.setAttribute('aria-expanded', 'false');
    if (dirty && !busy) void flush();
    if (restoreFocus) trigger.focus({ preventScroll: true });
  }
  async function show() {
    panel.showPopover();
    expanded = true;
    trigger.setAttribute('aria-expanded', 'true');
    place();
    if (!busy && !dirty) {
      busy = true;
      controls();
      describe('载入草稿…');
      try {
        await writes;
        const draft = await call('open');
        input.value = draft.text;
        tags = draft.tags;
        loaded = true;
        describe(input.value ? '已自动保存' : 'Ctrl+Enter 存入');
      } catch (error) { describe(error.message); }
      finally { busy = false; controls(); }
    }
    if (open() && root.activeElement !== input) input.focus({ preventScroll: true });
  }
  async function commit() {
    if (save.disabled || busy) return;
    busy = true;
    controls();
    clearTimeout(timer);
    revision++;
    describe('保存中…');
    try {
      await writes;
      await call('save', body());
      input.value = '';
      tags = [];
      dirty = false;
      close(true);
    } catch (error) { describe(error.message); }
    finally { busy = false; controls(); }
  }

  trigger.addEventListener('click', () => { if (open()) close(true); else void show(); }, { signal });
  input.addEventListener('input', () => {
    dirty = true;
    revision++;
    controls();
    describe('保存中…');
    clearTimeout(timer);
    timer = setTimeout(flush, 400);
  }, { signal });
  save.addEventListener('click', () => void commit(), { signal });
  root.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || !open()) return;
    if (event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))) {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') close(true);
      else void commit();
    }
  }, { signal });
  document.addEventListener('pointerdown', event => {
    if (!event.composedPath().includes(shell)) close(false);
  }, { signal, capture: true });
  window.addEventListener('resize', place, { signal });
  document.addEventListener('scroll', place, { signal, capture: true, passive: true });

  function mount() {
    const anchor = document.querySelector('button[data-testid="titlebar-more-actions"]') ||
      document.querySelector('.surface-composer-card [data-testid="model-selector-trigger"]');
    if (!anchor) return;
    // The host can replace the toolbar when switching conversations. Keep
    // the editor and its in-flight save state on the same owned node.
    if (shell.nextElementSibling !== anchor) {
      document.querySelector('[data-idea-scratchpad-toolbar]')?.remove();
      anchor.before(shell);
      if (expanded && !open()) panel.showPopover();
    }
    place();
  }
  const observer = new MutationObserver(mount);
  observer.observe(document, { childList: true, subtree: true });
  controls();
  mount();
  globalThis[key] = {
    status: () => shell.isConnected ? 'mounted' : 'waiting',
    reply(id, reply) {
      const item = pending.get(id);
      if (!item) return;
      pending.delete(id);
      clearTimeout(item.deadline);
      if (reply.error) item.reject(new Error(reply.error));
      else item.resolve(reply.value);
    },
    async dispose() {
      lifetime.abort();
      observer.disconnect();
      // Send a best-effort final draft if the host is shutting down.
      if (dirty && !busy) void flush();
      shell.remove();
      for (const item of pending.values()) { clearTimeout(item.deadline); item.reject(new Error('随手记已关闭。')); }
      pending.clear();
      delete globalThis[key];
    }
  };
}
