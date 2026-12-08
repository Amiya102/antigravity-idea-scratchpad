import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { parseActivePort, targetOrigin, toolbarActions } from '../sidecars/idea_scratchpad/lib/native-toolbar.mjs';
import { createStore } from '../sidecars/idea_scratchpad/lib/store.mjs';

test('toolbar starts through the sidecar and only discovers HTTPS local page targets', async () => {
  const config = JSON.parse(await readFile(new URL('../sidecars/idea_scratchpad/sidecar.json', import.meta.url)));
  assert.equal(config.env.IDEA_SCRATCHPAD_NATIVE_TOOLBAR, '1');
  assert.equal(config.restart_policy, 'always');
  assert.deepEqual(parseActivePort('40123\r\n/devtools/browser/abc-123\r\n'),
    { port: 40123, endpoint: '/devtools/browser/abc-123' });
  for (const invalid of ['0\n/devtools/browser/id', '65536\n/devtools/browser/id',
    '40123\nws://evil.test', '40123\n/devtools/page/other', '40123\n/devtools/browser/id?x=1']) {
    assert.equal(parseActivePort(invalid), null);
  }
  const target = url => ({ type: 'page', url });
  assert.equal(targetOrigin(target('https://127.0.0.1:42110/workspace')), 'https://127.0.0.1:42110');
  for (const url of ['http://127.0.0.1:42110', 'https://127.0.0.1.evil.test:42110',
    'https://user@127.0.0.1:42110', 'https://127.0.0.1', 'devtools://devtools']) {
    assert.equal(targetOrigin(target(url)), null);
  }
  assert.equal(targetOrigin({ ...target('https://127.0.0.1:42110'), type: 'iframe' }), null);
});

test('toolbar bridge shares drafts with the pane and only exposes capture actions', async t => {
  const dataDir = await mkdtemp(path.resolve('.toolbar-store-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const pane = createStore({ dataDir });
  const native = toolbarActions(createStore({ dataDir }));
  await pane.saveDraft({ text: '面板的草稿', tags: ['设计'] });
  assert.equal((await native({ action: 'open' })).text, '面板的草稿');
  await native({ action: 'draft', text: '顶栏随手记 #灵感', tags: ['设计'] });
  await assert.rejects(native({ action: 'save', text: '' }));
  assert.equal((await pane.getState()).draft.text, '顶栏随手记 #灵感');
  const draft = await native({ action: 'open' });
  await native({ ...draft, action: 'save' });
  const { draft: saved, notes } = await pane.getState();
  assert.equal(saved.text, '');
  assert.equal(notes[0].text, draft.text);
  assert.deepEqual(notes[0].tags, ['设计', '灵感']);
  await assert.rejects(native({ action: 'delete', id: notes[0].id }));
});
