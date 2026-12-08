import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createUiBundle } from '../sidecars/idea_scratchpad/lib/ui-bundle.mjs';

const browser = [process.env.CHROME_BIN,
  process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe')
].find(file => file && existsSync(file));

async function runBrowser(t, html) {
  const dir = await mkdtemp(path.resolve('.capture-view-test-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }));
  const page = path.join(dir, 'fixture.html');
  await writeFile(page, html);
  const args = ['--headless', '--disable-gpu', '--disable-background-networking', '--no-first-run',
    '--no-default-browser-check', '--window-size=460,700', '--virtual-time-budget=2000', '--dump-dom',
    '--user-data-dir=' + path.join(dir, 'profile'), pathToFileURL(page).href];
  const dom = await new Promise((resolve, reject) => execFile(browser, args,
    { windowsHide: true, maxBuffer: 2000000, timeout: 30000 },
    (error, stdout) => error ? reject(error) : resolve(stdout)));
  assert.equal(dom.match(/<body[^>]*data-result="([^"]+)"/)?.[1], 'passed');
}

test('bundled pane opens a themed popover, retains a draft on blur and restores focus after save',
  { skip: !browser }, async t => {
    const html = await createUiBundle()(`
      let stored = {text: '', tags: []}, committed;
      window.sidecar = { async fetch(url, init) {
        if (url === '/api/draft') stored = JSON.parse(init.body);
        if (url === '/api/notes') committed = JSON.parse(init.body);
        const data = url.startsWith('/api/state') ? {draft:stored, notes:[], allTags:[], counts:{active:0}} : stored;
        return Response.json(data);
      }};
    `);
    const checks = `<script>
    window.addEventListener('load', async () => {
      const must = (value, reason) => { if (!value) throw Error(reason); };
      const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
      try {
        await pause(100);
        const trigger = document.getElementById('capture-trigger');
        const panel = document.getElementById('capture');
        const draft = document.getElementById('draft');
        trigger.click();
        must(panel.matches(':popover-open') && document.activeElement === draft, 'open or focus');
        document.documentElement.style.setProperty('--card', '#26272b');
        must(getComputedStyle(panel).backgroundColor === 'rgb(38, 39, 43)', 'host token');
        draft.value = '测试 #灵感';
        draft.dispatchEvent(new Event('input'));
        window.dispatchEvent(new Event('blur'));
        await pause(500);
        must(panel.matches(':popover-open') && stored.text === draft.value, 'blur or autosave');
        document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));
        must(!panel.matches(':popover-open') && document.activeElement === trigger, 'Escape');
        trigger.click();
        draft.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));
        await pause(100);
        must(committed?.clearDraft && committed.text === stored.text, 'commit');
        must(!panel.matches(':popover-open') && document.activeElement === trigger, 'return focus');
        document.body.dataset.result = 'passed';
      } catch (error) { document.body.dataset.result = error.message; }
    });
    </script>`;
    await runBrowser(t, html.replace('</body>', checks + '</body>'));
  });

test('host toolbar participates in flex layout, survives blur and remounts on conversation changes',
  { skip: !browser }, async t => {
    const base = new URL('../sidecars/idea_scratchpad/lib/', import.meta.url);
    const [js, css] = await Promise.all(['native-toolbar.js', 'native-toolbar.css']
      .map(file => readFile(new URL(file, base), 'utf8')));
    await runBrowser(t, `<!doctype html><meta charset="utf-8">
      <style>:root{--card:#2a2b2f}.bar{display:flex;justify-content:end;gap:8px}</style>
      <body><div class="bar"><button data-testid="titlebar-more-actions">More</button></div>
      <script>
      ${js}
      const messages = [];
      globalThis.fixtureBridge = payload => {
        const request = JSON.parse(payload);
        messages.push(request);
        queueMicrotask(() => __ideaScratchpadToolbar.reply(request.id,{
          value: {text:'', tags:[]}
        }));
      };
      const check = (condition, label) => { if (!condition) throw Error(label); };
      const pause = time => new Promise(resolve => setTimeout(resolve,time));
      addEventListener('load', async () => {
        try {
          mountScratchpadToolbar('fixtureBridge', ${JSON.stringify(css)});
          const find = () => document.querySelector('[data-idea-scratchpad-toolbar]');
          const shell = find();
          check(shell.nextElementSibling.dataset.testid === 'titlebar-more-actions' &&
            getComputedStyle(shell.parentElement).display === 'flex', 'anchor placement');
          const trigger = shell.shadowRoot.querySelector('.trigger');
          const panel = shell.shadowRoot.querySelector('[popover]');
          const input = shell.shadowRoot.querySelector('textarea');
          trigger.click();
          await pause(60);
          check(panel.matches(':popover-open') && shell.shadowRoot.activeElement === input, 'popover focus');
          check(getComputedStyle(panel).backgroundColor === 'rgb(42, 43, 47)', 'host theme');
          input.value = '灵感 #设计';
          input.dispatchEvent(new Event('input'));
          dispatchEvent(new Event('blur'));
          await pause(475);
          check(panel.matches(':popover-open') && messages.some(m => m.action === 'draft' && m.text === input.value), 'blur or draft');
          const previous = document.querySelector('.bar');
          previous.replaceWith(previous.cloneNode(false));
          const menu = document.createElement('button');
          menu.dataset.testid = 'titlebar-more-actions';
          document.querySelector('.bar').append(menu);
          await pause(100);
          check(find() === shell && shell.nextElementSibling === menu &&
            document.querySelectorAll('[data-idea-scratchpad-toolbar]').length === 1, 'remount');
          if (!panel.matches(':popover-open')) trigger.click();
          input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true,composed:true}));
          await pause(100);
          check(messages.some(m=>m.action==='save' && m.text==='灵感 #设计') &&
            !panel.matches(':popover-open'), 'save');
          __ideaScratchpadToolbar.dispose();
          check(!find(), 'dispose');
          document.body.dataset.result = 'passed';
        } catch (error) { document.body.dataset.result = error.message; }
      });
      </script>`);
  });
