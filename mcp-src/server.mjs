import { readFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema, ListResourcesRequestSchema, ListToolsRequestSchema, ReadResourceRequestSchema
} from '@modelcontextprotocol/sdk/types.js';
import { badRequest, createStore } from '../sidecars/idea_scratchpad/lib/store.mjs';

const name = '灵感草稿本';
const uri = 'ui://idea-scratchpad/app.html';
const store = createStore();
const resource = { uri, name, mimeType: 'text/html;profile=mcp-app', _meta: { ui: { prefersBorder: false } } };
const server = new Server({ name: 'idea-scratchpad', version: '1.3.0' }, {
  capabilities: { resources: {}, tools: {} }
});
const tools = new Map();
const string = { type: 'string' };
const boolean = { type: 'boolean' };
const tags = { type: 'array', items: string };
const filters = {
  scope: { ...string, enum: ['active', 'pinned', 'workspace', 'archived', 'all'] },
  tag: string, q: string, workspace: string
};
const appOnly = { ui: { visibility: ['app'] } };

function register(name, description, properties, required, handler, { title, meta = appOnly } = {}) {
  const inputSchema = { type: 'object', properties };
  if (required.length) inputSchema.required = required;
  tools.set(name, { descriptor: { name, title, description, inputSchema, _meta: meta }, handler });
}

register('open_scratchpad', '打开灵感草稿本视图，随时记录与管理灵光一现的想法。', {}, [],
  () => store.getState({ scope: 'active' }), {
    title: name,
    meta: { ui: { resourceUri: uri } }
  });
register('app_get_state', '读取草稿和筛选后的灵感。', filters, [], args => store.getState(args));
register('app_save_draft', '保存随手记。', { text: string, tags }, ['text'],
  async args => ({ draft: await store.saveDraft(args) }));
register('app_create_note', '存入新的灵感。', {
  ...filters, text: string, tags, pinned: boolean, workspaceName: string, clearDraft: boolean
}, ['text'], async args => {
  const note = await store.createNote(args);
  return { note, state: await store.getState(args) };
});
register('app_update_note', '更新灵感。', {
  id: string, text: string, tags, pinned: boolean, archived: boolean
}, ['id'], async ({ id, ...patch }) => ({ note: existing(await store.updateNote(id, patch)) }));
register('app_delete_note', '删除灵感。', { id: string }, ['id'],
  async ({ id }) => ({ deleted: existing(await store.deleteNote(id)) }));
register('app_restore_note', '恢复已删除的灵感。', { note: { type: 'object' } }, ['note'],
  async ({ note }) => ({ note: await store.restoreNote(note) }));
register('app_clear_archived', '清空已归档的灵感。', {}, [], async () => ({ removed: await store.clearArchived() }));
register('app_export_markdown', '导出 Markdown。', filters, [],
  async args => ({ markdown: await store.exportMarkdown(args) }));

function existing(note) {
  if (!note) throw new Error('未找到这条灵感。');
  return note;
}

function matches(value, schema) {
  if (schema.enum && !schema.enum.includes(value)) return false;
  if (schema.type === 'array') return Array.isArray(value) && value.every(item => matches(item, schema.items));
  if (schema.type === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value);
  return typeof value === schema.type;
}

function validate(args, schema) {
  for (const key of schema.required ?? []) {
    if (!Object.hasOwn(args, key)) throw badRequest(`缺少参数 ${key}。`);
  }
  const input = {};
  for (const [key, property] of Object.entries(schema.properties)) {
    if (!Object.hasOwn(args, key)) continue;
    if (!matches(args[key], property)) throw badRequest(`参数 ${key} 无效。`);
    input[key] = args[key];
  }
  return input;
}

server.setRequestHandler(ListResourcesRequestSchema, () => ({ resources: [resource] }));
server.setRequestHandler(ReadResourceRequestSchema, async request => {
  if (request.params.uri !== uri) throw new Error('未找到草稿本视图。');
  const html = await readFile(process.env.IDEA_SCRATCHPAD_MCP_HTML || new URL('./app.html', import.meta.url));
  if (html.byteLength >= 10 * 1024 * 1024) throw new Error('草稿本视图必须小于 10 MiB。');
  return { contents: [{ uri, mimeType: resource.mimeType, _meta: resource._meta, text: html.toString('utf8') }] };
});
server.setRequestHandler(ListToolsRequestSchema, () => ({
  tools: [...tools.values()].map(tool => tool.descriptor)
}));
server.setRequestHandler(CallToolRequestSchema, async request => {
  try {
    const tool = tools.get(request.params.name);
    if (!tool) throw new Error('未找到草稿本工具。');
    const args = validate(request.params.arguments ?? {}, tool.descriptor.inputSchema);
    const structuredContent = await tool.handler(args);
    return { content: [{ type: 'text', text: tool.descriptor.description }], structuredContent };
  } catch (error) {
    return { isError: true, content: [{ type: 'text', text: error.message }] };
  }
});

function isMainModule(entrypoint) {
  if (!entrypoint) return false;
  const modulePath = fileURLToPath(import.meta.url);
  try {
    return realpathSync(entrypoint) === realpathSync(modulePath);
  } catch {
    return path.resolve(entrypoint) === path.resolve(modulePath);
  }
}

if (isMainModule(process.argv[1])) await server.connect(new StdioServerTransport());

export { server };
