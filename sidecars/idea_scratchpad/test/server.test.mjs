import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, realpath, rm, symlink, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createScratchpadServer } from '../server.mjs?fixture';

async function fixture(t, token = '', executeAgentApi) {
  const dataDir = await mkdtemp(path.resolve('.scratchpad-server-test-'));
  const server = createScratchpadServer({ dataDir, token, disableSupervisor: true, executeAgentApi });
  t.after(async () => {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await rm(dataDir, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin, dataDir,
    request: (route, { method = 'GET', body, raw, headers = {} } = {}) => fetch(origin + route, {
      method,
      headers: {
        ...(method !== 'GET' && { Origin: origin, 'Sec-Fetch-Site': 'same-origin' }),
        ...(body !== undefined || raw !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers
      },
      body: raw ?? (body === undefined ? undefined : JSON.stringify(body))
    })
  };
}

test('CLI listens when invoked through a directory junction or symlink', async t => {
  const moduleUrl = new URL('../server.mjs', import.meta.url);
  const modulePath = fileURLToPath(moduleUrl);
  const directory = await mkdtemp(path.resolve('.scratchpad-cli-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const alias = path.join(directory, 'sidecar-link');
  await symlink(path.dirname(modulePath), alias, process.platform === 'win32' ? 'junction' : 'dir');
  const entrypoint = path.join(alias, 'server.mjs');
  assert.notEqual(entrypoint, modulePath);
  assert.equal(await realpath(entrypoint), await realpath(modulePath));

  const createServer = http.createServer;
  let server;
  t.mock.method(http, 'createServer', (...args) => {
    server = createServer(...args);
    return server;
  });
  const argv = process.argv;
  const disabled = process.env.IDEA_SCRATCHPAD_DISABLE_SUPERVISOR;
  const signals = ['SIGINT', 'SIGTERM'];
  const originalListeners = new Set(signals.flatMap(signal => process.listeners(signal)));
  try {
    process.argv = [process.execPath, entrypoint, '--port', '0'];
    process.env.IDEA_SCRATCHPAD_DISABLE_SUPERVISOR = '1';
    // Load the resolved module with the unresolved CLI argument.
    await import(moduleUrl);
    assert.ok(server, 'The CLI guard should create a server for the aliased path');
    if (!server.listening) {
      await new Promise((resolve, reject) => {
        server.once('listening', resolve);
        server.once('error', reject);
      });
    }
    const { address, port } = server.address();
    assert.equal(address, '127.0.0.1');
    const response = await fetch(`http://${address}:${port}/`);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /__spModules/);
  } finally {
    process.argv = argv;
    if (disabled === undefined) delete process.env.IDEA_SCRATCHPAD_DISABLE_SUPERVISOR;
    else process.env.IDEA_SCRATCHPAD_DISABLE_SUPERVISOR = disabled;
    for (const signal of signals) {
      for (const listener of process.listeners(signal)) {
        if (!originalListeners.has(listener)) process.removeListener(signal, listener);
      }
    }
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await unlink(alias);
  }
});

test('serves bundled HTML, preload and uncached health over loopback', async t => {
  const { request, dataDir } = await fixture(t);
  for (const route of ['/', '/index.html']) {
    const response = await request(route);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^text\/html/);
    const html = await response.text();
    assert.match(html, /<title>灵感草稿本<\/title>/);
    assert.match(html, /<style>[\s\S]*__spModules/);
  }
  const preload = await request('/preload.js');
  assert.equal(preload.status, 200);
  assert.match(preload.headers.get('content-type'), /^application\/javascript/);
  assert.ok((await preload.text()).length > 0);
  const health = await request('/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('cache-control'), 'no-store');
  assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
  const payload = await health.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.dataDir, dataDir);
  assert.equal(payload.counts.all, 0);
  assert.equal(typeof payload.hasAgentApi, 'boolean');
});

test('full note lifecycle, filtered export and archive purge', async t => {
  const { request } = await fixture(t);
  const draft = await request('/api/draft', { method: 'PUT', body: { text: '想法 #灵感' } });
  assert.equal(draft.status, 200);
  assert.deepEqual((await draft.json()).tags, ['灵感']);
  const created = await request('/api/notes', {
    method: 'POST', body: { text: '想法 #灵感', clearDraft: true, workspace: 'demo', workspaceName: 'Demo' }
  });
  assert.equal(created.status, 201);
  const note = await created.json();
  const route = `/api/notes/${note.id}`;
  const state = await request('/api/state?scope=workspace&workspace=demo');
  const loaded = await state.json();
  assert.deepEqual(loaded.notes, [note]);
  assert.equal(loaded.draft.text, '');
  const patch = await request(route, { method: 'PATCH', body: { pinned: true, text: '新的正文 #想法' } });
  assert.equal(patch.status, 200);
  assert.equal((await patch.json()).pinned, true);
  const deletion = await request(route, { method: 'DELETE' });
  assert.equal(deletion.status, 200);
  const { deleted } = await deletion.json();
  assert.equal(deleted.id, note.id);
  assert.equal((await request(route, { method: 'DELETE' })).status, 404);
  assert.equal((await request(route, { method: 'PATCH', body: {} })).status, 404);
  const restore = await request('/api/notes/restore', { method: 'POST', body: { note: deleted } });
  assert.equal(restore.status, 200);
  assert.deepEqual(await restore.json(), deleted);
  const exportFile = await request('/api/export.md?scope=pinned');
  assert.match(exportFile.headers.get('content-type'), /^text\/markdown/);
  assert.equal(exportFile.headers.get('content-disposition'), 'attachment; filename="idea-scratchpad.md"');
  assert.match(await exportFile.text(), /项目 Demo[\s\S]*新的正文 #想法/);
  await request(route, { method: 'PATCH', body: { archived: true } });
  const cleared = await request('/api/notes/clear-archived', { method: 'POST' });
  assert.deepEqual(await cleared.json(), { ok: true, removed: 1 });
  assert.equal((await (await request('/api/state?scope=all')).json()).counts.all, 0);
});

test('token authenticates protected reads and writes via header or query', async t => {
  const { request } = await fixture(t, 'test-token');
  for (const route of ['/', '/index.html', '/preload.js', '/api/health']) {
    assert.equal((await request(route)).status, 200);
  }
  const headers = { 'x-sidecar-token': 'test-token' };
  const body = { text: 'draft' };
  assert.equal((await request('/api/state')).status, 401);
  assert.equal((await request('/api/state?token=test-token')).status, 200);
  assert.equal((await request('/api/state', { headers })).status, 200);
  assert.equal((await request('/api/draft', { method: 'PUT', body })).status, 401);
  assert.equal((await request('/api/draft', {
    method: 'PUT', body, headers: { 'x-sidecar-token': 'wrong' }
  })).status, 401);
  assert.equal((await request('/api/draft', { method: 'PUT', body, headers })).status, 200);
  assert.equal((await request('/api/draft?token=test-token', { method: 'PUT', body })).status, 200);
  assert.equal((await request('/_sidecar/send-message', { method: 'POST', body: {} })).status, 401);
});

test('tokenless writes require a loopback host, matching Origin and same-origin fetch metadata', async t => {
  const { request } = await fixture(t);
  const body = { text: 'test' };
  for (const headers of [
    { Origin: 'https://other.example' },
    { 'Sec-Fetch-Site': 'cross-site' },
    { Host: 'other.example', Origin: 'http://other.example' },
    { Origin: '', 'Sec-Fetch-Site': '' }
  ]) {
    assert.equal((await request('/api/draft', { method: 'PUT', body, headers })).status, 403);
  }
  assert.equal((await request('/api/state', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await request('/api/draft', { method: 'PUT', body })).status, 200);
});

test('oversized bodies and invalid JSON return structured errors', async t => {
  const { request } = await fixture(t);
  const oversized = await request('/api/draft', { method: 'PUT', body: { text: 'x'.repeat(256 * 1024) } });
  assert.equal(oversized.status, 413);
  assert.equal((await oversized.json()).ok, false);
  for (const raw of ['{ bad-json', 'null', '[]']) {
    const invalid = await request('/api/draft', { method: 'PUT', raw });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).ok, false);
  }
  const purge = await request('/api/notes/clear-archived', { method: 'POST', raw: '{' });
  assert.equal(purge.status, 400);
  assert.equal((await purge.json()).ok, false);
});

test('bridge validates messages and reports when Agent API is unavailable', async t => {
  const previous = process.env.ANTIGRAVITY_AGENTAPI_EXE;
  delete process.env.ANTIGRAVITY_AGENTAPI_EXE;
  t.after(() => {
    if (previous === undefined) delete process.env.ANTIGRAVITY_AGENTAPI_EXE;
    else process.env.ANTIGRAVITY_AGENTAPI_EXE = previous;
  });
  const { request } = await fixture(t);
  const route = '/_sidecar/send-message';
  const send = body => request(route, { method: 'POST', body });
  assert.equal((await send({ conversationId: '../bad', message: 'hello' })).status, 400);
  assert.equal((await send({ conversationId: 'valid-id', message: '  ' })).status, 400);
  const response = await send({ conversationId: 'valid-id', message: 'hello' });
  assert.equal(response.status, 503);
  const payload = await response.json();
  assert.equal(payload.ok, false);
  assert.equal(payload.error, 'agentapi_unavailable');
  assert.equal(typeof payload.message, 'string');
  for (const [route, body] of [
    ['/_sidecar/new-conversation', { message: 'hello' }],
    ['/_sidecar/get-conversation-metadata', { conversationId: 'valid-id' }]
  ]) {
    assert.equal((await request(route, { method: 'POST', body })).status, 503);
  }
});

test('bridge routes use SDK argument order and expose raw Agent API results', async t => {
  const previous = process.env.ANTIGRAVITY_AGENTAPI_EXE;
  process.env.ANTIGRAVITY_AGENTAPI_EXE = process.execPath;
  t.after(() => {
    if (previous === undefined) delete process.env.ANTIGRAVITY_AGENTAPI_EXE;
    else process.env.ANTIGRAVITY_AGENTAPI_EXE = previous;
  });
  const metadata = { response: { conversationMetadata: { metadata: { projectId: 'resolved-project' } } } };
  const calls = [];
  const { request } = await fixture(t, '', (exe, args, options, done) => {
    calls.push({ exe, args, options });
    if (args.at(-1) === 'failed') return done(new Error('CLI failed'));
    if (args.at(-1) === 'invalid-json') return done(null, 'invalid');
    if (args[1] === 'get-conversation-metadata') return done(null, JSON.stringify(metadata));
    if (args[1] === 'new-conversation') return done(null, '  \n');
    return done(null, '{"response":{"sent":true}}');
  });
  const post = (endpoint, body) => request(`/_sidecar/${endpoint}`, { method: 'POST', body });
  let response = await post('send-message', {
    conversationId: 'conversation-1', title: 'An idea', message: '--literal message', projectId: 'project-1'
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { response: { sent: true } });
  assert.equal(calls[0].exe, process.execPath);
  assert.deepEqual(calls[0].args, ['agentapi', 'send-message', '--title', 'An idea', 'conversation-1', '--literal message']);
  assert.equal(calls[0].options.env.ANTIGRAVITY_PROJECT_ID, 'project-1');
  assert.equal(calls[0].options.shell, undefined);
  for (const [model, expected] of [[undefined, 'flash'], ['pro', 'pro']]) {
    response = await post('new-conversation', { title: 'Unused title', model, message: 'hello' });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {});
    assert.deepEqual(calls.at(-1).args, ['agentapi', 'new-conversation', '--model', expected, 'hello']);
  }
  response = await post('get-conversation-metadata', { conversationId: 'conversation-1' });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), metadata);
  assert.deepEqual(calls.at(-1).args, ['agentapi', 'get-conversation-metadata', 'conversation-1']);
  for (const message of ['failed', 'invalid-json']) {
    response = await post('send-message', { conversationId: 'conversation-1', message });
    assert.equal(response.status, 502);
    const result = await response.json();
    assert.equal(result.ok, false);
    assert.equal(result.error, 'agentapi_failed');
    assert.equal(typeof result.message, 'string');
    assert.deepEqual(calls.at(-1).args, ['agentapi', 'send-message', 'conversation-1', message]);
  }
});
