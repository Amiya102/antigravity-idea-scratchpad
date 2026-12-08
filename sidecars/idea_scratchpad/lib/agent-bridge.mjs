import { execFile } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { badRequest } from './store.mjs';

const unavailable = () => ({
  ok: false,
  error: 'agentapi_unavailable',
  message: '当前环境未提供 Antigravity 对话接口。'
});

const failed = message => ({ ok: false, error: 'agentapi_failed', message });

export function hasAgentApi(exe = process.env.ANTIGRAVITY_AGENTAPI_EXE) {
  if (!exe) return false;
  try {
    accessSync(exe, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function validateId(id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
    throw badRequest('对话 ID 无效。');
  }
}

function validateMessage(message) {
  if (typeof message !== 'string' || !message.trim() || message.includes('\0')) {
    throw badRequest('请输入要发送的消息。');
  }
}

function optionalText(value, name) {
  if (value === undefined || value === '') return '';
  if (typeof value !== 'string' || value.includes('\0')) throw badRequest(`字段 ${name} 无效。`);
  return value;
}

function run(args, projectId, execute = execFile) {
  const exe = process.env.ANTIGRAVITY_AGENTAPI_EXE;
  if (!hasAgentApi(exe)) return Promise.resolve(unavailable());
  const options = {
    encoding: 'utf8', windowsHide: true, timeout: 10000, maxBuffer: 8 * 1024 * 1024
  };
  if (projectId) options.env = { ...process.env, ANTIGRAVITY_PROJECT_ID: projectId };
  return new Promise(resolve => {
    execute(exe, ['agentapi', ...args], options, (error, stdout) => {
      if (error) {
        resolve(error.code === 'ENOENT' ? unavailable() : failed(
          error.killed ? 'Antigravity 对话请求超时。' : 'Antigravity 未能完成对话请求。'
        ));
        return;
      }
      const output = stdout.trim();
      try {
        resolve({ ok: true, data: output ? JSON.parse(output) : {} });
      } catch {
        resolve(failed('Antigravity 返回了无效的 JSON。'));
      }
    });
  });
}

export function sendMessage({ conversationId, message, title, projectId }, execute) {
  validateId(conversationId);
  validateMessage(message);
  const label = optionalText(title, 'title');
  const args = ['send-message', ...(label ? ['--title', label] : []), conversationId, message];
  return run(args, optionalText(projectId, 'projectId'), execute);
}

export function startConversation({ message, model, projectId }, execute) {
  validateMessage(message);
  const selected = optionalText(model, 'model');
  return run(['new-conversation', '--model', selected || 'flash', message],
    optionalText(projectId, 'projectId'), execute);
}

export function getConversationMetadata({ conversationId }, execute) {
  validateId(conversationId);
  return run(['get-conversation-metadata', conversationId], undefined, execute);
}
