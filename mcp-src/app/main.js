import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';
import { startScratchpad } from '../../sidecars/idea_scratchpad/app/main.js';
import { downloadMarkdown } from '../../sidecars/idea_scratchpad/app/ui.js';

const app = new App({ name: 'idea-scratchpad', version: '1.3.0' });
const systemTheme = matchMedia('(prefers-color-scheme: dark)');
let hostTheme;
let initialState;
let editor;

function updateTheme() {
  applyDocumentTheme(hostTheme ?? (systemTheme.matches ? 'dark' : 'light'));
}

function applyContext(context) {
  hostTheme = context?.theme ?? hostTheme;
  updateTheme();
  if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables);
}

function errorMessage(result) {
  return result.content?.find(block => block.type === 'text')?.text || '草稿本请求失败。';
}

function showError(error) {
  document.getElementById('sp-diagnostic-message').textContent = error.message;
  document.getElementById('sp-diagnostic').hidden = false;
}

async function call(name, args = {}) {
  const result = await app.callServerTool({ name, arguments: args });
  if (result.isError || !result.structuredContent) throw new Error(errorMessage(result));
  return result.structuredContent;
}

const api = {
  state: filters => call('app_get_state', filters),
  saveDraft: async draft => (await call('app_save_draft', draft)).draft,
  createNote: note => call('app_create_note', note),
  updateNote: (id, patch) => call('app_update_note', { id, ...patch }),
  deleteNote: id => call('app_delete_note', { id }),
  restoreNote: note => call('app_restore_note', { note }),
  clearArchived: () => call('app_clear_archived'),
  exportMarkdown: async filters => (await call('app_export_markdown', filters)).markdown
};

async function sendMessage(text) {
  const result = await app.sendMessage({ role: 'user', content: [{ type: 'text', text }] });
  if (result.isError) throw new Error('无法发送到当前对话。');
}

async function download(text) {
  if (!app.getHostCapabilities()?.downloadFile) return downloadMarkdown(text);
  const result = await app.downloadFile({
    contents: [{ type: 'resource', resource: {
      uri: 'file:///idea-scratchpad.md', mimeType: 'text/markdown', text
    } }]
  });
  if (result.isError) throw new Error('无法下载 Markdown。');
}

app.ontoolinput = () => editor?.refreshVisible();
app.ontoolresult = result => {
  if (result.isError) {
    showError(new Error(errorMessage(result)));
    return;
  }
  if (editor) editor.refreshVisible();
  else if (result.structuredContent?.draft && Array.isArray(result.structuredContent.notes)) {
    initialState = result.structuredContent;
  }
};
app.onhostcontextchanged = applyContext;
systemTheme.addEventListener('change', updateTheme);
updateTheme();

async function connect() {
  await app.connect();
  applyContext(app.getHostContext());
  editor = startScratchpad({
    api, mcp: true, initialState, download,
    sendMessage: app.getHostCapabilities()?.message ? sendMessage : undefined
  });
}

connect().catch(showError);
