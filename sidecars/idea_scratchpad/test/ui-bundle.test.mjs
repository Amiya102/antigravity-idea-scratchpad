import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createUiBundle, moduleOrder } from '../lib/ui-bundle.mjs';

const root = new URL('../../../', import.meta.url);
const sidecar = new URL('../', import.meta.url);
const read = url => readFile(url, 'utf8');

test('plugin and sidecar manifests expose the allowed UI entry point', async () => {
  const plugin = JSON.parse(await read(new URL('plugin.json', root)));
  assert.deepEqual(Object.keys(plugin).sort(), ['description', 'displayName', 'logo', 'name', 'version']);
  assert.equal(plugin.displayName, '灵感草稿本');
  assert.equal(plugin.logo, 'logo.svg');
  const logo = await read(new URL(plugin.logo, root));
  assert.match(logo, /<svg\b[^>]*width="128"[^>]*height="128"/);
  const manifest = JSON.parse(await read(new URL('sidecar.json', sidecar)));
  assert.equal(manifest.has_web_ui, true);
  assert.equal(manifest.restart_policy, 'always');
  assert.deepEqual(manifest.ui_config.views, [
    { entrypoint: 'SIDECAR_UI_ENTRYPOINT_AUX_PANE', path: '/', title: '灵感草稿本' }
  ]);
});

test('classic bundle inlines assets, isolates modules, and has valid JavaScript', async () => {
  const bundle = createUiBundle();
  const html = await bundle('window.exampleSdk = true;');
  assert.equal(await bundle('window.exampleSdk = true;'), html);
  assert.match(html, /<style>[\s\S]*--sp-bg[\s\S]*<\/style>/);
  assert.match(html, /<section id="sp-diagnostic" role="alert" hidden>/);
  assert.doesNotMatch(html, /<!--\s*sp:|<script[^>]+src=|<link[^>]+stylesheet|type="module"/);
  assert.deepEqual(moduleOrder, ['ui.js', 'api.js', 'dropdown.js', 'capture-view.js', 'main.js']);
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]);
  assert.equal(scripts.length, 3);
  for (const script of scripts) assert.doesNotThrow(() => new Function(script));
  const app = scripts.at(-1);
  const offsets = moduleOrder.map(name => app.indexOf(`__spModules["${name}"] =`));
  assert.ok(offsets.every((offset, i) => offset >= 0 && (i === 0 || offset > offsets[i - 1])));
  assert.doesNotMatch(app, /^\s*(?:import|export)\s+/m);
});

test('bundle invalidates edited assets and escapes raw closing tags', async t => {
  const directory = await mkdtemp(path.resolve('.scratchpad-bundle-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await cp(new URL('app/', sidecar), path.join(directory, 'app'), { recursive: true });
  await cp(new URL('index.html', sidecar), path.join(directory, 'index.html'));
  const bundle = createUiBundle({ directory });
  const before = await bundle();
  const css = path.join(directory, 'app', 'styles.css');
  const ui = path.join(directory, 'app', 'ui.js');
  await writeFile(css, (await read(css)) + '\n/* </STYLE> */\n');
  await writeFile(ui, (await read(ui)) + '\nexport const closingTag = "</SCRIPT>";\n');
  const after = await bundle();
  assert.notEqual(before, after);
  assert.ok(after.includes('<\\/STYLE>'));
  assert.ok(after.includes('<\\/SCRIPT>'));
  const scripts = [...after.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 2);
  assert.doesNotThrow(() => new Function(scripts.at(-1)[1]));
});

test('dynamic app code uses DOM construction for content', async () => {
  const app = new URL('app/', sidecar);
  const files = await readdir(app);
  for (const name of files.filter(name => name.endsWith('.js'))) {
    assert.doesNotMatch(await read(new URL(name, app)), /\.innerHTML\b/);
  }
});

test('host workspace pushes take precedence over stale reads and Agent SDK methods handle sends', async () => {
  function node() {
    return {
      value: '', dataset: {}, classList: { toggle() {} }, listeners: {},
      addEventListener(name, callback) { this.listeners[name] = callback; },
      append() {}, contains: () => false, focus() {}, replaceChildren() {}, setAttribute() {}, toggleAttribute() {}
    };
  }
  const nodes = new Map();
  const byId = id => {
    if (!nodes.has(id)) nodes.set(id, node());
    return nodes.get(id);
  };
  const requests = [];
  const sends = [];
  const fakeWindow = node();
  const fakeDocument = { ...node(), body: node(), visibilityState: 'visible' };
  let sharedDraft = { text: '', tags: [] };
  let pushWorkspace;
  let finishWorkspaceRead;
  const host = {
    conversationId: 'active-conversation',
    onWorkspaceChange: callback => { pushWorkspace = callback; },
    getWorkspaceUris: () => new Promise(resolve => { finishWorkspaceRead = resolve; }),
    agent: {
      sendMessage: (...args) => sends.push(['sdk send', ...args]),
      startConversation: (...args) => sends.push(['sdk new', ...args])
    }
  };
  const api = {
    health: async () => ({ hasAgentApi: true }),
    state: async filters => {
      requests.push({ ...filters });
      return { draft: sharedDraft, notes: [], counts: { active: 0 } };
    },
    createNote: async note => requests.push(note),
    sendMessage: payload => sends.push(['http send', payload]),
    startConversation: payload => sends.push(['http new', payload])
  };
  const globals = {
    $: byId, autoGrow() {}, button: node, createDropdown() {}, element: node, inlineTagMatches: () => [],
    bindCaptureView: () => ({ saved() {}, isOpen: () => true }),
    syncTheme() {}, sidecarApi: api, downloadMarkdown() {}, window: { ...fakeWindow, sidecar: host },
    document: fakeDocument, HTMLTextAreaElement: class {},
    localStorage: { getItem: () => null }, setTimeout() {}, clearTimeout() {}
  };
  const source = await read(new URL('app/main.js', sidecar));
  const boot = new Function(...Object.keys(globals), source.replace(/^import .*$/gm, '')
    .replace('export function', 'function')
    .replace('return { refreshVisible };', 'return { send, saveNote };') + '\nreturn startScratchpad();');
  const { send, saveNote } = boot(...Object.values(globals));
  await pushWorkspace([{ uri: 'file:///work/second', name: 'Second workspace' }]);
  finishWorkspaceRead(['file:///work/stale']);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.at(-1).workspace, 'file:///work/second');
  byId('draft').value = 'An idea';
  byId('draft-save').disabled = false;
  await saveNote();
  assert.deepEqual(requests.at(-2), {
    text: 'An idea', tags: [], clearDraft: true, workspace: 'file:///work/second', workspaceName: 'Second workspace'
  });
  await pushWorkspace([]);
  assert.equal(requests.at(-1).workspace, '');
  await send('Current idea', false);
  await send('New idea\nWith details', true);
  delete host.agent;
  await send('Fallback', false);
  assert.deepEqual(sends, [
    ['sdk send', 'Current idea', 'active-conversation'],
    ['sdk new', 'New idea\nWith details', 'New idea'],
    ['http send', { message: 'Fallback', conversationId: 'active-conversation', projectId: undefined }]
  ]);

  sharedDraft = { text: 'Saved in the other pane', tags: [] };
  fakeDocument.listeners.visibilitychange();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(byId('draft').value, sharedDraft.text);

  byId('draft').value = 'Unsaved local draft';
  byId('draft').listeners.input();
  sharedDraft = { text: 'Another external change', tags: [] };
  const previousRequests = requests.length;
  fakeWindow.listeners.focus();
  fakeDocument.listeners.visibilitychange();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, previousRequests);
  assert.equal(byId('draft').value, 'Unsaved local draft');
});

test('theme changes prioritize host CSS tokens and body CSS overrides preload defaults', async () => {
  const source = await read(new URL('app/ui.js', sidecar));
  const root = { dataset: {} };
  let receiveMessage;
  const canvas = {
    clearRect() {}, fillRect() {},
    getImageData() { return { data: this.fillStyle === '#181818' ? [24, 24, 24, 255] : [255, 255, 255, 255] }; }
  };
  const parent = {};
  const globals = {
    window: { parent, addEventListener: (_, callback) => { receiveMessage = callback; } },
    document: { documentElement: root, createElement: () => ({ getContext: () => canvas }) },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    CSS: { supports: () => true }, MutationObserver: class { observe() {} },
    cancelAnimationFrame() {}, requestAnimationFrame: callback => callback()
  };
  new Function(...Object.keys(globals), source.replace(/^export /gm, '') + '\nsyncTheme();')(...Object.values(globals));
  assert.equal(root.dataset.theme, 'light');
  receiveMessage({
    source: parent,
    data: { type: 'theme-change', variables: { '--background': '#fff' },
      payload: { cssVariables: { '--background': '#181818' } } }
  });
  assert.equal(root.dataset.theme, 'dark');
  const css = await read(new URL('app/styles.css', sidecar));
  assert.match(css, /html\s*\{\s*background: var\(--sp-bg\);\s*color: var\(--sp-text\);/);
  const body = css.match(/^body\s*\{([^}]+)\}/m)[1];
  assert.match(body, /background: var\(--sp-bg\) !important;/);
  assert.match(body, /color: var\(--sp-text\) !important;/);
  assert.match(body, /font-family: inherit !important;/);
});
