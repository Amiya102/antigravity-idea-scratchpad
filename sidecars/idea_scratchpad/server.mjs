import http from 'node:http';
import { existsSync, realpathSync, watch } from 'node:fs';
import { readFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { badRequest, createStore } from './lib/store.mjs';
import { createUiBundle } from './lib/ui-bundle.mjs';
import { startNativeToolbar } from './lib/native-toolbar.mjs';
import { getConversationMetadata, hasAgentApi, sendMessage, startConversation } from './lib/agent-bridge.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(here, '../..');
const host = '127.0.0.1';
const bodyLimit = 256 * 1024;
const loopbackHost = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i;
const bridgeRoutes = new Map([
  ['/_sidecar/send-message', sendMessage],
  ['/_sidecar/new-conversation', startConversation],
  ['/_sidecar/get-conversation-metadata', getConversationMetadata]
]);

function fallbackPreload() {
  const root = document.documentElement;
  window.addEventListener('message', event => {
    if (event.source !== window.parent || event.data?.type !== 'theme-change') return;
    const tokens = event.data.payload?.cssVariables ?? event.data.variables ?? event.data.payload?.variables ??
      event.data.data?.variables ?? event.data.theme ?? event.data.payload;
    if (!tokens || typeof tokens !== 'object') return;
    for (const [key, value] of Object.entries(tokens)) {
      if (/^--[\w-]+$/.test(key) && typeof value === 'string') root.style.setProperty(key, value);
    }
  });
  if (window.sidecar || !/^https?:$/.test(location.protocol)) return;
  const token = new URLSearchParams(location.search).get('token');
  window.sidecar = {
    fetch(resource, options = {}) {
      const url = new URL(resource, location.origin);
      if (url.origin !== location.origin) throw new Error('仅支持同源请求。');
      const headers = new Headers(options.headers);
      if (token) headers.set('x-sidecar-token', token);
      return window.fetch(url, { ...options, headers });
    }
  };
}

async function loadPreload() {
  const candidates = [];
  try {
    candidates.push(new URL(import.meta.resolve('sidecar_sdk/preload.js')));
  } catch {
    // The SDK is optional in standalone mode.
  }
  candidates.push(path.join(here, '../../../../node_modules/sidecar_sdk/preload.js'));
  for (const file of candidates) {
    try {
      return await readFile(file, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    }
  }
  return `(${fallbackPreload.toString()})();`;
}

function json(response, status, payload) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(payload));
}

async function readJson(request, { optional = false } = {}) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > bodyLimit) {
      request.resume();
      throw Object.assign(new Error('请求体超过 256 KB。'), { status: 413 });
    }
    chunks.push(chunk);
  }
  if (optional && size === 0) return;
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw badRequest('请求体不是有效的 JSON。');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw badRequest('请求体必须是 JSON 对象。');
  return body;
}

function matchesToken(candidate, expected) {
  if (typeof candidate !== 'string') return false;
  const left = Buffer.from(candidate);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function authorization(request, url, token, protectedRead) {
  const { headers, method } = request;
  const read = method === 'GET';
  if (read && !protectedRead) return 0;
  if (token) {
    return matchesToken(headers['x-sidecar-token'], token) ||
      matchesToken(url.searchParams.get('token'), token) ? 0 : 401;
  }
  const local = loopbackHost.test(headers.host ?? '');
  const sameOrigin = headers.origin === `http://${headers.host}`;
  const sameSite = headers['sec-fetch-site'] === 'same-origin';
  if (!local) return 403;
  if (!read) return sameOrigin && sameSite ? 0 : 403;
  return (headers.origin && !sameOrigin) ||
    (headers['sec-fetch-site'] && !sameSite && headers['sec-fetch-site'] !== 'none') ? 403 : 0;
}

function startSupervisor(server, address) {
  const marker = path.join(pluginRoot, '.update-in-progress');
  let changeTimer;
  let watcher;
  let socket;
  let lastSuccess = Date.now();
  let dirty = existsSync(marker);
  const stop = () => server.close();

  function checkLanguageServer() {
    let endpoint;
    try {
      endpoint = new URL(address.includes('://') ? address : `tcp://${address}`);
    } catch {
      // An invalid address follows the same failure deadline as a refused connection.
    }
    if (endpoint?.hostname && endpoint.port) {
      socket = net.createConnection({ host: endpoint.hostname.replace(/^\[|\]$/g, ''), port: Number(endpoint.port) });
      socket.setTimeout(5_000, () => socket.destroy());
      socket.once('error', () => socket.destroy());
      socket.once('connect', () => {
        lastSuccess = Date.now();
        socket.destroy();
      });
      socket.once('close', checkDeadline);
    } else {
      checkDeadline();
    }
  }

  function checkDeadline() {
    if (Date.now() - lastSuccess >= 120_000) stop();
  }

  function checkUpdate() {
    if (existsSync(marker)) {
      changeTimer = setTimeout(checkUpdate, 1_500);
    } else if (dirty) {
      stop();
    }
  }

  try {
    watcher = watch(pluginRoot, { recursive: true, persistent: false }, (_, filename) => {
      const file = filename?.replaceAll('\\', '/');
      if (!file || /^(?:\.update-in-progress|plugin\.json|logo\.svg|README\.md)$/.test(file) ||
          /^sidecars\/idea_scratchpad(?:$|\/(?:app|lib)(?:\/|$)|\/(?:server\.mjs|index\.html|sidecar\.json)$)/.test(file)) {
        dirty = true;
        clearTimeout(changeTimer);
        changeTimer = setTimeout(checkUpdate, 1_500);
      }
    });
    watcher.on('error', error => console.error('[sidecar] file watcher:', error.message));
  } catch (error) {
    console.error('[sidecar] file watcher:', error.message);
  }
  if (dirty) changeTimer = setTimeout(checkUpdate, 1_500);
  checkLanguageServer();
  const probeTimer = setInterval(checkLanguageServer, 30_000);
  server.once('close', () => {
    watcher?.close();
    clearInterval(probeTimer);
    clearTimeout(changeTimer);
    socket?.destroy();
  });
}

export function createScratchpadServer({
  dataDir, token = process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN,
  disableSupervisor = process.env.IDEA_SCRATCHPAD_DISABLE_SUPERVISOR === '1',
  executeAgentApi, nativeToolbar = false
} = {}) {
  const store = createStore({ dataDir });
  let toolbarStatus = 'disabled';
  const bundle = createUiBundle();
  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, `http://${host}`);
      const route = url.pathname;
      const method = request.method;
      const api = route.startsWith('/api/');
      const bridge = route.startsWith('/_sidecar/');
      const publicGet = method === 'GET' && ['/', '/index.html', '/preload.js', '/api/health'].includes(route);
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('Referrer-Policy', 'no-referrer');
      const denied = authorization(request, url, token, (api || bridge) && !publicGet);
      if (denied) return json(response, denied, { ok: false, error: denied === 401 ? 'unauthorized' : 'forbidden' });

      if (method === 'GET' && (route === '/' || route === '/index.html')) {
        const html = await bundle(await loadPreload());
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return response.end(html);
      }
      if (method === 'GET' && route === '/preload.js') {
        const preload = await loadPreload();
        response.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        return response.end(preload);
      }

      const filters = Object.fromEntries(['scope', 'tag', 'q', 'workspace']
        .filter(key => url.searchParams.has(key)).map(key => [key, url.searchParams.get(key)]));
      if (method === 'GET' && route === '/api/health') {
        const { counts } = await store.getState();
        return json(response, 200, { ok: true, dataDir: store.dataDir, counts, hasAgentApi: hasAgentApi(), toolbarStatus });
      }
      if (method === 'GET' && route === '/api/state') return json(response, 200, await store.getState(filters));
      if (method === 'GET' && route === '/api/export.md') {
        const markdown = await store.exportMarkdown(filters);
        response.writeHead(200, {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Disposition': 'attachment; filename="idea-scratchpad.md"'
        });
        return response.end(markdown);
      }
      if (method === 'PUT' && route === '/api/draft') {
        return json(response, 200, await store.saveDraft(await readJson(request)));
      }
      if (method === 'POST' && route === '/api/notes') {
        return json(response, 201, await store.createNote(await readJson(request)));
      }
      if (method === 'POST' && route === '/api/notes/restore') {
        const body = await readJson(request);
        return json(response, 200, await store.restoreNote(body.note ?? body));
      }
      if (method === 'POST' && route === '/api/notes/clear-archived') {
        await readJson(request, { optional: true });
        return json(response, 200, { ok: true, removed: await store.clearArchived() });
      }
      const noteRoute = /^\/api\/notes\/(note_[a-z0-9]+_[a-z0-9]+)$/.exec(route);
      if (noteRoute && method === 'PATCH') {
        const note = await store.updateNote(noteRoute[1], await readJson(request));
        if (note) return json(response, 200, note);
      }
      if (noteRoute && method === 'DELETE') {
        await readJson(request, { optional: true });
        const deleted = await store.deleteNote(noteRoute[1]);
        if (deleted) return json(response, 200, { ok: true, deleted });
      }
      if (method === 'POST' && bridgeRoutes.has(route)) {
        const result = await bridgeRoutes.get(route)(await readJson(request), executeAgentApi);
        if (result.ok) return json(response, 200, result.data);
        const status = result.error === 'agentapi_unavailable' ? 503 : 502;
        return json(response, status, result);
      }
      return json(response, 404, { ok: false, error: 'not_found', message: '未找到请求的内容。' });
    } catch (error) {
      const status = error.status ?? 500;
      if (status === 500) console.error('[sidecar]', error);
      return json(response, status, {
        ok: false, error: status === 500 ? 'internal_error' : 'invalid_request',
        message: status === 500 ? '草稿本暂时无法完成请求。' : error.message
      });
    }
  });
  const address = process.env.ANTIGRAVITY_LS_ADDRESS;
  if (nativeToolbar) {
    server.once('listening', () => {
      const stop = startNativeToolbar({ store, onStatus: status => { toolbarStatus = status; } });
      server.once('close', () => void stop());
    });
  }
  if (address && !disableSupervisor) server.once('listening', () => startSupervisor(server, address));
  return server;
}

function isMainModule(entrypoint) {
  if (!entrypoint) return false;
  const modulePath = fileURLToPath(import.meta.url);
  try {
    return realpathSync(entrypoint) === realpathSync(modulePath);
  } catch {
    return path.resolve(entrypoint) === path.resolve(modulePath);
  }
}

if (isMainModule(process.argv[1])) {
  const index = process.argv.indexOf('--port', 2);
  const value = index >= 0 ? process.argv[index + 1] :
    process.env.ANTIGRAVITY_SIDECAR_WEB_PORT ?? process.env.PORT ?? '0';
  if (!/^\d+$/.test(value ?? '') || Number(value) > 65535) {
    console.error('[sidecar] invalid port');
    process.exitCode = 1;
  } else {
    const nativeToolbar = process.env.IDEA_SCRATCHPAD_NATIVE_TOOLBAR === '1';
    const server = createScratchpadServer({ nativeToolbar });
    server.on('error', error => {
      console.error('[sidecar]', error.message);
      process.exitCode = 1;
    });
    server.listen(Number(value), host, () => {
      console.log(`[sidecar] listening on ${host}:${server.address().port}`);
    });
    process.once('SIGINT', () => server.close());
    process.once('SIGTERM', () => server.close());
  }
}
