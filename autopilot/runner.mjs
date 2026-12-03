// Autopilot runner: drives Chrome with Playwright for a running leidraad.
// Protocol: one JSON message per line on stdin, one reply per line on stdout.
//   { id, op: 'start', browser, contexts: [{ id, setup }], assets, lazy? }  -> { id, ok, error? }
//     lazy: open a context (and run its setup) only when a command first uses it.
//   { id, op: 'step', ctx, actions }                                  -> { id, ok, error? }
//   { id, op: 'record', ctx } / { id, op: 'stopRecord' }              -> { id, ok, error? }
//   while recording: { id: 'rec', kind: 'add' | 'update', action } per recorded action
// Messages run one after another. Closing stdin closes the browser and exits.
// `node runner.mjs --check [url]`: start Chromium headless (and open url), print { ok, error? }, exit.
import { createInterface } from 'node:readline';
import path from 'node:path';
import { chromium } from 'playwright-core';

// In the app bundle actions.js sits next to this file; in the repo it lives in src/js.
const { actionError, browserError, verbOf, resolveUrl, fromRecorded } = await import('./actions.js').catch(() => import('../src/js/actions.js'));

const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// LEIDRAAD_DEBUG=1: log each command and action to stderr (shown in the `npm run dev` terminal).
// Verbs and selectors only, never typed text.
const debug = process.env.LEIDRAAD_DEBUG ? (...m) => console.error(new Date().toISOString().slice(11, 23), ...m) : () => {};

let browser = null;
let cfg = null;
const pages = new Map(); // context id -> { context, page }
const pending = new Map(); // lazy start: context id -> setup, not opened yet

// One browser context per leidraad context: separate cookies, separate window.
async function open(id, setup) {
  const context = await browser.newContext({ viewport: null });
  context.setDefaultTimeout(15000);
  pages.set(id, { context, page: await context.newPage() });
  if (setup?.length) await runAll(id, setup, true);
}

async function pageFor(ctxId) {
  // Unknown id (e.g. '' without contexts): the first context.
  const id = pages.has(ctxId) || pending.has(ctxId) ? ctxId : cfg?.first;
  if (browser && pending.has(id)) {
    const setup = pending.get(id);
    pending.delete(id);
    await open(id, setup);
  }
  const entry = pages.get(id);
  if (!entry) throw new Error('Browser is niet gestart of werd gesloten; open de leidraad opnieuw');
  if (entry.page.isClosed()) entry.page = await entry.context.newPage();
  return entry.page;
}

function locate(page, a, target) {
  // within narrows to an area (e.g. a dialog); frame then enters an iframe inside it.
  let scope = a.within ? page.locator(a.within).last() : page;
  if (a.frame) scope = scope.locator(a.frame).last().contentFrame();
  let loc;
  if (typeof target === 'string') loc = scope.locator(target);
  else if (target.css) loc = scope.locator(target.css);
  else if (target.label) loc = scope.getByLabel(target.label, { exact: target.exact });
  else if (target.role) loc = scope.getByRole(target.role, { name: target.name, exact: target.exact });
  else loc = scope.getByText(target.text, { exact: target.exact });
  const nth = typeof target === 'object' ? target.nth : undefined;
  return nth === 'last' ? loc.last() : Number.isInteger(nth) ? loc.nth(nth) : loc.first();
}

const GLIDE = 700; // ms the fake cursor takes to reach the target
let cursorAt = { x: 720, y: 450 }; // survives page loads, so the cursor resumes where it was

// Draws (or moves) a visible cursor; the real mouse pointer is invisible in an automated browser.
const moveCursor = (page, to, ms) => page.evaluate(({ from, to, ms }) => {
  let c = document.getElementById('__leidraad_cursor');
  if (!c) {
    c = document.createElement('div');
    c.id = '__leidraad_cursor';
    c.style.cssText = 'position:fixed;left:0;top:0;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;'
      + 'background:rgba(255,90,54,.35);border:2px solid #ff5a36;pointer-events:none;z-index:2147483647;transition-timing-function:ease-in-out';
    // translate, not transform: the click pulse's `scale` would otherwise also scale the position
    // (towards the top-left corner) and the cursor would jump away from its target.
    c.style.translate = `${from.x}px ${from.y}px`;
    document.documentElement.append(c);
    c.getBoundingClientRect(); // commit start position so the transition runs
  }
  c.style.transition = `translate ${ms}ms ease-in-out, scale 150ms`;
  c.style.translate = `${to.x}px ${to.y}px`;
}, { from: cursorAt, to, ms }).catch(() => {});

// Glide a cursor to the element and outline it, so the audience sees where the "user" acts.
// Short timeouts: the show is optional. A missing element should fail once, in the action
// itself (15 s), not after each of these steps waited 15 s first (that took a minute).
const SHOW = { timeout: 2000 };

// Playwright's own scroll jumps (looks like a page reload): scroll smoothly, only when the
// element is not fully in view, and wait until the page (or inner scroll box) stops.
const glideIntoView = (loc) => loc.evaluate((el) => new Promise((done) => {
  const r = el.getBoundingClientRect();
  if (r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth) return done();
  // scrollend doesn't bubble from inner scroll boxes: listen in the capture phase.
  document.addEventListener('scrollend', () => done(), { capture: true, once: true });
  setTimeout(done, 1500); // nothing scrolled (or no scrollend support)
  el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
}), undefined, SHOW).catch(() => {});

async function spotlight(page, loc) {
  await glideIntoView(loc);
  await loc.scrollIntoViewIfNeeded(SHOW).catch(() => {}); // fallback; no-op when in view
  const box = await loc.boundingBox(SHOW).catch(() => null);
  if (box) {
    const to = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
    await moveCursor(page, to, GLIDE);
    cursorAt = to;
    await sleep(GLIDE);
    await page.mouse.move(to.x, to.y, { steps: 5 }).catch(() => {}); // real hover: menus and hover styles show
  }
  await loc.evaluate((el) => {
    const old = el.style.outline;
    el.style.outline = '3px solid #ff5a36';
    el.style.outlineOffset = '2px';
    setTimeout(() => { el.style.outline = old; el.style.outlineOffset = ''; }, 1200);
  }, undefined, SHOW).catch(() => {});
  await sleep(500);
}

// Short "press" on the cursor right before a click.
const pulse = (page) => page.evaluate(() => {
  const c = document.getElementById('__leidraad_cursor');
  if (!c) return;
  c.style.scale = '0.6';
  setTimeout(() => { c.style.scale = '1'; }, 180);
}).catch(() => {});

// fast: a context's setup (logging in) is preparation, not demo: no cursor show, no typing delay.
async function run(page, a, fast) {
  const err = actionError(a, cfg.browser.baseUrl);
  if (err) throw new Error(err);
  const v = verbOf(a);
  const typing = fast ? 0 : a.delay ?? cfg.browser.typing ?? 35;
  switch (v) {
    case 'goto': await page.goto(resolveUrl(a.goto, cfg.browser.baseUrl)); return;
    case 'waitUrl': await page.waitForURL(a.waitUrl); return;
    case 'pause': await sleep(a.pause); return;
    case 'press': await page.keyboard.press(a.press); return;
  }
  // A shared file picks the field and may have clicked away from the demo host: never type a password there.
  if (v === 'fill' && a.secret && a.text) {
    const host = new URL(cfg.browser.baseUrl).hostname;
    const here = new URL(page.url()).hostname;
    if (here !== host && !here.endsWith(`.${host}`)) throw new Error(`wachtwoord niet ingevuld: ${here} is niet de demo-host`);
  }
  const loc = locate(page, a, a[v]);
  if (v === 'waitFor') return loc.waitFor({ state: a.state ?? 'visible' });
  if (v === 'upload') {
    // Re-checked here: the path must stay inside ~/Leidraden/assets.
    const file = path.resolve(cfg.assets, a.file);
    if (!file.startsWith(cfg.assets + path.sep)) throw new Error('upload buiten assets');
    return loc.setInputFiles(file);
  }
  // pace 0 means "as fast as possible" (tests): no cursor show.
  if (cfg.browser.pace !== 0 && !fast) {
    await spotlight(page, loc);
    if (v === 'click' || v === 'check' || v === 'fill') { await pulse(page); await sleep(200); }
  }
  if (v === 'click') await loc.click();
  // Real mouse over the element: hover menus (e.g. Drupal's toolbar) open and stay open for the next click.
  else if (v === 'hover') await loc.hover();
  else if (v === 'scroll') { if (!fast) await glideIntoView(loc); await loc.scrollIntoViewIfNeeded(); }
  // open: expand the <details> around the target, but never collapse an open one.
  else if (v === 'open') await loc.evaluate((el) => { const d = el.closest('details'); if (d && !d.open) d.querySelector(':scope > summary')?.click(); });
  // Themes often lay a styled label over the real checkbox; clicking through it still checks it.
  else if (v === 'check') await loc.check({ timeout: 3000 }).catch(() => loc.check({ force: true }));
  else if (v === 'select') await loc.selectOption(a.value);
  else if (v === 'fill') {
    await loc.click();
    await loc.fill('');
    await loc.pressSequentially(a.text, { delay: typing });
  }
}

async function runAll(ctxId, actions, fast = false) {
  const page = await pageFor(ctxId);
  await page.bringToFront();
  for (const [i, a] of actions.entries()) {
    debug(`  actie ${i + 1}: ${verbOf(a)} ${JSON.stringify(a[verbOf(a)] ?? '')}`);
    try {
      await run(page, a, fast);
    } catch (e) {
      // Dev aid: LEIDRAAD_DEBUG_SHOTS=<dir> saves what the page looked like when an action failed.
      if (process.env.LEIDRAAD_DEBUG_SHOTS) await page.screenshot({ path: path.join(process.env.LEIDRAAD_DEBUG_SHOTS, `fail-${Date.now()}.png`) }).catch(() => {});
      throw new Error(`actie ${i + 1} (${verbOf(a) ?? '?'}): ${String(e.message).split('\n')[0]}`);
    }
    await sleep(fast ? Math.min(100, cfg.browser.pace ?? 100) : cfg.browser.pace ?? 800);
  }
}

// Playwright's own Chromium: branded Chrome (158+) quits automated sessions after ~30 s.
async function launch(headless) {
  try {
    return await chromium.launch({
      chromiumSandbox: true, // pages come from a file that may have been shared
      channel: process.env.LEIDRAAD_BROWSER_CHANNEL || undefined,
      headless,
      timeout: 20000,
      args: ['--window-size=1440,900'],
    });
  } catch (e) {
    if (/Executable doesn't exist/.test(e.message)) throw new Error('Chromium ontbreekt. Eenmalig: cd autopilot && npm run browser');
    throw e;
  }
}

async function start(msg) {
  const bad = browserError(msg.browser);
  if (bad) throw new Error(`browser: ${bad}`);
  cfg = { browser: msg.browser, assets: path.resolve(msg.assets) };
  browser = await launch(process.env.LEIDRAAD_HEADLESS === '1');
  browser.on('disconnected', () => { browser = null; pages.clear(); pending.clear(); });
  const contexts = msg.contexts.length ? msg.contexts : [{ id: '' }];
  cfg.first = contexts[0].id;
  for (const c of contexts) {
    if (msg.lazy) pending.set(c.id, c.setup);
    else await open(c.id, c.setup);
  }
}

let recording = null; // browser context being recorded

async function stopRecord() {
  if (recording) await recording._stopRecording().catch(() => {});
  recording = null;
}

// Uses Playwright's own recorder (private API, also used by Playwright MCP):
// it produces the same role/label selectors as `playwright codegen`.
async function record(ctxId) {
  await stopRecord();
  const page = await pageFor(ctxId);
  await page.bringToFront();
  const context = page.context();
  let last = null;
  let chain = Promise.resolve(); // keeps add/update order while we look at field types
  const emit = (kind) => (recPage, raw) => {
    chain = chain.then(async () => {
      const action = fromRecorded(raw, cfg.browser.baseUrl);
      if (!action) { last = null; return; }
      // Never write a typed password into the leidraad: leave it for the author to fill in.
      if (action.fill && raw.selector) {
        const type = await recPage.locator(raw.selector).first().getAttribute('type', { timeout: 1000 }).catch(() => null);
        if (type === 'password') { action.text = ''; action.secret = true; }
      }
      if (kind === 'update' && !last) kind = 'add';
      // fill clicks the field itself: replace the click that preceded it.
      if (kind === 'add' && action.fill && last?.click === action.fill) kind = 'update';
      last = action;
      send({ id: 'rec', kind, action });
    });
  };
  await context._startRecording({ language: 'javascript' }, { actionAdded: emit('add'), actionUpdated: emit('update'), signalAdded: () => {} });
  recording = context;
}

if (process.argv[2] === '--check') {
  const url = process.argv[3];
  try {
    const b = await launch(true);
    try {
      if (url) {
        const res = await (await b.newPage()).goto(url, { waitUntil: 'commit', timeout: 10000 });
        if (res && res.status() >= 500) throw new Error(`${url} antwoordt met ${res.status()}`);
      }
    } finally { await b.close(); }
    send({ ok: true });
  } catch (e) {
    send({ ok: false, error: String(e.message ?? e).split('\n')[0] });
  }
  process.exit(0);
}

const shutdown = () => Promise.resolve(browser?.close()).catch(() => {}).finally(() => process.exit(0));
process.on('SIGTERM', shutdown);

let queue = Promise.resolve();
createInterface({ input: process.stdin })
  .on('line', (line) => {
    queue = queue.then(async () => {
      let msg;
      try {
        msg = JSON.parse(line);
        debug(`→ ${msg.id} ${msg.op}${msg.ctx !== undefined ? ` ctx=${msg.ctx}` : ''}`);
        if (msg.op === 'start') await start(msg);
        else if (msg.op === 'step') { await stopRecord(); await runAll(msg.ctx, msg.actions); }
        else if (msg.op === 'record') await record(msg.ctx);
        else if (msg.op === 'stopRecord') await stopRecord();
        else throw new Error(`onbekende opdracht ${msg.op}`);
        debug(`✓ ${msg.id}`);
        send({ id: msg.id, ok: true });
      } catch (e) {
        debug(`✗ ${msg?.id}: ${String(e.message ?? e).split('\n')[0]}`);
        send({ id: msg?.id ?? null, ok: false, error: String(e.message ?? e) });
      }
    });
  })
  .on('close', () => { queue.then(shutdown); });
