import { copyFile, mkdir, open, readFile, rename, rm, stat, unlink } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

const tagPattern = /^[\p{L}\p{N}_-]{1,24}$/u;
const noteIdPattern = /^note_[a-z0-9]+_[a-z0-9]+$/;
const emptyDraft = () => ({ text: '', tags: [], updatedAt: null });
const emptyStore = () => ({ version: 1, draft: emptyDraft(), notes: [] });
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isDate = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const validText = value => typeof value === 'string' && value.length <= 50_000;
const validTags = value => Array.isArray(value) && value.length <= 20 &&
  value.every(tag => typeof tag === 'string' && tagPattern.test(tag));

export const defaultDataDir = () =>
  process.env.IDEA_SCRATCHPAD_DATA_DIR || path.join(os.homedir(), '.gemini', 'scratchpad');

export function badRequest(message) {
  return Object.assign(new Error(message), { status: 400 });
}

export function extractInlineTags(text) {
  const matches = text.matchAll(/(?<![\p{L}\p{N}_#-])#([\p{L}\p{N}_-]{1,24})(?![\p{L}\p{N}_-])/gu);
  return [...new Set(Array.from(matches, match => match[1]))];
}

function normalizeTags(text, values = []) {
  if (!Array.isArray(values)) throw badRequest('标签必须为数组。');
  const explicit = values.map(value => {
    if (typeof value !== 'string') throw badRequest('标签必须为文本。');
    const tag = value.trim().replace(/^#+/, '').trim();
    if (!tagPattern.test(tag)) throw badRequest('标签限 1–24 个字母、数字、下划线或连字符。');
    return tag;
  });
  const tags = [...new Set([...explicit, ...extractInlineTags(text)])];
  if (tags.length > 20) throw badRequest('最多可使用 20 个标签。');
  return tags;
}

function validateText(text, allowEmpty = false) {
  if (!validText(text)) throw badRequest('正文必须为文本，最多 50,000 个字符。');
  if (!allowEmpty && !text.trim()) throw badRequest('请输入灵感内容。');
}

function validNote(note) {
  return isObject(note) && typeof note.id === 'string' && noteIdPattern.test(note.id) &&
    validText(note.text) && Boolean(note.text.trim()) && validTags(note.tags) &&
    typeof note.pinned === 'boolean' && typeof note.archived === 'boolean' &&
    typeof note.workspace === 'string' && typeof note.workspaceName === 'string' &&
    isDate(note.createdAt) && isDate(note.updatedAt);
}

function validStore(data) {
  return isObject(data) && data.version === 1 && isObject(data.draft) &&
    validText(data.draft.text) && validTags(data.draft.tags) &&
    (data.draft.updatedAt === null || isDate(data.draft.updatedAt)) &&
    Array.isArray(data.notes) && data.notes.every(validNote) &&
    new Set(data.notes.map(note => note.id)).size === data.notes.length;
}

function validateFields(input, fields, type) {
  for (const field of fields) {
    if (Object.hasOwn(input, field) && typeof input[field] !== type) {
      throw badRequest(`字段 ${field} 的类型无效。`);
    }
  }
}

async function replaceFile(temp, file) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await rename(temp, file);
      return;
    } catch (error) {
      if (process.platform !== 'win32' || attempt === 5 || !['EPERM', 'EBUSY'].includes(error.code)) {
        throw error;
      }
      await new Promise(resolve => setTimeout(resolve, attempt * 20));
    }
  }
}

async function statIfPresent(file) {
  try {
    return await stat(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

const signature = info => `${info.mtimeMs}:${info.size}:${info.ino}`;

async function unlinkMatching(file, expected) {
  if (!expected) return;
  const current = await statIfPresent(file);
  if (!current || signature(current) !== expected) return;
  try {
    await unlink(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

const isStale = info => info && Date.now() - info.mtimeMs > 10_000;

async function reclaimStaleLock(lockPath, existing) {
  // Serialize reclaimers so a second one cannot unlink a replacement lock.
  const claim = `${lockPath}.reap`;
  let handle;
  try {
    handle = await open(claim, 'wx', 0o600);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const previous = await statIfPresent(claim);
    if (isStale(previous)) await unlinkMatching(claim, signature(previous));
    return;
  }
  let claimed;
  try {
    claimed = signature(await handle.stat());
    await unlinkMatching(lockPath, signature(existing));
  } finally {
    await handle.close();
    await unlinkMatching(claim, claimed);
  }
}

async function lockStorage(lockPath) {
  const deadline = Date.now() + 5_000;
  while (true) {
    try {
      return await open(lockPath, 'wx', 0o600);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    const existing = await statIfPresent(lockPath);
    if (isStale(existing)) {
      try {
        await reclaimStaleLock(lockPath, existing);
      } catch (error) {
        if (!['EPERM', 'EBUSY'].includes(error.code)) throw error;
      }
    }
    if (Date.now() >= deadline) {
      throw Object.assign(new Error('草稿本正在保存，请稍后重试。'), { status: 503 });
    }
    await new Promise(resolve => setTimeout(resolve, 15 + Math.floor(Math.random() * 26)));
  }
}

function selectState(data, { scope = 'active', tag = '', q = '', workspace = '' } = {}) {
  const scopes = {
    active: note => !note.archived,
    pinned: note => !note.archived && note.pinned,
    workspace: note => !note.archived && Boolean(workspace) && note.workspace === workspace,
    archived: note => note.archived,
    all: () => true
  };
  if (!Object.hasOwn(scopes, scope)) throw badRequest('未知的灵感视图。');
  const counts = {};
  for (const [key, matches] of Object.entries(scopes)) counts[key] = data.notes.filter(matches).length;
  const scoped = data.notes.filter(scopes[scope]);
  const tags = new Map();
  for (const note of scoped) {
    for (const value of note.tags) tags.set(value, (tags.get(value) ?? 0) + 1);
  }
  const allTags = [...tags].map(([value, count]) => ({ tag: value, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-CN'));
  const query = q.trim().toLowerCase();
  const normalizedTag = tag.trim().replace(/^#+/, '').trim();
  const notes = scoped.filter(note =>
    (!normalizedTag || note.tags.includes(normalizedTag)) &&
    (!query || [note.text, note.workspaceName, ...note.tags.map(value => `#${value}`)]
      .some(value => value.toLowerCase().includes(query)))
  ).sort((a, b) => (scope === 'archived' ? 0 : Number(b.pinned) - Number(a.pinned)) ||
    Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return { draft: data.draft, notes, allTags, counts };
}

export function createStore({ dataDir = defaultDataDir() } = {}) {
  dataDir = path.resolve(dataDir);
  const file = path.join(dataDir, 'notes.json');
  const lockPath = path.join(dataDir, 'notes.json.lock');
  let data;
  let fileSignature;
  let queue = Promise.resolve();
  let lockSignature;

  async function ownsLock() {
    const current = await statIfPresent(lockPath);
    return current && signature(current) === lockSignature;
  }

  async function persist(next) {
    const temp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      const handle = await open(temp, 'wx', 0o600);
      try {
        await handle.writeFile(JSON.stringify(next, null, 2) + '\n');
        await handle.sync();
      } finally {
        await handle.close();
      }
      if (!await ownsLock()) throw new Error('草稿本写入锁已失效，请重试。');
      await replaceFile(temp, file);
      fileSignature = signature(await stat(file));
    } finally {
      await rm(temp, { force: true }).catch(() => {});
    }
    data = next;
  }

  async function load() {
    const info = await statIfPresent(file);
    if (!info) {
      await persist(emptyStore());
      return;
    }
    const current = signature(info);
    if (data && fileSignature === current) return;
    const content = await readFile(file, 'utf8');
    try {
      const parsed = JSON.parse(content);
      if (validStore(parsed)) {
        data = parsed;
        fileSignature = current;
        return;
      }
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    const stamp = new Date().toISOString().replaceAll(':', '-');
    await copyFile(file, path.join(dataDir, `notes.corrupt.${stamp}-${randomBytes(3).toString('hex')}.json`));
    await persist(emptyStore());
  }

  function run(operation) {
    const result = queue.then(async () => {
      await mkdir(dataDir, { recursive: true });
      const handle = await lockStorage(lockPath);
      lockSignature = undefined;
      try {
        lockSignature = signature(await handle.stat());
        await load();
        return structuredClone(await operation());
      } finally {
        await handle.close();
        await unlinkMatching(lockPath, lockSignature);
      }
    });
    queue = result.catch(() => {});
    return result;
  }

  return {
    dataDir,
    getState: filters => run(() => selectState(data, filters)),
    saveDraft: ({ text, tags }) => run(async () => {
      validateText(text, true);
      const draft = { text, tags: normalizeTags(text, tags), updatedAt: new Date().toISOString() };
      await persist({ ...data, draft });
      return draft;
    }),
    createNote: input => run(async () => {
      const { text, tags, pinned = false, workspace = '', workspaceName = '', clearDraft = false } = input;
      validateText(text);
      validateFields(input, ['pinned', 'clearDraft'], 'boolean');
      validateFields(input, ['workspace', 'workspaceName'], 'string');
      const now = new Date();
      const note = {
        id: `note_${now.getTime().toString(36)}_${randomBytes(8).toString('hex')}`,
        text, tags: normalizeTags(text, tags), pinned, archived: false, workspace, workspaceName,
        createdAt: now.toISOString(), updatedAt: now.toISOString()
      };
      await persist({ ...data, draft: clearDraft ? emptyDraft() : data.draft, notes: [...data.notes, note] });
      return note;
    }),
    updateNote: (id, patch) => run(async () => {
      const previous = data.notes.find(note => note.id === id);
      if (!previous) return null;
      validateFields(patch, ['pinned', 'archived'], 'boolean');
      const text = Object.hasOwn(patch, 'text') ? patch.text : previous.text;
      validateText(text);
      const previousInline = extractInlineTags(previous.text);
      const tags = normalizeTags(text, Object.hasOwn(patch, 'tags') ? patch.tags :
        previous.tags.filter(tag => !previousInline.includes(tag)));
      const note = {
        ...previous, text, tags, pinned: patch.pinned ?? previous.pinned,
        archived: patch.archived ?? previous.archived, updatedAt: new Date().toISOString()
      };
      await persist({ ...data, notes: data.notes.map(item => item.id === id ? note : item) });
      return note;
    }),
    deleteNote: id => run(async () => {
      const deleted = data.notes.find(note => note.id === id);
      if (!deleted) return null;
      await persist({ ...data, notes: data.notes.filter(note => note.id !== id) });
      return deleted;
    }),
    restoreNote: note => run(async () => {
      if (!validNote(note)) throw badRequest('无法恢复无效的灵感。');
      const existing = data.notes.find(item => item.id === note.id);
      if (existing) return existing;
      await persist({ ...data, notes: [...data.notes, structuredClone(note)] });
      return note;
    }),
    clearArchived: () => run(async () => {
      const notes = data.notes.filter(note => !note.archived);
      const removed = data.notes.length - notes.length;
      if (removed) await persist({ ...data, notes });
      return removed;
    }),
    exportMarkdown: filters => run(() => {
      const { draft, notes } = selectState(data, filters);
      const sections = ['# 灵感草稿本'];
      if (draft.text.trim()) sections.push(formatMarkdown('随手记', draft));
      for (const note of notes) {
        const title = note.archived ? '已归档灵感' : note.pinned ? '置顶灵感' : '灵感';
        sections.push(formatMarkdown(title, note));
      }
      return sections.join('\n\n') + '\n';
    })
  };
}

function formatMarkdown(title, entry) {
  const workspace = entry.workspaceName || entry.workspace;
  const label = workspace?.replace(/[\\`*_{}\[\]()#+.!<>|~\r\n]/g, char =>
    /\s/.test(char) ? ' ' : '\\' + char);
  const metadata = [
    entry.createdAt && entry.createdAt !== entry.updatedAt && `创建于 ${new Date(entry.createdAt).toISOString()}`,
    entry.updatedAt && `更新于 ${new Date(entry.updatedAt).toISOString()}`,
    label && `项目 ${label}`,
    entry.tags.length && entry.tags.map(tag => `#${tag}`).join(' ')
  ].filter(Boolean).join(' · ');
  return [`## ${title}`, metadata, entry.text.trim()].filter(Boolean).join('\n\n');
}
