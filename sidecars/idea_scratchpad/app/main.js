import { $, autoGrow, button, copyText, downloadMarkdown, element, formatTime, inlineTagMatches, syncTheme } from './ui.js';
import { api as sidecarApi } from './api.js';
import { createDropdown } from './dropdown.js';
import { bindCaptureView } from './capture-view.js';

export function startScratchpad({ api = sidecarApi, mcp = false, sendMessage, initialState, download = downloadMarkdown } = {}) {
  const views = new Map([
    ['active', '全部灵感'], ['pinned', '仅看置顶']
  ]);
  if (!mcp) views.set('workspace', '当前项目');
  views.set('archived', '已归档');
  const suggestions = ['灵感', '待办', '问题', '设计'];
  const filters = { scope: 'active', tag: '', q: '', workspace: '' };
  const hostContext = { workspace: '', workspaceName: '', projectId: '', conversationId: '', canStart: false };
  const draft = $('draft');
  const search = $('search');
  const notes = $('notes');
  const draftSave = $('draft-save');
  const draftClear = $('draft-clear');
  const draftSend = $('draft-send');
  const toast = $('toast');
  const undo = $('toast-undo');
  const tagButtons = new Map();
  let state;
  let explicitTags = [];
  let draftTimer;
  let draftWrites = Promise.resolve();
  let draftRevision = 0;
  let viewRevision = 0;
  let contextRevision = 0;
  let pushedWorkspaces;
  let draftReady = false;
  let draftDirty = false;
  let draftBusy = false;
  let sendingDraft = false;
  let searchTimer;
  let toastTimer;
  let undoAction;
  let edit;
  let compact = false;

  function notify(message, restore) {
    clearTimeout(toastTimer);
    undoAction = restore;
    $('toast-message').textContent = message;
    toast.hidden = false;
    undo.hidden = !restore;
    toastTimer = setTimeout(() => {
      toast.hidden = true;
      undoAction = undefined;
    }, restore ? 6_000 : 3_500);
  }

  function report(error) {
    $('sp-diagnostic-message').textContent = error?.message || String(error);
    $('sp-diagnostic').hidden = false;
  }

  async function perform(action) {
    try {
      await action();
    } catch (error) {
      report(error);
    }
  }

  function draftStatus(text, kind = '') {
    const label = $('draft-status');
    label.textContent = text;
    label.dataset.kind = kind;
  }

  function renderDraft() {
    const text = draft.value;
    const tags = new Set([...explicitTags, ...inlineTagMatches(text).map(match => match[1])]);
    const busy = draftBusy || !draftReady;
    draft.disabled = busy;
    draftSave.disabled = busy || !text.trim();
    draftClear.disabled = busy;
    draftClear.hidden = !text && tags.size === 0;
    draftSend.hidden = !(sendMessage || hostContext.conversationId);
    draftSend.disabled = busy || sendingDraft || !text.trim();
    for (const [tag, chip] of tagButtons) {
      chip.disabled = busy;
      chip.setAttribute('aria-pressed', String(tags.has(tag)));
    }
  }

  function loadDraft(value) {
    draft.value = value.text;
    const inlineTags = new Set(inlineTagMatches(value.text).map(match => match[1]));
    explicitTags = value.tags.filter(tag => !inlineTags.has(tag));
    draftReady = true;
    draftDirty = false;
    renderDraft();
    autoGrow(draft);
    const hasDraft = Boolean(value.text || value.tags.length);
    draftStatus(hasDraft ? '已自动保存' : '草稿为空', hasDraft ? 'saved' : '');
  }

  function scheduleDraftSave() {
    draftDirty = true;
    const revision = ++draftRevision;
    clearTimeout(draftTimer);
    draftStatus('保存中…');
    draftTimer = setTimeout(() => {
      const payload = { text: draft.value, tags: [...explicitTags] };
      draftWrites = draftWrites.then(async () => {
        if (revision !== draftRevision) return;
        try {
          const saved = await api.saveDraft(payload);
          if (revision === draftRevision) {
            draftDirty = false;
            const hasDraft = Boolean(saved.text || saved.tags.length);
            draftStatus(hasDraft ? '已自动保存' : '草稿为空', hasDraft ? 'saved' : '');
          }
        } catch (error) {
          if (revision === draftRevision) {
            draftStatus(error.message, 'error');
          }
        }
      });
    }, 400);
  }

  function draftChanged() {
    autoGrow(draft);
    renderDraft();
    scheduleDraftSave();
  }

  function toggleDraftTag(tag) {
    const matches = inlineTagMatches(draft.value).filter(match => match[1] === tag);
    if (explicitTags.includes(tag) || matches.length) {
      explicitTags = explicitTags.filter(value => value !== tag);
      for (const match of matches.reverse()) {
        let start = match.index;
        const end = start + match[0].length;
        if (start && draft.value[start - 1] === ' ' && (!draft.value[end] || draft.value[end] === ' ')) start -= 1;
        draft.setRangeText('', start, end, 'preserve');
      }
    } else {
      explicitTags.push(tag);
    }
    draftChanged();
  }

  async function saveNote() {
    if (draftSave.disabled) return;
    draftBusy = true;
    renderDraft();
    clearTimeout(draftTimer);
    draftRevision += 1;
    draftStatus('保存中…');
    try {
      await draftWrites;
      await api.createNote({
        text: draft.value, tags: explicitTags, clearDraft: true,
        workspace: hostContext.workspace, workspaceName: hostContext.workspaceName
      });
      loadDraft({ text: '', tags: [] });
      captureView.saved();
    } catch (error) {
      scheduleDraftSave();
      throw error;
    } finally {
      draftBusy = false;
      renderDraft();
      if (captureView.isOpen()) draft.focus();
    }
    await refresh();
  }

  function contextText(value) {
    return typeof value === 'string' ? value : '';
  }

  function workspaceLabel(uri) {
    const name = uri.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1);
    try {
      return decodeURIComponent(name);
    } catch {
      return name;
    }
  }

  async function refreshContext({ whenIdle = false } = {}) {
    if (whenIdle && !canRefresh()) return;
    const revision = ++contextRevision;
    const bridge = window.sidecar;
    const conversationId = contextText(bridge?.conversationId);
    const conversationChanged = hostContext.conversationId !== conversationId;
    hostContext.conversationId = conversationId;
    renderDraft();
    if (state && conversationChanged) renderNotes();
    const projectId = contextText(bridge?.projectId || bridge?.project?.id);
    const fallbackUri = contextText(bridge?.workspaceUri || bridge?.workspace?.uri);
    let workspaces = pushedWorkspaces;
    if (!workspaces && !fallbackUri && typeof bridge?.getWorkspaceUris === 'function') {
      try {
        workspaces = await bridge.getWorkspaceUris();
      } catch {
        // The panel can open without a workspace.
      }
    }
    if (revision !== contextRevision) return;
    const first = workspaces?.[0];
    const uri = contextText(first?.uri || first?.fsPath || first) || (!pushedWorkspaces ? fallbackUri : '');
    const workspace = uri || (!pushedWorkspaces ? projectId : '');
    const fallbackName = !pushedWorkspaces && (bridge?.workspaceName || bridge?.workspace?.name || bridge?.project?.name);
    const workspaceName = contextText(first?.name || fallbackName) || (uri ? workspaceLabel(uri) : '');
    const contextChanged = filters.workspace !== workspace || hostContext.workspaceName !== workspaceName;
    Object.assign(hostContext, { workspace, workspaceName, projectId });
    filters.workspace = workspace;
    if (contextChanged) await refresh({ whenIdle });
  }

  async function send(text, newConversation) {
    if (sendMessage) {
      await sendMessage(text);
      notify('已发送到当前对话');
      return;
    }
    const message = text;
    const projectId = hostContext.projectId || undefined;
    const agent = window.sidecar?.agent;
    if (newConversation) {
      const title = Array.from(text.trim().split(/\r?\n/)[0]).slice(0, 48).join('');
      if (agent) await agent.startConversation(message, title);
      else await api.startConversation({ message, title, projectId });
      notify('已发送到新对话');
    } else {
      const conversationId = hostContext.conversationId;
      if (agent) await agent.sendMessage(message, conversationId);
      else await api.sendMessage({ message, conversationId, projectId });
      notify('已发送到当前对话');
    }
  }

  function applyFilters(patch) {
    clearTimeout(searchTimer);
    Object.assign(filters, patch);
    search.value = filters.q;
    return perform(refresh);
  }

  function resetFilters() {
    return applyFilters({ scope: 'active', tag: '', q: '' });
  }

  function renderEmpty() {
    const filtered = Boolean(filters.tag || filters.q);
    let title = '还没有灵感';
    let detail = '从随手记写下第一条想法。';
    if (filtered) {
      title = '没有匹配的灵感';
      detail = '试试清除搜索或标签筛选。';
    } else if (filters.scope === 'pinned') {
      title = '还没有置顶灵感';
      detail = '置顶常用灵感，就能在这里快速找到。';
    } else if (filters.scope === 'workspace') {
      title = hostContext.workspace ? '当前项目还没有灵感' : '当前没有打开项目';
      detail = hostContext.workspace ? '在此项目中存入一条灵感即可。' : '打开一个项目后即可按项目查看。';
    } else if (filters.scope === 'archived') {
      title = '没有已归档的灵感';
      detail = '归档后的灵感会出现在这里。';
    }
    const empty = element('div', 'empty');
    empty.append(element('strong', '', title), element('p', '', detail));
    if (filtered || filters.scope !== 'active') empty.append(button('重置筛选', resetFilters));
    notes.append(empty);
  }

  function focusCardAction(id, name) {
    document.getElementById(`${id}-${name}`)?.focus();
  }

  function renderEditor(card, note) {
    const editor = element('div', 'note-editor');
    const input = element('textarea');
    input.value = edit.text;
    input.id = `${note.id}-editor`;
    input.maxLength = 50_000;
    input.setAttribute('aria-label', '编辑灵感正文');
    const actions = element('div', 'edit-actions');

    const cancel = () => {
      edit = undefined;
      renderNotes();
      focusCardAction(note.id, 'edit');
    };
    const save = button('保存 (Ctrl+Enter)', () => perform(async () => {
      if (!input.value.trim() || input.disabled) return;
      input.disabled = save.disabled = cancelButton.disabled = true;
      try {
        await api.updateNote(note.id, { text: input.value });
        edit = undefined;
        await refresh();
        focusCardAction(note.id, 'edit');
      } finally {
        input.disabled = cancelButton.disabled = false;
        save.disabled = !input.value.trim();
      }
    }), { className: 'primary', disabled: !input.value.trim() });
    const cancelButton = button('取消 (Esc)', cancel);
    input.addEventListener('input', () => {
      edit.text = input.value;
      save.disabled = !input.value.trim();
      autoGrow(input);
    });
    input.addEventListener('keydown', event => {
      if (event.isComposing) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        cancel();
      } else if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        save.click();
      }
    });
    actions.append(cancelButton, save);
    editor.append(input, actions);
    card.append(editor);
  }

  function renderNote(note) {
    const card = element('article', 'note');
    card.dataset.pinned = String(note.pinned);
    const meta = element('div', 'note-meta');
    const time = element('time', '', formatTime(note.updatedAt));
    time.dateTime = note.updatedAt;
    time.title = new Date(note.updatedAt).toLocaleString('zh-CN');
    meta.append(time);
    if (note.workspaceName || note.workspace) {
      const label = note.workspaceName || workspaceLabel(note.workspace);
      const workspace = element('span', 'workspace', label);
      workspace.title = label;
      meta.append(workspace);
    }
    if (note.pinned) meta.append(element('span', 'count', '置顶'));
    card.append(meta);
    if (edit?.id === note.id) {
      renderEditor(card, note);
      return card;
    }
    card.append(element('p', 'note-text', note.text));
    if (note.tags.length) {
      const chips = element('div', 'chips');
      for (const tag of note.tags) chips.append(button(`#${tag}`, () => applyFilters({ tag }), { className: 'chip' }));
      card.append(chips);
    }
    const actions = element('div', 'note-actions');
    function add(label, name, callback, className = 'quiet') {
      const action = button(label, () => perform(async () => {
        action.disabled = true;
        try {
          await callback();
        } finally {
          action.disabled = false;
        }
      }), { className });
      action.id = `${note.id}-${name}`;
      actions.append(action);
    }
    async function patch(fields, action) {
      await api.updateNote(note.id, fields);
      await refresh();
      focusCardAction(note.id, action);
    }
    add(note.pinned ? '取消置顶' : '置顶', 'pin', () => patch({ pinned: !note.pinned }, 'pin'));
    add('编辑', 'edit', () => {
      edit = { id: note.id, text: note.text };
      renderNotes();
      const editor = $(`${note.id}-editor`);
      editor.focus();
      editor.setSelectionRange(editor.value.length, editor.value.length);
    });
    add('复制', 'copy', async () => {
      await copyText(note.text);
      notify('已复制灵感');
    });
    if (sendMessage || hostContext.conversationId) add('发到对话', 'send', () => send(note.text, false));
    if (hostContext.canStart) add('新对话', 'new', () => send(note.text, true));
    add(note.archived ? '取消归档' : '归档', 'archive', () => patch({ archived: !note.archived }, 'archive'));
    add('删除', 'delete', async () => {
      const { deleted } = await api.deleteNote(note.id);
      notify('已删除灵感', async () => {
        await api.restoreNote(deleted);
        notify('已恢复灵感');
        await refresh();
      });
      await refresh();
    }, 'quiet danger');
    card.append(actions);
    return card;
  }

  function renderNotes() {
    const focused = document.activeElement;
    const selection = focused instanceof HTMLTextAreaElement ?
      [focused.selectionStart, focused.selectionEnd] : undefined;
    const restoreId = notes.contains(focused) ? focused.id : '';
    notes.replaceChildren();
    notes.setAttribute('aria-busy', 'false');
    if (!state.notes.length) {
      renderEmpty();
      return;
    }
    notes.append(...state.notes.map(renderNote));
    if (edit) {
      const editor = $(`${edit.id}-editor`);
      if (editor) autoGrow(editor);
    }
    const target = restoreId && $(restoreId);
    if (target) {
      target.focus({ preventScroll: true });
      if (selection) target.setSelectionRange(...selection);
    }
  }

  function renderState(next, syncDraft = false) {
    state = next;
    if (!draftReady || syncDraft) loadDraft(state.draft);
    $('view-label').textContent = views.get(filters.scope);
    $('view-count').textContent = state.counts[filters.scope];
    $('tag-label').textContent = filters.tag ? `#${filters.tag}` : '# 标签';
    $('tag-trigger').toggleAttribute('data-filtered', Boolean(filters.tag));
    document.title = state.counts.active ? `灵感草稿本 (${state.counts.active})` : '灵感草稿本';
    renderNotes();
  }

  const canRefresh = () => !draftDirty && !draftBusy && !edit;

  async function refresh({ whenIdle = false } = {}) {
    if (whenIdle && !canRefresh()) return;
    const draftVersion = draftRevision;
    const revision = ++viewRevision;
    const next = await api.state(filters);
    if (revision !== viewRevision) return;
    if (whenIdle && (!canRefresh() || draftVersion !== draftRevision)) return;
    renderState(next, whenIdle);
    if (mcp) return;
    try {
      await window.sidecar?.ui?.setTabTitle?.(document.title);
    } catch {
      // The scratchpad also runs without host tab controls.
    }
  }

  const captureView = bindCaptureView({
    trigger: $('capture-trigger'), panel: $('capture'), inline: mcp,
    focusDraft() { autoGrow(draft); draft.focus(); }
  });

  if (!mcp) syncTheme();
  for (const tag of suggestions) {
    const chip = button(`#${tag}`, () => toggleDraftTag(tag), { className: 'chip', disabled: true });
    $('draft-tags').append(chip);
    tagButtons.set(tag, chip);
  }
  renderDraft();

  createDropdown($('view-trigger'), () => [...views].map(([scope, label]) => ({
    label, count: state?.counts[scope] ?? 0, selected: filters.scope === scope,
    action: () => applyFilters({ scope, tag: '' })
  })));
  createDropdown($('tag-trigger'), () => [
    { label: '清除标签筛选', selected: !filters.tag, action: () => applyFilters({ tag: '' }) },
    ...(state?.allTags ?? []).map(({ tag, count }) => ({
      label: `#${tag}`, count, selected: filters.tag === tag, action: () => applyFilters({ tag })
    }))
  ]);
  createDropdown($('more-trigger'), () => [
    { label: '导出 Markdown', action: () => perform(async () => download(await api.exportMarkdown(filters))) },
    { label: '复制当前列表', disabled: !state?.notes.length, action: () => perform(async () => {
      await copyText(state.notes.map(note => note.text).join('\n\n'));
      notify('已复制当前列表');
    }) },
    { label: '清空已归档', disabled: !state?.counts.archived, action: () => perform(async () => {
      const { removed } = await api.clearArchived();
      notify(`已清空 ${removed} 条归档灵感`);
      await refresh();
    }) },
    { label: compact ? '关闭紧凑模式' : '切换紧凑模式', action: () => {
      compact = !compact;
      document.body.classList.toggle('compact', compact);
      try {
        localStorage.setItem('scratchpad-compact', String(compact));
      } catch { /* Storage may be unavailable in a sandboxed frame. */ }
    } }
  ]);
  try {
    compact = localStorage.getItem('scratchpad-compact') === 'true';
    document.body.classList.toggle('compact', compact);
  } catch { /* Storage may be unavailable in a sandboxed frame. */ }

  draft.addEventListener('input', draftChanged);
  draft.addEventListener('keydown', event => {
    if (!event.isComposing && (event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      perform(saveNote);
    }
  });
  draftSave.addEventListener('click', () => perform(saveNote));
  draftClear.addEventListener('click', () => {
    draft.value = '';
    explicitTags = [];
    draftChanged();
    draft.focus();
  });
  draftSend.addEventListener('click', () => perform(async () => {
    sendingDraft = true;
    renderDraft();
    try {
      await send(draft.value, false);
    } finally {
      sendingDraft = false;
      renderDraft();
    }
  }));
  undo.addEventListener('click', () => perform(async () => {
    const action = undoAction;
    if (!action) return;
    undo.disabled = true;
    try {
      await action();
    } finally {
      undo.disabled = false;
    }
  }));
  search.addEventListener('input', () => {
    filters.q = search.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => perform(refresh), 140);
  });
  search.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      applyFilters({ q: '' });
    }
  });
  document.addEventListener('keydown', event => {
    if (event.key === '/' && !event.ctrlKey && !event.altKey && !event.metaKey &&
        !event.target.closest?.('input, textarea, [contenteditable], [role="menu"]')) {
      event.preventDefault();
      search.focus();
    }
  });
  const refreshVisible = () => perform(() => refresh({ whenIdle: true }));
  window.addEventListener('focus', () => {
    if (!mcp) perform(() => refreshContext({ whenIdle: true }));
    refreshVisible();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshVisible();
  });
  window.addEventListener('resize', () => {
    if (captureView.isOpen()) autoGrow(draft);
  });

  if (initialState) renderState(initialState);
  perform(() => refresh({ whenIdle: true }));
  if (!mcp) {
    window.addEventListener('message', event => {
      if (event.source !== window.parent) return;
      const changed = contextText(window.sidecar?.conversationId) !== hostContext.conversationId;
      if (changed || ['workspace-change', 'project-change', 'sidecar-config'].includes(event.data?.type)) {
        perform(refreshContext);
      }
    });
    window.sidecar?.onWorkspaceChange?.(workspaces => {
      pushedWorkspaces = workspaces ?? [];
      return perform(refreshContext);
    });
    perform(refreshContext);
    perform(async () => {
      const health = await api.health();
      hostContext.canStart = health.hasAgentApi;
      if (state) renderNotes();
    });
  }
  return { refreshVisible };
}

if (!$('mcp-shell')) startScratchpad();
