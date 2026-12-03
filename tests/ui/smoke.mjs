// UI smoke test: runs the real frontend in headless Chrome with a mocked Tauri API.
// Usage: node tests/ui/smoke.mjs [screenshot-dir]   (needs Google Chrome)
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join, extname, resolve } from 'node:path';
import assert from 'node:assert/strict';

const ROOT = resolve(new URL('../..', import.meta.url).pathname);
const OUT = process.argv[2] || join(ROOT, 'tests/ui/out');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.md': 'text/markdown', '.svg': 'image/svg+xml' };

const server = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = path.startsWith('/tests/') || path.startsWith('/examples/') ? join(ROOT, path) : join(ROOT, 'src', path === '/' ? 'index.html' : path);
  if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return; }
  let body;
  try { body = await readFile(file); } catch { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' }).end(body);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;
await mkdir(OUT, { recursive: true });

const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=9335', `--user-data-dir=${join(OUT, 'profile')}`, '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let target;
for (let i = 0; i < 60 && !target; i++) { await sleep(200); try { target = (await (await fetch('http://127.0.0.1:9335/json')).json()).find((t) => t.type === 'page'); } catch {} }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let msgId = 0; const pending = new Map(); const consoleErrors = [];
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') consoleErrors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') consoleErrors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
});
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++msgId; pending.set(id, (m) => (m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result))); ws.send(JSON.stringify({ id, method, params })); });
const evalJs = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(`eval failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}\n${expr}`);
  return r.result.value;
};
const waitFor = async (expr, label, ms = 4000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await evalJs(expr)) return;
  throw new Error(`timeout: ${label}`);
};
const shot = async (name, w, h) => {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  await writeFile(join(OUT, `${name}.png`), Buffer.from(data, 'base64'));
};
const clickText = (sel, text) => evalJs(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.textContent.trim().startsWith(${JSON.stringify(text)})); if (!el) throw new Error('not found: ' + ${JSON.stringify(text)}); el.click(); return true; })()`);
const setInput = (sel, value) => evalJs(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
const store = () => evalJs('JSON.parse(sessionStorage.getItem("mock-store"))');

const example = JSON.parse(await readFile(join(ROOT, 'examples/voorbeeld-demo.json'), 'utf8'));
const mock = await readFile(join(ROOT, 'tests/ui/mock-tauri.js'), 'utf8');
const seed = `if (!sessionStorage.getItem('mock-store')) sessionStorage.setItem('mock-store', JSON.stringify({ leidraden: { 'voorbeeld-productdemo': ${JSON.stringify(example)} }, runs: {}, calls: [], clipboard: '' }));`;
await send('Page.enable'); await send('Runtime.enable');
await send('Page.addScriptToEvaluateOnNewDocument', { source: seed + mock });
const open = async (path) => { await send('Page.navigate', { url: BASE + path }); await sleep(600); };

let passed = 0;
const step = async (name, fn) => { await fn(); passed++; console.log(`✔ ${name}`); };

try {
  await step('list shows the seeded example', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
    await open('/index.html');
    await waitFor(`document.body.textContent.includes('Voorbeeld: productdemo')`, 'list');
    await shot('1-list', 1200, 800);
  });

  await step('settings dialog saves theme, folder and autopilot speed', async () => {
    await evalJs(`document.querySelector('button[aria-label="Instellingen"]').click()`);
    await waitFor(`!!document.querySelector('dialog.settings[open]') && document.querySelector('dialog.settings code').textContent.includes('Leidraden')`, 'settings open');
    assert.ok(await evalJs(`document.querySelector('dialog.settings').textContent.includes('⌃⌥ M')`), 'shortcuts listed');
    await evalJs(`(() => { const d = document.querySelector('dialog.settings'); d.querySelector('select').value = 'light'; d.querySelector('input[aria-label="Pauze tussen acties"]').value = '1200'; })()`);
    await clickText('dialog.settings button', 'Kiezen');
    await waitFor(`document.querySelector('dialog.settings input[aria-label="Map"]').value === '/Users/demo/Gekozen'`, 'picked folder');
    await shot('1b-settings', 1200, 800);
    await clickText('dialog.settings button', 'Bewaren');
    await waitFor(`!document.querySelector('dialog.settings')`, 'settings closed');
    assert.deepEqual((await store()).settings, { theme: 'light', libraryDir: '/Users/demo/Gekozen', pace: 1200 });
  });

  await step('editor: change title, save, unsaved-changes guard', async () => {
    await clickText('button', 'Bewerken');
    await waitFor(`location.hash === '#edit/voorbeeld-productdemo' && !!document.querySelector('.secnav')`, 'editor');
    await setInput('input[aria-label="Titel"]', 'Voorbeeld: productdemo v2');
    assert.equal(await evalJs(`document.querySelector('.status').textContent`), 'Niet bewaard');
    await clickText('button', 'Bewaren');
    await waitFor(`document.querySelector('.status').textContent.startsWith('Bewaard')`, 'saved');
    assert.equal((await store()).leidraden['voorbeeld-productdemo'].title, 'Voorbeeld: productdemo v2');
    await clickText('.secnav .item .name', 'Scenario 1');
    await waitFor(`!!document.querySelector('.steprow input[aria-label="Te kopiëren"]')`, 'section panel');
    await shot('2-editor', 1200, 800);
    await setInput('input[aria-label="Sectietitel"]', 'Scenario 1 · Item maken');
    await evalJs(`location.hash = '#'`);
    await waitFor(`!!document.querySelector('dialog.dlg[open]')`, 'leave dialog');
    await clickText('dialog button', 'Annuleren');
    await waitFor(`location.hash === '#edit/voorbeeld-productdemo'`, 'stayed in editor');
    await evalJs(`location.hash = '#'`);
    await waitFor(`!!document.querySelector('dialog.dlg[open]')`, 'leave dialog 2');
    await clickText('dialog button', 'Weggaan');
    await waitFor(`document.body.textContent.includes('Importeren')`, 'back to list');
    assert.equal((await store()).leidraden['voorbeeld-productdemo'].sections[2].title, 'Scenario 1 · Item aanmaken', 'unsaved edit discarded');
  });

  await step('JSON tab shows schema errors', async () => {
    await evalJs(`location.hash = '#edit/voorbeeld-productdemo'`);
    await waitFor(`!!document.querySelector('.secnav')`, 'editor');
    await clickText('.tabs button', 'JSON');
    await waitFor(`!!document.getElementById('json-text')`, 'json tab');
    await evalJs(`(() => { const ta = document.getElementById('json-text'); const d = JSON.parse(ta.value); d.sections[0].steps[0].do = ''; d.id = 'Fout Id'; ta.value = JSON.stringify(d); ta.dispatchEvent(new Event('input')); })()`);
    const errs = await evalJs(`[...document.querySelectorAll('.errors li')].map((l) => l.textContent)`);
    assert.ok(errs.some((e) => e.startsWith('id:')) && errs.some((e) => e.includes('steps[0].do')), errs.join('|'));
    assert.equal(await evalJs(`document.querySelector('.top .btn.primary').disabled`), true);
    await shot('3-json', 1200, 800);
    await evalJs(`location.hash = '#'`);
    await waitFor(`!!document.querySelector('dialog.dlg[open]')`, 'leave dialog');
    await clickText('dialog button', 'Weggaan');
  });

  await step('markdown import creates and opens a leidraad', async () => {
    await waitFor(`!!document.querySelector('input[type=file]')`, 'list');
    await evalJs(`(async () => { const text = await (await fetch('/tests/fixtures/voorbeeld-demo.md')).text(); const dt = new DataTransfer(); dt.items.add(new File([text], 'voorbeeld-demo.md', { type: 'text/markdown' })); const input = document.querySelector('input[type=file]'); input.files = dt.files; input.dispatchEvent(new Event('change')); })()`);
    await waitFor(`location.hash === '#edit/leidraad-productdemo-notitie-app'`, 'opened imported');
    const s = await store();
    assert.equal(s.leidraden['leidraad-productdemo-notitie-app'].sections.length, 5);
  });

  await step('read view: checkboxes persist, chips copy', async () => {
    await evalJs(`location.hash = '#view/voorbeeld-productdemo'`);
    await waitFor(`!!document.querySelector('.chk input')`, 'read view');
    await evalJs(`document.querySelector('.chk input').click()`);
    assert.ok(await evalJs(`JSON.parse(localStorage.getItem('leidraad-checks:voorbeeld-productdemo'))['voorbereiding:0'] === 1`));
    await evalJs(`document.querySelector('.chk .chip').click()`);
    await sleep(100);
    assert.equal((await store()).clipboard, 'npm run seed');
    await shot('4-read', 1200, 800);
  });

  let runFile;
  await step('overlay: steps, copy, shortcuts, section end → next, finish saves run', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 340, height: 380, deviceScaleFactor: 2, mobile: false });
    await open('/overlay.html?id=voorbeeld-productdemo&mode=rehearsal');
    await waitFor(`!!document.querySelector('.do')`, 'overlay');
    assert.ok(await evalJs(`document.querySelector('.timer .hint').textContent.includes('checklist')`));
    await waitFor(`Object.values(JSON.parse(sessionStorage.getItem('mock-store')).runs['voorbeeld-productdemo'] || {}).some((r) => r.complete === false)`, 'checkpoint saved at start');
    assert.equal(await evalJs(`document.querySelector('.progress').getAttribute('aria-valuenow')`), '0');
    await evalJs(`__mock.fire('shortcut', 'bigger'); __mock.fire('shortcut', 'bigger')`);
    assert.equal(await evalJs(`document.documentElement.style.getPropertyValue('--zoom')`), '1.2');
    await evalJs(`__mock.fire('shortcut', 'smaller'); __mock.fire('shortcut', 'smaller')`);
    await evalJs(`document.querySelector('button.copy').click()`); await sleep(100);
    assert.equal((await store()).clipboard, 'npm run seed');
    await shot('5-overlay-checklist', 340, 380);
    await evalJs(`__mock.fire('shortcut', 'next'); __mock.fire('shortcut', 'next')`);
    assert.ok(await evalJs(`document.querySelector('.meta').textContent.includes('stap 3 van 3')`));
    await evalJs(`__mock.fire('shortcut', 'mark')`);
    await evalJs(`__mock.fire('shortcut', 'next')`);
    await waitFor(`document.body.textContent.includes('afgerond in')`, 'section end view');
    await shot('6-overlay-end', 340, 380);
    await evalJs(`__mock.fire('shortcut', 'end-section')`);
    await waitFor(`document.querySelector('.where').textContent.includes('Intro')`, 'next section started');
    assert.ok(await evalJs(`/^[0-9]:[0-9]{2}$/.test(document.querySelector('.time').textContent)`));
    assert.ok(await evalJs(`!!document.querySelector('.notes.say')`), 'Zeggen visible without toggle');
    await evalJs(`__mock.fire('shortcut', 'notes')`);
    await shot('7-overlay-step', 340, 380);
    await evalJs(`__mock.fire('shortcut', 'pause')`);
    await waitFor(`document.querySelector('.timer .hint').textContent === 'gepauzeerd'`, 'paused');
    await evalJs(`__mock.fire('shortcut', 'pause')`);
    for (let i = 0; i < 3; i++) {
      await clickText('.bar button', 'Sectie');
      await waitFor(`document.body.textContent.includes('afgerond in') || document.body.textContent.includes('Leidraad afgerond')`, 'end');
      if (await evalJs(`document.body.textContent.includes('Leidraad afgerond')`)) break;
      await clickText('.btn-wide', 'Start');
    }
    await waitFor(`document.body.textContent.includes('Leidraad afgerond')`, 'finished');
    await waitFor(`Object.keys(JSON.parse(sessionStorage.getItem('mock-store')).runs['voorbeeld-productdemo'] || {}).length === 1`, 'run saved');
    await shot('8-overlay-finished', 340, 380);
    const s = await store();
    runFile = Object.keys(s.runs['voorbeeld-productdemo'])[0];
    const run = s.runs['voorbeeld-productdemo'][runFile];
    assert.equal(run.complete, true);
    assert.equal(run.sections.length, 4);
    assert.equal(run.marks.length, 1);
    assert.equal(run.sections[0].stepsDone, 3);
    await clickText('.btn-wide', 'Naar de nabespreking');
    await sleep(100);
    assert.ok((await store()).calls.some((c) => c[0] === 'end_run' && c[1]?.file === runFile));
  });

  await step('overlay: while the browser is busy, Volgende needs a second press', async () => {
    await evalJs(`(() => { const s = JSON.parse(sessionStorage.getItem('mock-store')); s.leidraden['auto-demo'] = { schema: 'leidraad/v1', id: 'auto-demo', title: 'Auto', browser: { baseUrl: 'https://demo.test' },
      sections: [{ title: 'S', steps: [{ do: 'Een', actions: [{ goto: '/' }] }, { do: 'Twee' }, { do: 'Drie' }] }] }; sessionStorage.setItem('mock-store', JSON.stringify(s)); })()`);
    await open('/overlay.html?id=auto-demo&mode=rehearsal');
    await waitFor(`document.querySelector('.do')?.textContent === 'Een'`, 'auto overlay');
    await evalJs(`__mock.fire('shortcut', 'next')`);
    await waitFor(`document.querySelector('.bar .primary').textContent.startsWith('Nog eens')`, 'armed');
    assert.equal(await evalJs(`document.querySelector('.do').textContent`), 'Een');
    await clickText('.bar button', 'Nog eens');
    await waitFor(`document.querySelector('.do').textContent === 'Twee'`, 'went on after second press');
    // Step "Twee" has no actions, but the browser is still busy with "Een": the guard holds.
    await evalJs(`__mock.fire('shortcut', 'next')`);
    assert.equal(await evalJs(`document.querySelector('.do').textContent`), 'Twee');
    // Compact: one line with timer and step; the stop question brings the full overlay back.
    await evalJs(`document.querySelector('.head button[aria-label="Overlay verkleinen"]').click()`);
    await waitFor(`document.querySelector('.mini-do')?.textContent.includes('Twee') && !document.querySelector('.bar')`, 'compact');
    assert.ok((await store()).calls.some((c) => c[0] === 'overlay_size'));
    await evalJs(`document.querySelector('.head button[aria-label="Run stoppen"]').click()`);
    await waitFor(`!document.querySelector('.mini') && document.body.textContent.includes('Afbreken')`, 'full again for the stop question');
    await evalJs(`(() => { const s = JSON.parse(sessionStorage.getItem('mock-store')); delete s.leidraden['auto-demo']; delete s.runs['auto-demo']; sessionStorage.setItem('mock-store', JSON.stringify(s)); })()`);
  });

  await step('summary renders bars and saves mark notes', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
    await open(`/index.html#run/voorbeeld-productdemo/${encodeURIComponent(runFile)}`);
    await waitFor(`document.querySelectorAll('.barwrap').length === 4`, 'bars');
    await setInput('.mark input', 'Seed duurde lang');
    await clickText('button', 'Notities bewaren');
    await waitFor(`JSON.parse(sessionStorage.getItem('mock-store')).runs['voorbeeld-productdemo'][${JSON.stringify(runFile)}].marks[0].text === 'Seed duurde lang'`, 'mark saved');
    await shot('9-summary', 1200, 800);
    await evalJs(`location.hash = '#runs/voorbeeld-productdemo'`);
    await waitFor(`document.querySelectorAll('tbody tr').length === 1`, 'runs list');
  });

  await step('delete asks first', async () => {
    await evalJs(`location.hash = '#'`);
    await waitFor(`document.querySelectorAll('.row').length === 2`, 'two items');
    await clickText('.row .btn.danger', 'Verwijderen');
    await waitFor(`!!document.querySelector('dialog.dlg[open]')`, 'confirm');
    await clickText('dialog button', 'Verwijderen');
    await waitFor(`document.querySelectorAll('.row').length === 1`, 'one left');
    // The example has a run: choose to delete it as well.
    await clickText('.row .btn.danger', 'Verwijderen');
    await waitFor(`!!document.querySelector('dialog.dlg[open]')`, 'confirm with runs');
    await clickText('dialog button', 'Alles verwijderen');
    await waitFor(`document.querySelectorAll('.row').length === 0`, 'none left');
    assert.equal((await store()).runs['voorbeeld-productdemo'], undefined);
  });

  assert.deepEqual(consoleErrors, [], 'no console errors');
  console.log(`\n${passed} UI checks passed · screenshots in ${OUT}`);
} catch (e) {
  console.error("✖", e.message); console.error("body:", (await evalJs("document.body.innerText").catch(() => "?")).slice(0, 400));
  if (consoleErrors.length) console.error('console errors:', consoleErrors);
  process.exitCode = 1;
} finally {
  ws.close(); chrome.kill(); server.close();
}
