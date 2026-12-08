import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createStore, extractInlineTags } from '../lib/store.mjs';

async function fixture(t) {
  const directory = await mkdtemp(path.resolve('.scratchpad-store-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return createStore({ dataDir: directory });
}

test('draft persists and note creation can clear it in the same transaction', async t => {
  const store = await fixture(t);
  const draft = await store.saveDraft({ text: '构思 #灵感 #Design_2 #灵感', tags: [' #问题 ', '灵感'] });
  assert.deepEqual(draft.tags, ['问题', '灵感', 'Design_2']);
  const reopened = createStore({ dataDir: store.dataDir });
  assert.deepEqual((await reopened.getState()).draft, draft);
  await assert.rejects(reopened.createNote({ text: '   ', clearDraft: true }), { status: 400 });
  assert.deepEqual((await reopened.getState()).draft, draft);
  const note = await reopened.createNote({ ...draft, clearDraft: true });
  assert.match(note.id, /^note_[a-z0-9]+_[a-z0-9]+$/);
  const onDisk = JSON.parse(await readFile(path.join(store.dataDir, 'notes.json'), 'utf8'));
  assert.deepEqual(onDisk.draft, { text: '', tags: [], updatedAt: null });
  assert.deepEqual(onDisk.notes, [note]);
});

test('validation handles Unicode hashtags, tag count, and text length', async t => {
  const store = await fixture(t);
  assert.deepEqual(extractInlineTags('(#中文-2) #OK_1 #OK_1 #abcdefghijklmnopqrstuvwxy C#sharp'), ['中文-2', 'OK_1']);
  for (const text of [17, '', 'x'.repeat(50_001)]) {
    await assert.rejects(store.createNote({ text }), { status: 400 });
  }
  await assert.rejects(store.saveDraft({ text: null }), { status: 400 });
  await assert.rejects(store.createNote({ text: 'note', tags: ['bad tag'] }), { status: 400 });
  await assert.rejects(store.createNote({ text: '#inline', tags: Array.from({ length: 20 }, (_, i) => `a${i}`) }), { status: 400 });
  const note = await store.createNote({ text: 'x'.repeat(50_000), tags: Array.from({ length: 20 }, (_, i) => `a${i}`) });
  assert.equal(note.tags.length, 20);
});

test('workspace, tag and search filters plus counts, editing, pinning, and archive order', async t => {
  const store = await fixture(t);
  const first = await store.createNote({ text: 'First #旧', workspace: 'alpha', workspaceName: 'Alpha Studio', tags: ['保留'] });
  const second = await store.createNote({ text: 'Second #新', workspace: 'beta' });
  const edited = await store.updateNote(first.id, { text: 'Edited #新', pinned: true });
  assert.equal(edited.createdAt, first.createdAt);
  assert.deepEqual(edited.tags, ['保留', '新']);
  const active = await store.getState({ workspace: 'alpha' });
  assert.deepEqual(active.notes.map(note => note.id), [first.id, second.id]);
  assert.deepEqual(active.allTags[0], { tag: '新', count: 2 });
  assert.deepEqual(active.counts, { active: 2, pinned: 1, workspace: 1, archived: 0, all: 2 });
  assert.deepEqual((await store.getState({ scope: 'workspace', workspace: 'alpha' })).notes, [edited]);
  assert.deepEqual((await store.getState({ scope: 'workspace' })).notes, []);
  assert.deepEqual((await store.getState({ scope: 'pinned', tag: '#新', q: 'ALPHA studio' })).notes, [edited]);
  assert.deepEqual((await store.getState({ tag: '新', q: 'second' })).notes, [second]);
  await store.updateNote(first.id, { archived: true });
  await new Promise(resolve => setTimeout(resolve, 5));
  await store.updateNote(second.id, { archived: true });
  assert.deepEqual((await store.getState()).notes, []);
  assert.deepEqual((await store.getState({ scope: 'archived' })).notes.map(note => note.id), [second.id, first.id]);
  assert.deepEqual((await store.getState({ scope: 'all' })).notes.map(note => note.id), [first.id, second.id]);
  await store.updateNote(first.id, { archived: false });
  assert.equal(await store.clearArchived(), 1);
  assert.equal(await store.clearArchived(), 0);
  assert.equal((await store.getState()).notes[0].id, first.id);
});

test('delete and restore are safe to retry and return isolated values', async t => {
  const store = await fixture(t);
  const note = await store.createNote({ text: 'Undo me #灵感' });
  assert.deepEqual(await store.deleteNote(note.id), note);
  assert.equal(await store.deleteNote(note.id), null);
  assert.equal(await store.updateNote(note.id, { pinned: true }), null);
  assert.deepEqual(await store.restoreNote(note), note);
  assert.deepEqual(await store.restoreNote({ ...note, text: 'replacement' }), note);
  note.text = 'caller mutation';
  assert.equal((await store.getState()).notes[0].text, 'Undo me #灵感');
  await assert.rejects(store.restoreNote({ id: 'bad' }), { status: 400 });
});

test('parallel mutations serialize without losing writes or leaving temporary files', async t => {
  const store = await fixture(t);
  const notes = await Promise.all(Array.from({ length: 32 }, (_, i) => store.createNote({ text: `idea ${i}` })));
  await Promise.all(notes.map((note, i) => store.updateNote(note.id, { pinned: i % 2 === 0 })));
  const persisted = await createStore({ dataDir: store.dataDir }).getState();
  assert.equal(persisted.counts.active, 32);
  assert.equal(persisted.counts.pinned, 16);
  assert.equal(new Set(persisted.notes.map(note => note.id)).size, 32);
  assert.deepEqual(await readdir(store.dataDir), ['notes.json']);
});

test('independent instances reload shared drafts and serialize concurrent writes', async t => {
  const a = await fixture(t);
  const b = createStore({ dataDir: a.dataDir });
  await a.getState();
  await b.saveDraft({ text: 'shared draft' });
  assert.equal((await a.getState()).draft.text, 'shared draft');
  const first = await a.createNote({ text: 'first', clearDraft: true });
  assert.deepEqual((await b.getState()).notes, [first]);
  assert.equal((await b.getState()).draft.text, '');

  const writes = Array.from({ length: 20 }, (_, i) =>
    (i % 2 ? a : b).createNote({ text: `shared-${i}` }));
  const created = await Promise.all(writes);
  const expected = new Set([first.id, ...created.map(note => note.id)]);
  for (const store of [a, b]) {
    assert.deepEqual(new Set((await store.getState()).notes.map(note => note.id)), expected);
  }
  await b.deleteNote(first.id);
  assert.equal((await a.getState()).notes.some(note => note.id === first.id), false);
  assert.deepEqual(await readdir(a.dataDir), ['notes.json']);
});

test('an abandoned lock is reclaimed before writing', async t => {
  const store = await fixture(t);
  await store.getState();
  const lock = path.join(store.dataDir, 'notes.json.lock');
  const staleTime = new Date(Date.now() - 11_000);
  await writeFile(lock, '');
  await utimes(lock, staleTime, staleTime);
  const peer = createStore({ dataDir: store.dataDir });
  await Promise.all([store.createNote({ text: 'after stale lock' }), peer.createNote({ text: 'peer' })]);
  assert.equal((await peer.getState()).counts.active, 2);
  assert.deepEqual(await readdir(store.dataDir), ['notes.json']);
});

for (const [name, corrupt] of [['invalid JSON', '{unfinished'], ['invalid schema', '{"version":1,"draft":{},"notes":[]}']]) {
  test(`recovers from ${name} and preserves the original file`, async t => {
    const store = await fixture(t);
    const file = path.join(store.dataDir, 'notes.json');
    await writeFile(file, corrupt);
    assert.equal((await store.getState()).counts.all, 0);
    const backups = (await readdir(store.dataDir)).filter(name => /^notes\.corrupt\..+\.json$/.test(name));
    assert.equal(backups.length, 1);
    assert.equal(await readFile(path.join(store.dataDir, backups[0]), 'utf8'), corrupt);
    await store.createNote({ text: 'recovered' });
    assert.equal((await createStore({ dataDir: store.dataDir }).getState()).counts.active, 1);
  });
}

test('Markdown export includes filtered notes with metadata and the saved draft', async t => {
  const store = await fixture(t);
  await store.saveDraft({ text: '草稿 #待办' });
  const note = await store.createNote({ text: '## original heading\n\n- body', pinned: true, tags: ['设计'], workspaceName: 'My Project' });
  await store.createNote({ text: 'exclude this' });
  const markdown = await store.exportMarkdown({ scope: 'pinned', tag: '设计' });
  assert.match(markdown, /^# 灵感草稿本\n/);
  assert.match(markdown, /## 随手记[\s\S]*草稿 #待办/);
  assert.match(markdown, /## 置顶灵感[\s\S]*项目 My Project · #设计/);
  assert.ok(markdown.includes(note.updatedAt));
  assert.ok(markdown.includes(note.text));
  assert.doesNotMatch(markdown, /exclude this/);
});
