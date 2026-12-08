import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

const world = 'idea-scratchpad-toolbar';
const opener = "typeof window.electronNative === 'object' && typeof window.nativeStorage === 'object' && typeof window.extensions === 'object'";

export function parseActivePort(value) {
  const [rawPort, endpoint, ...extra] = value.trim().split(/\r?\n/);
  const port = Number(rawPort);
  if (!/^\d{1,5}$/.test(rawPort) || port < 1 || port > 65535 || extra.length ||
      !/^\/devtools\/browser\/[\w-]+$/.test(endpoint ?? '')) return null;
  return { port, endpoint };
}

export function targetOrigin(target) {
  if (target.type !== 'page') return null;
  try {
    const url = new URL(target.url);
    return url.protocol === 'https:' && url.hostname === '127.0.0.1' && url.port &&
      !url.username && !url.password ? url.origin : null;
  } catch { return null; }
}

export function toolbarActions(store) {
  return async ({ action, text, tags }) => {
    if (action === 'open') return (await store.getState()).draft;
    if (action === 'draft') return store.saveDraft({ text, tags });
    if (action === 'save') {
      await store.createNote({ text, tags, clearDraft: true });
      return { text: '', tags: [] };
    }
    throw new Error('未知的随手记操作。');
  };
}

function connect(url, onEvent) {
  const socket = new WebSocket(url);
  const pending = new Map();
  let next = 0;
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { reject(new Error('调试连接超时')); socket.close(); }, 2500);
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener('close', () => { clearTimeout(timer); reject(new Error('调试连接已关闭')); }, { once: true });
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('调试连接不可用')); }, { once: true });
  });
  socket.addEventListener('close', () => {
    for (const { reject, timer } of pending.values()) { clearTimeout(timer); reject(new Error('调试连接已关闭')); }
    pending.clear();
  });
  socket.addEventListener('message', ({ data }) => {
    let event;
    try { event = JSON.parse(data); } catch { return; }
    const call = pending.get(event.id);
    if (!call) { if (event.method) onEvent(event); return; }
    pending.delete(event.id);
    clearTimeout(call.timer);
    if (event.error) call.reject(new Error(event.error.message));
    else call.resolve(event.result);
  });
  return {
    get open() { return socket.readyState === WebSocket.OPEN; },
    close() { socket.close(); },
    async send(method, params = {}, sessionId) {
      await ready;
      const id = ++next;
      return new Promise((resolve, reject) => {
        if (socket.readyState !== WebSocket.OPEN) { reject(new Error('调试连接已关闭')); return; }
        const timer = setTimeout(() => { pending.delete(id); reject(new Error('调试请求超时')); }, 2500);
        pending.set(id, { resolve, reject, timer });
        try { socket.send(JSON.stringify({ id, method, params, sessionId })); }
        catch (error) { pending.delete(id); clearTimeout(timer); reject(error); }
      });
    }
  };
}

const evaluate = async (send, expression, contextId) => {
  const result = await send('Runtime.evaluate', { expression, contextId, returnByValue: true });
  if (result.exceptionDetails) throw new Error('随手记页面初始化失败');
  return result.result.value;
};

export function startNativeToolbar({ store, onStatus, profile = process.env.IDEA_SCRATCHPAD_HOST_PROFILE ||
  (process.env.APPDATA && path.join(process.env.APPDATA, 'Antigravity')) }) {
  const action = toolbarActions(store);
  const binding = '__ideaScratchpad_' + randomBytes(8).toString('hex');
  const sessions = new Map();
  let client, known, timer, stopped = false;
  let poll;
  let assets;
  const push = status => { if (!stopped) onStatus(status); };
  const jsString = value => JSON.stringify(value).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');

  function onEvent(event) {
    if (event.method === 'Target.detachedFromTarget') {
      sessions.delete(event.params.sessionId);
      return;
    }
    const session = sessions.get(event.sessionId);
    if (!session || event.method !== 'Runtime.bindingCalled' || event.params.name !== binding) return;
    const { payload, executionContextId } = event.params;
    if (payload.length > 350000 || session.contextId !== executionContextId) return;
    let request;
    try { request = JSON.parse(payload); } catch { return; }
    if (!Number.isSafeInteger(request?.id) || session.inFlight >= 4) return;
    session.inFlight++;
    Promise.resolve().then(() => action(request)).then(
      value => ({ value }), error => ({ error: error.status && error.status < 500 ? error.message : '无法读写草稿，请重试。' })
    ).then(reply => evaluate(session.send,
      `globalThis.__ideaScratchpadToolbar?.reply(${request.id},${jsString(reply)})`, executionContextId)
    ).catch(() => {}).finally(() => { session.inFlight--; });
  }

  async function detach(session) {
    if (session.contextId) await evaluate(session.send, 'globalThis.__ideaScratchpadToolbar?.dispose()', session.contextId).catch(() => {});
    sessions.delete(session.id);
    await Promise.allSettled([
      session.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: session.scriptId }).catch(() => {}),
      session.send('Runtime.removeBinding', { name: binding }).catch(() => {})
    ]);
    await session.connection.send('Target.detachFromTarget', { sessionId: session.id }).catch(() => {});
  }

  async function attach(target, origin) {
    const connection = client;
    const { sessionId: id } = await connection.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
    const send = (method, params) => connection.send(method, params, id);
    const session = { id, targetId: target.targetId, origin, send, connection, inFlight: 0 };
    try {
      const found = await evaluate(send, `location.origin === ${jsString(origin)} && (${opener})`);
      if (!found || stopped) return;
      await send('Runtime.enable');
      await send('Runtime.addBinding', { name: binding, executionContextName: world });
      const [script, css] = await assets;
      const source = `(() => { if (window !== top || location.origin !== ${jsString(origin)}) return;\n${script}\nmountScratchpadToolbar(${jsString(binding)}, ${jsString(css)}); })();`;
      const registered = await send('Page.addScriptToEvaluateOnNewDocument', { source, worldName: world });
      session.scriptId = registered.identifier;
      session.source = source;
      sessions.set(id, session);
    } finally {
      if (!sessions.has(id)) await detach(session);
    }
  }

  async function refresh(session) {
    const { frameTree } = await session.send('Page.getFrameTree');
    const { executionContextId } = await session.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: world });
    session.contextId = executionContextId;
    if (stopped) return;
    let status = await evaluate(session.send, 'globalThis.__ideaScratchpadToolbar?.status()', executionContextId);
    if (!status) {
      await evaluate(session.send, session.source, executionContextId);
      status = await evaluate(session.send, 'globalThis.__ideaScratchpadToolbar?.status()', executionContextId);
    }
    return status;
  }

  async function check() {
    if (!profile) return push('waiting-for-debug-port');
    const info = parseActivePort(await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => ''));
    if (!info) return push('waiting-for-debug-port');
    const address = `127.0.0.1:${info.port}`;
    const key = address + info.endpoint;
    if (!client?.open || known !== key) {
      const response = await fetch(`http://${address}/json/version`, { redirect: 'error', signal: AbortSignal.timeout(1800) });
      const version = await response.json();
      if (!response.ok || !/\bAntigravity\//i.test(version['User-Agent'] ?? '') ||
          version.webSocketDebuggerUrl !== `ws://${key}`) return push('waiting-for-debug-port');
      if (stopped) return;
      client?.close();
      sessions.clear();
      client = connect(`ws://${key}`, onEvent);
      known = key;
    }
    const { targetInfos } = await client.send('Target.getTargets');
    const hubs = new Map(targetInfos.map(target => [target.targetId, targetOrigin(target)]).filter(([, origin]) => origin));
    for (const session of sessions.values()) {
      if (hubs.get(session.targetId) !== session.origin) await detach(session);
      else hubs.delete(session.targetId);
    }
    for (const target of targetInfos) {
      if (stopped) return;
      if (hubs.has(target.targetId)) await attach(target, hubs.get(target.targetId)).catch(() => {});
    }
    let status = 'waiting-for-toolbar';
    for (const session of sessions.values()) {
      if (stopped) return;
      try { if (await refresh(session) === 'mounted') status = 'mounted'; }
      catch { await detach(session); }
    }
    push(status);
  }

  assets = Promise.all(['native-toolbar.js', 'native-toolbar.css'].map(name => readFile(new URL(name, import.meta.url), 'utf8')));
  assets.catch(() => {});
  function tick() {
    poll = check().catch(() => push('waiting-for-debug-port')).finally(() => {
      if (!stopped) timer = setTimeout(tick, 2500);
    });
  }
  tick();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await poll;
    await Promise.allSettled([...sessions.values()].map(detach));
    client?.close();
  };
}
