// Editor side of the autopilot: record what you click in Chrome into a step
// (or a context's login `setup`), replay it, and show the actions compactly.
import { api } from './api.js';
import { h, fill, toast, ask } from './dom.js';
import { verbOf, secretFields } from './actions.js';

const rec = { openFor: null, target: null, req: 1000, waits: new Map() };
const strips = new WeakMap(); // actions holder object -> redraw function of its strip

api.listen('autopilot', (m) => {
  if (m.id === 'rec') {
    const t = rec.target;
    if (!t) return;
    const list = (t.obj[t.key] ??= []);
    if (m.kind === 'update' && list.length) list[list.length - 1] = m.action;
    else list.push(m.action);
    t.onChange();
    strips.get(t.obj)?.();
    return;
  }
  const w = rec.waits.get(m.id);
  if (!w) return;
  rec.waits.delete(m.id);
  if (m.ok) w.resolve(); else w.reject(new Error(m.error));
});

// Sends a runner command and waits for its reply event.
function call(id, send) {
  return new Promise((resolve, reject) => {
    rec.waits.set(id, { resolve, reject });
    send().catch((e) => { rec.waits.delete(id); reject(e); });
  });
}

const APPROVED_KEY = 'leidraad.approvedOrigins';
const readApproved = () => { try { return JSON.parse(localStorage.getItem(APPROVED_KEY)) ?? []; } catch { return []; } };

/**
 * A shared leidraad chooses where the browser goes: ask once per origin, remember it,
 * and tell the app (which refuses to start the browser for anything else).
 */
export async function approveHost(doc) {
  if (!doc.browser?.baseUrl) return false;
  let origin;
  try { origin = new URL(doc.browser.baseUrl).origin; } catch { return false; }
  const list = readApproved();
  if (!list.includes(origin)) {
    const ok = await ask(`Deze leidraad laat een browser klikken en typen op ${origin}. Toestaan?`, {
      ok: 'Toestaan', details: ['Doe dit alleen voor je eigen demo-omgeving.', 'Je kan dit later intrekken door de app-gegevens te wissen.'],
    });
    if (!ok) return false;
    try { localStorage.setItem(APPROVED_KEY, JSON.stringify([...list, origin])); } catch { /* ask again next time */ }
  }
  await api.autopilotApprove(origin);
  return true;
}

const targetText = (t) => (typeof t === 'string' ? t : t?.label ?? t?.name ?? t?.text ?? t?.css ?? '');

/**
 * Asks for the passwords of `secret` fields and hands them to the app (memory only,
 * cleared when the run or browser stops). false = cancelled.
 */
export function provideSecrets(doc) {
  const fields = secretFields(doc);
  if (!fields.length) return api.autopilotSecrets(doc.id, {}).then(() => true);
  return new Promise((resolve) => {
    const inputs = fields.map((f) => h('input', { type: 'password', autocomplete: 'off', 'aria-label': `Wachtwoord ${f.where}` }));
    const done = async (ok) => {
      dlg.close(); dlg.remove();
      if (!ok) return resolve(false);
      const secrets = Object.fromEntries(fields.map((f, i) => [f.key, inputs[i].value]));
      try { await api.autopilotSecrets(doc.id, secrets); resolve(true); } catch (e) { toast(String(e), 'bad'); resolve(false); }
    };
    const dlg = h('dialog', { class: 'dlg' },
      h('p', {}, `Wachtwoorden voor ${new URL(doc.browser.baseUrl).origin}`),
      h('div', { class: 'detail' }, 'Worden niet bewaard: alleen voor deze run.'),
      fields.map((f, i) => h('label', { class: 'field' }, `${f.where}: ${targetText(f.target)}`, inputs[i])),
      h('div', { class: 'dlg-actions' },
        h('button', { type: 'button', class: 'btn', onClick: () => done(false) }, 'Annuleren'),
        h('button', { type: 'button', class: 'btn primary', onClick: () => done(true) }, 'Verder')),
    );
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); done(false); });
    dlg.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); done(true); } });
    document.body.append(dlg);
    dlg.showModal();
  });
}

async function ensureBrowser(doc) {
  if (rec.openFor === doc.id) return;
  if (!doc.browser?.baseUrl) throw new Error('Vul eerst de demo-URL in (Algemeen) en bewaar.');
  if (!(await approveHost(doc))) throw new Error('Browser niet gestart: host niet toegestaan.');
  // Keys must match the saved file the app reads; step tests (▶) don't get secrets, so only the login.
  const saved = await api.load(doc.id);
  if (!(await provideSecrets({ ...saved, sections: [] }))) throw new Error('Browser niet gestart: geannuleerd.');
  toast('Chrome starten…');
  // lazy: only the window a test or recording uses opens (and logs in).
  await call(0, () => api.autopilotStart(doc.id, true));
  rec.openFor = doc.id;
}

/** A run restarts the runner with its own browser; forget ours. */
export function forgetBrowser() {
  rec.openFor = null;
  rec.target = null;
}

async function guarded(fn) {
  try {
    await fn();
  } catch (e) {
    // A dead runner answers with a broken pipe: start fresh next time.
    if (/pipe|niet gestart/i.test(String(e.message ?? e))) rec.openFor = null;
    toast(String(e.message ?? e), 'bad');
  }
}

export const isRecording = (obj) => rec.target?.obj === obj;

export async function startRecording(doc, target) {
  await guarded(async () => {
    await ensureBrowser(doc);
    if (!rec.target || rec.target.ctx !== target.ctx) {
      const id = ++rec.req;
      await call(id, () => api.autopilotRecord(target.ctx, id));
    }
    const prev = rec.target?.obj;
    rec.target = target;
    if (prev) strips.get(prev)?.();
    strips.get(target.obj)?.();
  });
}

export async function stopRecording() {
  const prev = rec.target?.obj;
  rec.target = null;
  if (prev) strips.get(prev)?.();
  await guarded(async () => {
    const id = ++rec.req;
    await call(id, () => api.autopilotStopRecord(id));
  });
}

async function replay(doc, ctx, actions) {
  await guarded(async () => {
    await ensureBrowser(doc);
    if (rec.target) await stopRecording();
    const id = ++rec.req;
    toast('Acties uitvoeren…');
    try {
      await call(id, () => api.autopilotActions(ctx, actions, id));
    } catch (e) {
      // Usually the page is not where the step starts: the previous test already moved it on.
      if (/Timeout/.test(e.message)) throw new Error(`${e.message} ▶ Test begint op de huidige pagina: zet de browser eerst waar deze stap start.`);
      throw e;
    }
    toast('Acties uitgevoerd');
  });
}

// `internal:role=button[name="Opslaan"i]` -> `button "Opslaan"`, for display only.
export function describe(a) {
  const v = verbOf(a);
  const t = a[v];
  let what = '';
  if (typeof t === 'string') {
    const role = t.match(/internal:role=(\w+)\[name="([^"]*)"/);
    const lbl = t.match(/internal:(?:label|text|attr=\[placeholder)=?"([^"]*)"/);
    what = role ? `${role[1]} "${role[2]}"` : lbl ? `"${lbl[1]}"` : t;
    if (t.includes('enter-frame')) what = `iframe › ${what}`;
  } else if (t && typeof t === 'object') {
    what = t.role ? `${t.role} "${t.name ?? ''}"` : `"${t.label ?? t.text ?? t.css}"`;
  } else what = String(t);
  const extra = a.secret ? ` ← (wachtwoord: vul "text" in via JSON)` : a.text !== undefined ? ` ← "${a.text}"` : a.value !== undefined ? ` = ${a.value}` : a.file ? ` ← assets/${a.file}` : '';
  return `${v} ${what}${extra}`;
}

/**
 * Compact action list with record / test / clear buttons.
 * target: { obj, key, ctx, onChange, next? } — `next()` moves the recording on to the next step.
 */
export function actionsStrip(doc, target) {
  const el = h('div', { class: 'actstrip' });
  const draw = () => {
    const list = target.obj[target.key] ?? [];
    const recording = isRecording(target.obj);
    fill(el,
      h('div', { class: 'actbar' },
        h('span', { class: `actcount ${recording ? 'rec' : ''}` }, recording ? '● opname loopt' : `🤖 ${list.length} actie${list.length === 1 ? '' : 's'}`),
        recording
          ? [h('button', { type: 'button', class: 'mini', onClick: stopRecording }, '■ Stop'),
            target.next ? h('button', { type: 'button', class: 'mini', title: 'Wat je nu doet, komt in de volgende stap', onClick: target.next }, 'Volgende stap →') : null]
          : h('button', { type: 'button', class: 'mini', title: 'Klik door de demo in Chrome; elke actie komt hier', onClick: () => startRecording(doc, target) }, '● Opnemen'),
        list.length ? h('button', { type: 'button', class: 'mini', title: 'Deze acties nu uitvoeren', onClick: () => replay(doc, target.ctx, list) }, '▶ Test') : null,
        list.length && !recording ? h('button', { type: 'button', class: 'mini', onClick: () => { delete target.obj[target.key]; target.onChange(); draw(); } }, 'Wissen') : null,
      ),
      list.length ? h('ol', { class: 'actlist' }, list.map((a, k) => h('li', {},
        h('code', {}, describe(a)),
        h('button', { type: 'button', class: 'mini', 'aria-label': 'Actie verwijderen', onClick: () => {
          list.splice(k, 1);
          if (!list.length) delete target.obj[target.key];
          target.onChange(); draw();
        } }, '✕')))) : null,
    );
  };
  strips.set(target.obj, draw);
  draw();
  return el;
}
