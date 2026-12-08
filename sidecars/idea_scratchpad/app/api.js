async function request(path, method = 'GET', body, markdown = false) {
  const init = { method, headers: {} };
  const token = new URLSearchParams(location.search).get('token');
  if (token) init.headers['x-sidecar-token'] = token;
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  let response;
  const bridge = window.sidecar;
  if (bridge?.fetch) {
    response = await bridge.fetch(path, init);
  } else {
    response = await window.fetch(path, init);
  }
  if (response.ok && markdown) return response.text();
  const result = await response.json();
  if (!response.ok || result?.ok === false) {
    throw new Error(result?.message || `草稿本请求失败（${response.status}）。`);
  }
  return result;
}

function filtered(path, filters) {
  return `${path}?${new URLSearchParams(filters)}`;
}

export const api = {
  health: () => request('/api/health'),
  state: filters => request(filtered('/api/state', filters)),
  saveDraft: draft => request('/api/draft', 'PUT', draft),
  createNote: note => request('/api/notes', 'POST', note),
  updateNote: (id, patch) => request(`/api/notes/${encodeURIComponent(id)}`, 'PATCH', patch),
  deleteNote: id => request(`/api/notes/${encodeURIComponent(id)}`, 'DELETE'),
  restoreNote: note => request('/api/notes/restore', 'POST', { note }),
  clearArchived: () => request('/api/notes/clear-archived', 'POST'),
  exportMarkdown: filters => request(filtered('/api/export.md', filters), 'GET', undefined, true),
  sendMessage: payload => request('/_sidecar/send-message', 'POST', payload),
  startConversation: payload => request('/_sidecar/new-conversation', 'POST', payload)
};
