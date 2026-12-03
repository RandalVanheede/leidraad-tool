// End-to-end check of autopilot/runner.mjs: real Chrome (headless) against a local page
// with labels, a dialog with an iframe and a file upload. Run: npm run test:autopilot
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

const PAGE = `<!doctype html><meta charset="utf-8"><title>t</title>
<label>Titel <input id="t"></label>
<button id="open" onclick="document.querySelector('.dlg').hidden=false">Open</button>
<div class="dlg" hidden><iframe src="/frame"></iframe></div>
<input type="file" id="file">
<button onclick="out.textContent='Bewaard: '+t.value+'|'+document.querySelector('iframe').contentDocument.getElementById('n').value+'|'+(file.files[0]?.name??'')">Bewaar</button>
<nav><style>#sub{display:none}nav:hover #sub{display:block}</style><span>Menu</span><ul id="sub"><li><a href="#" onclick="out.textContent='submenu';return false">Item</a></li></ul></nav>
<p id="out"></p>`;
const FRAME = '<!doctype html><meta charset="utf-8"><label>Naam <input id="n"></label>';

const server = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(req.url === '/frame' ? FRAME : PAGE);
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

const assets = mkdtempSync(path.join(tmpdir(), 'leidraad-assets-'));
writeFileSync(path.join(assets, 'x.txt'), 'hallo');

const runner = spawn(process.execPath, [new URL('../autopilot/runner.mjs', import.meta.url).pathname], {
  env: { ...process.env, LEIDRAAD_HEADLESS: '1' }, stdio: ['pipe', 'pipe', 'inherit'],
});
const replies = new Map();
createInterface({ input: runner.stdout }).on('line', (l) => { const m = JSON.parse(l); replies.get(m.id)?.(m); });
let n = 0;
const send = (msg) => new Promise((resolve) => { const id = ++n; replies.set(id, resolve); runner.stdin.write(`${JSON.stringify({ id, ...msg })}\n`); });

const checks = [];
const check = async (name, fn) => { await fn(); checks.push(name); console.log(`✔ ${name}`); };

try {
  await check('lazy start with a setup per context', async () => {
    const r = await send({ op: 'start', lazy: true, browser: { baseUrl, pace: 0, typing: 0 }, assets, contexts: [{ id: 'A', setup: [{ goto: '/' }] }, { id: 'C', setup: [] }] });
    assert.equal(r.ok, true, r.error);
  });
  await check('labels, dialog iframe, upload and click run in order', async () => {
    const r = await send({ op: 'step', ctx: 'A', actions: [
      { fill: { label: 'Titel' }, text: 'Hallo' },
      { click: { role: 'button', name: 'Open' } },
      { fill: { label: 'Naam' }, text: 'Sofie', within: '.dlg', frame: 'iframe' },
      { upload: '#file', file: 'x.txt' },
      { click: 'internal:role=button[name="Bewaar"i]' },
      { waitFor: { text: 'Bewaard: Hallo|Sofie|x.txt' } },
    ] });
    assert.equal(r.ok, true, r.error);
  });
  await check('hover opens a CSS hover menu for the next click', async () => {
    const r = await send({ op: 'step', ctx: 'A', actions: [
      { hover: { text: 'Menu', exact: true } },
      { click: { role: 'link', name: 'Item' } },
      { waitFor: { text: 'submenu' } },
    ] });
    assert.equal(r.ok, true, r.error);
  });
  await check('goto outside the demo host is refused', async () => {
    const r = await send({ op: 'step', ctx: 'A', actions: [{ goto: 'https://example.com/' }] });
    assert.equal(r.ok, false);
    assert.match(r.error, /valt buiten/);
  });
  await check('upload outside assets is refused', async () => {
    const r = await send({ op: 'step', ctx: 'A', actions: [{ upload: '#file', file: '../../etc/passwd' }] });
    assert.equal(r.ok, false);
    assert.match(r.error, /assets/);
  });
  await check('a missing element fails with the action number', async () => {
    const r = await send({ op: 'step', ctx: 'C', actions: [{ goto: '/' }, { click: { css: '#nope' } }] }); // waits the 15 s default timeout
    assert.equal(r.ok, false);
    assert.match(r.error, /^actie 2 \(click\)/);
  });
  await check('recording starts and stops', async () => {
    const r = await send({ op: 'record', ctx: 'A' }); assert.equal(r.ok, true, r.error);
    assert.equal((await send({ op: 'stopRecord' })).ok, true);
  });
} finally {
  runner.stdin.end();
  await new Promise((r) => runner.once('exit', r));
  server.close();
}
console.log(`\n${checks.length} autopilot checks passed`);
