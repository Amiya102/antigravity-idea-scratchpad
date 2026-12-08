import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createStore } from '../../sidecars/idea_scratchpad/lib/store.mjs';

const root = new URL('../../', import.meta.url);
const read = name => readFile(new URL(name, root), 'utf8');
const uri = 'ui://idea-scratchpad/app.html';
const mimeType = 'text/html;profile=mcp-app';
const toolNames = [
  'app_get_state', 'app_save_draft', 'app_create_note', 'app_update_note',
  'app_delete_note', 'app_restore_note', 'app_clear_archived', 'app_export_markdown'
];

test('Antigravity configuration points to the built stdio server', async () => {
  assert.deepEqual(JSON.parse(await read('mcp_config.json')), {
    mcpServers: { scratchpad: { command: 'node', args: ['${PLUGIN_ROOT}/mcp/server.mjs'] } }
  });
  const plugin = JSON.parse(await read('plugin.json'));
  assert.deepEqual(Object.keys(plugin).sort(), ['description', 'displayName', 'logo', 'name', 'version']);
  assert.equal(plugin.version, JSON.parse(await read('package.json')).version);
  assert.match(await read('mcp/server.mjs'), /from["']\.\.\/sidecars\/idea_scratchpad\/lib\/store\.mjs["']/);
});

test('MCP App bundles the SDK handshake and ships self-contained HTML', async () => {
  const html = await read('mcp/app.html');
  assert.ok(Buffer.byteLength(html) > 0 && Buffer.byteLength(html) < 2 * 1024 * 1024);
  assert.match(html, /ui\/initialize/);
  assert.match(html, /ui\/notifications\/initialized/);
  assert.match(html, /id="sp-diagnostic"/);
  assert.doesNotMatch(html, /<script\b[^>]*\bsrc\s*=|<link\b[^>]*\brel=["']stylesheet|<!-- sp:/i);
  for (const [, script] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    assert.doesNotThrow(() => new Function(script));
  }
  for (const file of await readdir(new URL('mcp-src/app/', root))) {
    if (file.endsWith('.js')) assert.doesNotMatch(await read(`mcp-src/app/${file}`), /\.innerHTML\b/);
  }
});

async function connect(t, dataDir, htmlPath) {
  const makeClient = () => new Client({ name: 'scratchpad-test', version: '1.0.0' });
  let client = makeClient();
  const args = [fileURLToPath(new URL('mcp/server.mjs', root))];
  const env = { IDEA_SCRATCHPAD_DATA_DIR: dataDir, ...(htmlPath && { IDEA_SCRATCHPAD_MCP_HTML: htmlPath }) };
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args, env }));
  } catch (error) {
    if (error.code !== 'EPERM') throw error;
    t.diagnostic('Process spawning is blocked here; using the SDK in-memory transport with the built server.');
    const previous = new Map(Object.keys(env).map(key => [key, process.env[key]]));
    const moduleUrl = new URL('mcp/server.mjs', root);
    moduleUrl.searchParams.set('test-data-dir', dataDir);
    for (const [key, value] of Object.entries(env)) process.env[key] = value;
    t.after(() => {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
    const { server } = await import(moduleUrl);
    const [view, service] = InMemoryTransport.createLinkedPair();
    t.after(() => server.close());
    await server.connect(service);
    client = makeClient();
    await client.connect(view);
  }
  t.after(() => client.close());
  return client;
}

async function temporaryDirectory(t) {
  const dir = await mkdtemp(path.resolve('.scratchpad-mcp-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('built MCP server serves the editor and shares the entire note lifecycle', async t => {
  const dataDir = await temporaryDirectory(t);
  const client = await connect(t, dataDir);
  const peer = createStore({ dataDir });
  assert.equal((await peer.getState()).draft.text, '');
  const { resources } = await client.listResources();
  assert.deepEqual(resources, [{ uri, name: '灵感草稿本', mimeType, _meta: { ui: { prefersBorder: false } } }]);
  const { contents } = await client.readResource({ uri });
  assert.equal(contents[0].mimeType, mimeType);
  assert.equal(contents[0].text, await read('mcp/app.html'));

  const { tools } = await client.listTools();
  const entry = tools.find(tool => tool.name === 'open_scratchpad');
  assert.deepEqual(entry.inputSchema, { type: 'object', properties: {} });
  assert.equal(entry.title, '灵感草稿本');
  assert.deepEqual(entry._meta, { ui: { resourceUri: uri } });
  const helpers = tools.filter(tool => tool.name !== 'open_scratchpad');
  assert.deepEqual(helpers.map(tool => tool.name).sort(), [...toolNames].sort());
  helpers.forEach(tool => assert.deepEqual(tool._meta.ui.visibility, ['app']));

  const call = (name, args = {}) => client.callTool({ name, arguments: args });
  const run = async (name, args) => {
    const result = await call(name, args);
    assert.equal(result.isError, undefined, result.content[0]?.text);
    assert.equal(result.content[0].type, 'text');
    assert.ok(result.structuredContent);
    return result.structuredContent;
  };
  assert.equal((await run('open_scratchpad')).counts.active, 0);
  const { draft } = await run('app_save_draft', { text: 'a draft #设计' });
  assert.deepEqual((await peer.getState()).draft, draft);
  const { note, state } = await run('app_create_note', {
    text: 'idea #设计', pinned: true, clearDraft: true, scope: 'pinned', tag: '设计'
  });
  assert.deepEqual(state.notes, [note]);
  assert.equal(state.draft.text, '');
  assert.deepEqual((await peer.getState()).notes, [note]);
  const sidecarNote = await peer.createNote({ text: 'sidecar idea' });
  assert.deepEqual((await run('app_get_state', { q: 'sidecar' })).notes, [sidecarNote]);
  const { note: updated } = await run('app_update_note', { id: note.id, text: 'Revised #设计', archived: true });
  assert.deepEqual((await peer.getState({ scope: 'archived' })).notes, [updated]);
  const { deleted } = await run('app_delete_note', { id: note.id });
  assert.deepEqual(deleted, updated);
  assert.deepEqual(await run('app_restore_note', { note: deleted }), { note: updated });
  assert.deepEqual((await peer.getState({ scope: 'archived' })).notes, [updated]);
  assert.match((await run('app_export_markdown', { scope: 'archived' })).markdown, /Revised #设计/);
  assert.deepEqual(await run('app_clear_archived'), { removed: 1 });
  assert.deepEqual((await peer.getState()).notes, [sidecarNote]);

  for (const [name, args] of [['app_delete_note', { id: note.id }], ['app_save_draft', { text: false }]]) {
    const error = await call(name, args);
    assert.equal(error.isError, true);
    assert.ok(error.content[0].text);
  }
});

test('the configured HTML override is read on every resource request', async t => {
  const dir = await temporaryDirectory(t);
  const html = path.join(dir, 'dev.html');
  await writeFile(html, '<h1>First</h1>');
  const client = await connect(t, dir, html);
  assert.equal((await client.readResource({ uri })).contents[0].text, '<h1>First</h1>');
  await writeFile(html, '<h1>Second</h1>');
  assert.equal((await client.readResource({ uri })).contents[0].text, '<h1>Second</h1>');
});
