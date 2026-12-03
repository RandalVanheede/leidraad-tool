// Overlay window: current step + section timer. Driven by buttons and global shortcuts.
import { api } from './api.js';
import { h, clear, fill, inline, flash } from './dom.js';
import { normalize, validate, formatSeconds, formatDelta, inlineTokens, sanitizeCopy } from './schema.js';
import {
  createRunState, elapsedSec, pause, resume, nextStep, prevStep, endSection, reopenSection,
  startNextSection, addMark, toRunRecord, restoreRun,
} from './runstate.js';

const params = new URLSearchParams(location.search);
const root = document.getElementById('overlay');
let doc, st;
const ui = { notes: false, compact: false, full: null, confirmStop: false, stopped: false, savedFile: null, saving: false, markedAt: 0, error: '', armedAt: 0 };
// Autopilot: Chrome runs the actions of each step you move forward to.
const auto = { on: false, state: 'idle', msg: '', req: 0, pending: new Map() };
let refs = {};

const now = () => Date.now();
const section = () => doc.sections[st.sectionIndex];
const step = () => section().steps[st.stepIndex];
const ctxOf = (id) => doc.contexts.find((c) => c.id === id);

function copyValue(s) {
  if (!s) return '';
  if (s.copy) return s.copy;
  const code = [...inlineTokens(s.do), ...inlineTokens(s.detail)].find((t) => t.t === 'code');
  return code ? sanitizeCopy(code.v) : '';
}

async function copy(raw, el) {
  const text = sanitizeCopy(raw);
  if (!text) return;
  try {
    await api.copy(text);
    if (el) flash(el);
  } catch (e) {
    ui.error = `Kopiëren mislukt: ${e}`;
    render();
  }
}

const posOf = (s) => s.sectionIndex * 10000 + s.stepIndex;

function runAuto() {
  const s = step();
  if (!auto.on || st.mode !== 'step' || !s?.actions?.length || s.auto === false) return;
  const req = ++auto.req;
  auto.pending.set(req, `stap ${st.stepIndex + 1}`);
  auto.state = 'busy';
  api.autopilotStep(doc.id, st.sectionIndex, st.stepIndex, req).catch((e) => onAuto({ id: req, ok: false, error: String(e) }));
}

function onAuto(m) {
  if (m.id === 0) {
    auto.state = m.ok ? (auto.pending.size ? 'busy' : 'ok') : 'error';
    auto.msg = m.ok ? '' : `Browser niet gestart: ${m.error}`;
  } else if (auto.pending.has(m.id)) {
    const label = auto.pending.get(m.id);
    auto.pending.delete(m.id);
    if (!m.ok) { auto.state = 'error'; auto.msg = `${label}: ${m.error}`; }
    else if (!auto.pending.size && auto.state !== 'error') auto.state = 'ok';
  } else return;
  render();
}

function set(next) {
  if (next === st) return;
  const forward = next.mode === 'step' && (st.mode !== 'step' || posOf(next) > posOf(st));
  st = next;
  if (forward) runAuto();
  api.emit('run-progress', { leidraadId: doc.id, sectionIndex: st.sectionIndex, stepIndex: st.stepIndex, mode: st.mode }).catch(() => {});
  save();
  render();
}

// The run counts its current section up to now, but stays incomplete until finished.
// Until it is finished or stopped, `resume` holds the state to continue from (also after a crash).
function record() {
  const t = now();
  const rec = { ...toRunRecord(st.mode === 'step' ? endSection(st, doc, t) : st, doc, t), complete: st.mode === 'finished' };
  return st.mode === 'finished' || ui.stopped ? rec : { ...rec, resume: st };
}

// Saved after every change and every 30 s (see init), so a crash, a quit or an empty
// battery keeps the run up to then. Saves are chained: always one file, in order.
let saveChain = Promise.resolve();
function save() {
  saveChain = saveChain.then(async () => {
    const before = ui.error;
    ui.saving = true;
    try {
      ui.savedFile = await api.saveRun(doc.id, record(), ui.savedFile);
      if (ui.error.startsWith('Run niet bewaard')) ui.error = '';
    } catch (e) {
      ui.error = `Run niet bewaard: ${e}`;
    }
    ui.saving = false;
    // A full redraw every checkpoint would steal focus; only when something shows it.
    if (st.mode === 'finished' || ui.error !== before) render();
  });
  return saveChain;
}

const ZOOM_KEY = 'leidraad.overlayZoom';
let zoom = 1;
function setZoom(z) {
  zoom = Math.round(Math.min(2, Math.max(0.8, z)) * 10) / 10;
  document.documentElement.style.setProperty('--zoom', String(zoom));
  try { localStorage.setItem(ZOOM_KEY, String(zoom)); } catch { /* not remembered */ }
}

async function stopRun() {
  if (st.mode === 'step') st = endSection(st, doc, now());
  ui.stopped = true;
  await save();
  await api.endRun(doc.id, ui.savedFile);
}

// Close the overlay but keep the run open: the library offers to continue it.
async function interruptRun() {
  await save();
  await api.endRun(doc.id, ui.savedFile);
}

// Compact: only the head and one line (timer + step), to keep the overlay out of the way.
async function setCompact(on) {
  if (on === ui.compact) return;
  if (on) ui.full = { w: innerWidth, h: innerHeight };
  ui.compact = on;
  render();
  const size = on ? { w: innerWidth, h: root.offsetHeight } : ui.full;
  await api.overlaySize(size.w, size.h).catch((e) => { ui.error = `Formaat niet aangepast: ${e}`; render(); });
}

function compactLine() {
  const s = step();
  const text = ui.error || (auto.state === 'error' ? `⚠ ${auto.msg}` : '')
    || (st.mode === 'end' ? '✓ Sectie afgerond · ⌃⌥→ volgende' : s ? `${st.stepIndex + 1}/${section().steps.length} · ${s.do.replace(/[*`]/g, '')}` : 'Geen stappen');
  return h('div', { class: 'mini', 'data-tauri-drag-region': 'deep' }, timerBlock()[0], h('span', { class: 'mini-do', title: text }, text));
}

const ARM_MS = 3000;
const armed = () => auto.state === 'busy' && now() - ui.armedAt < ARM_MS;

// While the browser is still busy, the first forward press only arms; a second one within
// 3 s goes on. Not disabled: a hanging page would otherwise trap the presenter mid-demo.
const unlessBusy = (fn) => () => {
  if (auto.state === 'busy' && !armed()) {
    ui.armedAt = now();
    render();
    setTimeout(render, ARM_MS + 50);
    return;
  }
  ui.armedAt = 0;
  fn();
};

const actions = {
  next: unlessBusy(() => {
    if (st.mode === 'step') set(nextStep(st, doc, now()));
    else if (st.mode === 'end') set(startNextSection(st, doc, now()));
  }),
  prev: () => set(prevStep(st)),
  'end-section': unlessBusy(() => {
    if (st.mode === 'step') set(endSection(st, doc, now()));
    else if (st.mode === 'end') set(startNextSection(st, doc, now()));
  }),
  copy: () => copy(copyValue(step()), refs.copy),
  notes: () => { ui.notes = !ui.notes; render(); },
  pause: () => {
    if (st.mode !== 'step') return;
    set(st.pausedAt === null ? pause(st, now()) : resume(st, now()));
  },
  mark: () => {
    if (st.mode === 'finished') return;
    ui.markedAt = now();
    set(addMark(st, doc, now()));
    setTimeout(render, 1600);
  },
  bigger: () => setZoom(zoom + 0.1),
  smaller: () => setZoom(zoom - 0.1),
};

// Steps done in the whole leidraad, for the progress bar under the head.
function progress() {
  const total = doc.sections.reduce((a, s) => a + s.steps.length, 0);
  const before = doc.sections.slice(0, st.sectionIndex).reduce((a, s) => a + s.steps.length, 0);
  const done = st.mode === 'finished' ? total : before + (st.mode === 'end' ? section().steps.length : st.stepIndex);
  return { done, total };
}

function timerBlock() {
  const sec = section();
  refs.timer = h('div', { class: 'timer' }, refs.time = h('span', { class: 'time' }), refs.hint = h('span', { class: 'hint' }));
  refs.fill = h('div');
  return [refs.timer, sec.minutes ? h('div', { class: 'track', 'aria-hidden': 'true' }, refs.fill) : null];
}

function tick() {
  if (!refs.time || !doc) return;
  const sec = section();
  const el = elapsedSec(st, now());
  if (!sec.minutes) {
    refs.time.textContent = formatSeconds(el);
    refs.hint.textContent = st.pausedAt !== null ? 'gepauzeerd' : 'checklist · geen timer';
    return;
  }
  const budget = sec.minutes * 60;
  const left = budget - el;
  refs.time.textContent = formatSeconds(left);
  refs.timer.classList.toggle('over', left < 0);
  refs.timer.classList.toggle('warn', left >= 0 && left < 60);
  refs.hint.textContent = st.pausedAt !== null && st.mode === 'step' ? 'gepauzeerd' : left < 0 ? 'over tijd' : `van ${formatSeconds(budget)}`;
  refs.fill.style.width = `${Math.min(100, (el / budget) * 100)}%`;
}

function stepView() {
  const sec = section();
  const s = step();
  const ctx = s ? ctxOf(s.ctx) : null;
  const value = copyValue(s);
  const nextS = sec.steps[st.stepIndex + 1];
  const nextSec = doc.sections[st.sectionIndex + 1];
  const onCopy = (text, el) => copy(text, el);
  return [
    ...timerBlock(),
    sec.goal && ui.notes ? h('div', { class: 'goal' }, 'Doel: ', sec.goal) : null,
    s ? h('div', { class: 'meta' },
      ctx ? h('span', { class: 'ctx', style: { color: ctx.color } }, ctx.id) : null,
      ctx ? h('span', {}, ctx.label, ' ·') : null,
      h('span', {}, `stap ${st.stepIndex + 1} van ${sec.steps.length}`),
      sec.steps.length > 1 ? h('div', { class: 'dots', 'aria-hidden': 'true' },
        sec.steps.map((_, k) => h('span', { class: k < st.stepIndex ? 'done' : k === st.stepIndex ? 'now' : '' }))) : null,
    ) : h('div', { class: 'meta' }, 'Geen stappen in deze sectie'),
    s ? h('div', { class: 'do' }, inline(s.do, onCopy)) : null,
    autoLine(s),
    s && s.detail ? h('div', { class: 'detail' }, inline(s.detail, onCopy)) : null,
    value ? (refs.copy = h('button', { type: 'button', class: 'copy', onClick: () => copy(value, refs.copy), title: 'Kopiëren (⌃⌥C)' },
      h('span', { class: 'copy-val' }, `⧉ ${value}`), h('span', { class: 'kbd' }, '⌃⌥C'))) : null,
    sec.say.length ? h('div', { class: 'notes say' }, h('h3', {}, 'Zeggen'), h('ul', {}, sec.say.map((x) => h('li', {}, inline(x))))) : null,
    ui.notes && sec.fallback.length ? h('div', { class: 'notes fallback' }, h('h3', {}, 'Fallback'), h('ul', {}, sec.fallback.map((x) => h('li', {}, inline(x))))) : null,
    ui.notes && sec.note ? h('div', { class: 'detail' }, inline(sec.note)) : null,
    h('div', { class: 'next' }, 'Hierna: ', nextS ? inline(nextS.do) : nextSec ? `einde sectie → ${nextSec.title}` : 'einde leidraad'),
    ui.markedAt && now() - ui.markedAt < 1500 ? h('div', { class: 'marked' }, '⚑ Moment gemarkeerd') : null,
  ];
}

function autoLine(s) {
  if (!auto.on || !s) return null;
  const has = s.actions?.length && s.auto !== false;
  const text = auto.state === 'error' ? `⚠ ${auto.msg}`
    : auto.state === 'busy' ? '🤖 browser is bezig…'
    : !has ? (s.actions?.length ? '✋ deze stap doe je zelf' : '✋ geen browseracties')
    : '🤖 klaar';
  return h('div', { class: `auto ${auto.state}` }, h('span', {}, text),
    has ? h('button', { type: 'button', class: 'mini', title: 'Acties van deze stap opnieuw uitvoeren', onClick: () => { auto.state = 'busy'; auto.msg = ''; runAuto(); render(); } }, '↻') : null);
}

function endView() {
  const sec = section();
  const result = st.results.find((r) => r.id === sec.id);
  const nextSec = doc.sections[st.sectionIndex + 1];
  const delta = result.actualSec - result.plannedSec;
  return [
    h('div', { class: 'end-head' },
      h('span', { class: 'end-icon', 'aria-hidden': 'true' }, '✓'),
      h('div', {},
        h('div', { class: 'big' }, `${sec.title} afgerond in ${formatSeconds(result.actualSec)}`),
        h('div', { class: 'detail' }, `${result.stepsDone} van ${result.stepsTotal} stappen`),
      ),
    ),
    sec.minutes ? h('div', { class: `delta ${delta > 0 ? 'over' : 'under'}` },
      delta > 0 ? `${formatDelta(delta)} over het budget van ${sec.minutes} min` : `${formatSeconds(-delta)} onder budget`) : null,
    h('button', { type: 'button', class: 'btn-wide', onClick: actions.next }, `Start ${nextSec.title}`),
    h('div', { class: 'next' }, '⌃⌥ → of ⌃⌥ ↵ start ook de volgende sectie'),
    h('button', { type: 'button', class: 'btn-ghost', onClick: () => set(reopenSection(st, now())) }, 'Toch nog verder in deze sectie'),
  ];
}

function finishedView() {
  const rec = toRunRecord(st, doc, now());
  const planned = rec.sections.reduce((a, s) => a + s.plannedSec, 0);
  const actual = rec.sections.reduce((a, s) => a + s.actualSec, 0);
  return [
    h('div', { class: 'end-head' },
      h('span', { class: 'end-icon done', 'aria-hidden': 'true' }, '✓'),
      h('div', {},
        h('div', { class: 'big' }, 'Leidraad afgerond'),
        h('div', { class: 'detail' }, `Gepland ${formatSeconds(planned)} · werkelijk ${formatSeconds(actual)}`),
      ),
    ),
    h('div', { class: `delta ${actual > planned ? 'over' : 'under'}` }, formatDelta(actual - planned)),
    ui.saving ? h('div', { class: 'detail' }, 'Bewaren…') : null,
    h('button', { type: 'button', class: 'btn-wide blue', disabled: ui.saving, onClick: async () => { await saveChain; api.endRun(doc.id, ui.savedFile); } }, 'Naar de nabespreking'),
  ];
}

function stopView() {
  return [
    h('div', { class: 'big' }, 'Run stoppen?'),
    h('div', { class: 'detail' }, 'De tijden tot nu worden altijd bewaard.'),
    h('button', { type: 'button', class: 'btn-ghost', onClick: interruptRun }, 'Onderbreken: later verder waar je was'),
    h('button', { type: 'button', class: 'btn-ghost danger', onClick: stopRun }, 'Afbreken: kan niet meer verder'),
    h('div', { class: 'detail' }, 'Na afbreken telt de rest van de leidraad als niet gedaan.'),
    h('button', { type: 'button', class: 'btn-ghost', onClick: () => { ui.confirmStop = false; render(); } }, 'Verder doen'),
  ];
}

function render() {
  // The stop question and the end of the run need the full overlay.
  if (ui.compact && (ui.confirmStop || st.mode === 'finished')) { setCompact(false); return; }
  refs = {};
  const sec = section();
  // deep: drag from anywhere in the head except its buttons.
  const head = h('div', { class: 'head', 'data-tauri-drag-region': 'deep' },
    h('span', { class: 'where' }, `${doc.title} · ${sec.title} · ${st.sectionIndex + 1}/${doc.sections.length}`),
    h('span', { class: `badge ${st.runMode}`, title: 'Onzichtbaar bij schermdelen' }, st.runMode === 'live' ? 'LIVE' : 'REPETITIE'),
    st.mode !== 'finished' ? h('button', { type: 'button', class: 'icon-btn', title: ui.compact ? 'Vergroten' : 'Verkleinen', 'aria-label': ui.compact ? 'Overlay vergroten' : 'Overlay verkleinen', onClick: () => setCompact(!ui.compact) }, ui.compact ? '▢' : '–') : null,
    st.mode !== 'finished' ? h('button', { type: 'button', class: 'icon-btn', title: 'Run stoppen', 'aria-label': 'Run stoppen', onClick: () => { ui.confirmStop = true; render(); } }, '✕') : null,
  );
  let content;
  if (ui.confirmStop) content = stopView();
  else if (st.mode === 'step') content = stepView();
  else if (st.mode === 'end') content = endView();
  else content = finishedView();
  const p = progress();
  const progressBar = p.total ? h('div', { class: 'progress', role: 'progressbar', 'aria-label': 'Voortgang leidraad', 'aria-valuemin': '0', 'aria-valuemax': String(p.total), 'aria-valuenow': String(p.done), title: `${p.done} van ${p.total} stappen` },
    h('div', { style: { width: `${(p.done / p.total) * 100}%` } })) : null;
  root.classList.toggle('compact', ui.compact);
  if (ui.compact) {
    refs = {}; // the full view above is not shown: the compact line owns the timer
    fill(root, head, progressBar, compactLine());
    tick();
    return;
  }
  const body = h('div', { class: 'body' }, ui.error ? h('div', { class: 'delta over' }, ui.error) : null, content);

  const stepping = st.mode === 'step' && !ui.confirmStop;
  const bar = stepping ? h('div', { class: 'bar' },
    h('button', { type: 'button', title: 'Vorige stap (⌃⌥←)', 'aria-label': 'Vorige stap', disabled: st.stepIndex === 0, onClick: actions.prev }, '←'),
    h('button', { type: 'button', class: `primary ${auto.state === 'busy' ? 'wait' : ''}`, title: auto.state === 'busy' ? 'Browser is nog bezig: twee keer drukken om toch verder te gaan' : 'Volgende stap (⌃⌥→)', onClick: actions.next },
      armed() ? 'Nog eens: toch verder' : 'Volgende →'),
    h('button', { type: 'button', title: 'Sectie afronden (⌃⌥↵)', onClick: actions['end-section'] }, 'Sectie ✓'),
    h('button', { type: 'button', class: ui.notes ? 'on' : '', title: 'Extra notities: doel, fallback (⌃⌥N)', 'aria-label': 'Extra notities', 'aria-pressed': String(ui.notes), onClick: actions.notes }, '✎'),
    h('button', { type: 'button', title: 'Moment markeren (⌃⌥M)', 'aria-label': 'Moment markeren', onClick: actions.mark }, '⚑'),
    h('button', { type: 'button', class: st.pausedAt !== null ? 'on' : '', title: 'Pauze (⌃⌥Space)', 'aria-label': 'Pauze', onClick: actions.pause }, st.pausedAt !== null ? '▶' : 'Ⅱ'),
  ) : null;
  fill(root, head, progressBar, body, bar);
  tick();
}

async function init() {
  try {
    const raw = await api.load(params.get('id'));
    const errors = validate(raw);
    if (errors.length) throw new Error(`Leidraad ongeldig: ${errors[0]}`);
    doc = normalize(raw);
    try { setZoom(Number(localStorage.getItem(ZOOM_KEY)) || 1); } catch { /* default size */ }
    const resumeFile = params.get('resume');
    if (resumeFile) {
      const saved = (await api.listRuns(doc.id)).find((r) => r._file === resumeFile);
      if (!saved?.resume) throw new Error('Deze run is al afgerond of bestaat niet meer');
      st = restoreRun(saved.resume, doc, Date.parse(saved.endedAt), now());
      ui.savedFile = resumeFile;
    } else {
      st = createRunState(doc, params.get('mode') === 'live' ? 'live' : 'rehearsal', now());
    }
    if (doc.browser) {
      auto.on = true;
      auto.state = 'busy';
      api.listen('autopilot', onAuto);
      await api.autopilotStart(doc.id).catch((e) => onAuto({ id: 0, ok: false, error: String(e) }));
      // Resumed: the browser starts fresh, so the presenter decides when to replay (↻).
      if (!resumeFile) runAuto();
    }
    render();
    save();
    setInterval(tick, 250);
    setInterval(() => { if (st.mode !== 'finished') save(); }, 30000);
    api.listen('shortcut', (action) => { if (!ui.confirmStop && actions[action]) actions[action](); });
    api.emit('run-progress', { leidraadId: doc.id, sectionIndex: st.sectionIndex, stepIndex: st.stepIndex, mode: st.mode }).catch(() => {});
  } catch (e) {
    fill(root, 
      h('div', { class: 'body' }, h('div', { class: 'big' }, 'Kan de leidraad niet laden'), h('div', { class: 'detail' }, String(e.message ?? e)),
        h('button', { type: 'button', class: 'btn-ghost', onClick: () => api.endRun(params.get('id') || 'onbekend') }, 'Sluiten')),
    );
  }
}

init();
