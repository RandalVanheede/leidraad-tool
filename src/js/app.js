// Management window: list, editor (form + JSON), read view, runs and run summary.
import { api } from './api.js';
import { h, clear, fill, inline, flash, ask, toast } from './dom.js';
import {
  validate, normalize, newLeidraad, newSection, newStep, slugify, uniqueId, isValidId, totals,
  formatSeconds, formatDelta, summarizeRun, DEFAULT_COLORS, sanitizeCopy,
} from './schema.js';
import { markdownToLeidraad } from './markdown.js';
import { actionsStrip, approveHost, forgetBrowser, startRecording, provideSecrets } from './recorder.js';
import { secretFields } from './actions.js';

const view = document.getElementById('view');
const live = { leidraadId: null, sectionIndex: -1, stepIndex: -1 }; // progress from the overlay
let editorState = null; // { doc, previousId, dirty }
let ignoreHash = false;
let lastHash = location.hash;
let listSig = ''; // what the list was drawn from; see the focus handler

const copyChip = async (text, el) => {
  try { await api.copy(sanitizeCopy(text)); flash(el); } catch (e) { toast(`Kopiëren mislukt: ${e}`, 'bad'); }
};
const fail = (e) => toast(String(e?.message ?? e), 'bad');
const go = (hash) => { location.hash = hash; };

// ---------- Router ----------
async function route() {
  if (ignoreHash) { ignoreHash = false; return; }
  if (editorState?.dirty && !location.hash.startsWith('#edit/') && location.hash !== '#new') {
    const leave = await ask('Je hebt niet-bewaarde wijzigingen. Toch weggaan?', { ok: 'Weggaan zonder bewaren', danger: true });
    if (!leave) { ignoreHash = true; location.hash = lastHash; return; }
  }
  if (!location.hash.startsWith('#edit/') && location.hash !== '#new') editorState = null;
  lastHash = location.hash;
  const [name, a, b] = location.hash.replace(/^#/, '').split('/').map(decodeURIComponent);
  try {
    if (name === 'new') return renderEditor(null);
    if (name === 'edit') return renderEditor(a);
    if (name === 'view') return renderReadView(a);
    if (name === 'runs') return renderRuns(a);
    if (name === 'run') return renderSummary(a, b);
    return renderList();
  } catch (e) { fail(e); }
}

function page(...children) {
  fill(view, h('div', { class: 'page' }, children));
  view.focus({ preventScroll: true });
}

// ---------- List ----------
async function renderList() {
  const items = await api.list();
  listSig = JSON.stringify(items);
  const runsById = Object.fromEntries(await Promise.all(items.filter((i) => isValidId(i.id) && !i._error)
    .map(async (i) => [i.id, await api.listRuns(i.id).catch(() => [])])));
  const allTags = [...new Set(items.flatMap((i) => (Array.isArray(i.tags) ? i.tags : [])).filter(Boolean))].sort();
  let activeTag = '';
  const search = h('input', { type: 'search', placeholder: 'Zoek op titel, omschrijving of tag', 'aria-label': 'Zoeken' });
  const listEl = h('div', { class: 'list' });
  const chipsEl = h('div', { class: 'filter-chips' });
  const fileInput = h('input', { type: 'file', class: 'hidden-input', accept: '.json,.md,.markdown,application/json,text/markdown', multiple: true, onChange: (e) => importFiles(e.target.files, items) });

  const drawChips = () => {
    if (!allTags.length) return;
    fill(chipsEl,
      h('button', { type: 'button', class: `chip-filter ${activeTag === '' ? 'on' : ''}`, onClick: () => { activeTag = ''; drawChips(); draw(); } }, `Alles (${items.length})`),
      allTags.map((tag) => h('button', { type: 'button', class: `chip-filter ${activeTag === tag ? 'on' : ''}`, onClick: () => { activeTag = activeTag === tag ? '' : tag; drawChips(); draw(); } }, tag)),
    );
  };

  const draw = () => {
    const q = search.value.trim().toLowerCase();
    const shown = items.filter((i) => {
      if (activeTag && !(i.tags ?? []).includes(activeTag)) return false;
      if (!q) return true;
      return `${i.title ?? ''} ${i.description ?? ''} ${(i.tags ?? []).join(' ')} ${i._file}`.toLowerCase().includes(q);
    });
    fill(listEl, shown.length ? shown.map((i) => listRow(i, runsById[i.id] ?? [])) : h('div', { class: 'card empty' },
      items.length ? 'Geen leidraden gevonden.' : 'Nog geen leidraden. Maak er een of importeer JSON of Markdown.'));
  };
  search.addEventListener('input', draw);
  page(
    h('div', { class: 'top' },
      h('h1', {}, 'Leidraden'),
      h('button', { type: 'button', class: 'btn', onClick: () => fileInput.click() }, 'Importeren (JSON of Markdown)'),
      h('button', { type: 'button', class: 'btn primary', onClick: () => go('#new') }, '+ Nieuwe leidraad'),
      h('button', { type: 'button', class: 'btn icon gear', title: 'Instellingen (⌘,)', 'aria-label': 'Instellingen', onClick: openSettings }, '⚙'),
      fileInput,
    ),
    h('div', { class: 'searchbar' },
      h('div', { class: 'searchwrap' }, h('span', { class: 'search-ico', 'aria-hidden': 'true' }, '⌕'), search),
      allTags.length ? chipsEl : null,
    ),
    listEl,
  );
  drawChips();
  draw();
}

function lastRunText(runs) {
  if (!runs.length) return 'nog niet gerepeteerd';
  const last = runs[runs.length - 1];
  const sum = summarizeRun(last);
  const when = new Date(last.startedAt).toLocaleDateString('nl-BE', { day: 'numeric', month: 'short' });
  return h('span', {}, `laatste run ${when} · `, h('span', { class: sum.delta > 0 ? 'over' : 'under' }, formatDelta(sum.delta)));
}

function overflowMenu(doc, runs) {
  const details = h('details', { class: 'more' });
  const close = () => { details.open = false; };
  details.append(
    h('summary', { class: 'btn small icon', title: 'Meer acties', 'aria-label': 'Meer acties' }, '⋯'),
    h('div', { class: 'more-menu' },
      h('button', { type: 'button', class: 'menu-item', onClick: () => { close(); go(`#runs/${doc.id}`); } },
        h('span', {}, 'Runs bekijken'), h('span', { class: 'menu-count' }, String(runs.length))),
      h('button', { type: 'button', class: 'menu-item', onClick: () => { close(); showPreflight(doc.id); } }, 'Controleren voor live'),
      h('button', { type: 'button', class: 'menu-item', onClick: () => { close(); duplicate(doc); } }, 'Dupliceren'),
      h('div', { class: 'menu-sep' }),
      h('button', { type: 'button', class: 'menu-item btn danger', onClick: () => { close(); remove(doc, runs); } }, 'Verwijderen'),
    ),
  );
  return details;
}

function listRow(item, runs) {
  if (item._error || validate(item).length) {
    const problems = item._error ? [item._error] : validate(item);
    return h('div', { class: 'card row broken' },
      h('div', { class: 'info' }, h('div', { class: 'title' }, item._file), h('div', { class: 'meta over' }, problems[0])),
      // Only schema errors are repairable here; a broken file (or id ≠ file name) is fixed on disk.
      !item._error && isValidId(item.id) ? h('button', { type: 'button', class: 'btn small', onClick: () => go(`#edit/${item.id}`) }, 'Repareren in JSON') : null);
  }
  const doc = normalize(item);
  const t = totals(doc);
  const open = runs.at(-1)?.resume ? runs.at(-1) : null; // last run was interrupted
  return h('div', { class: 'card row' },
    h('div', { class: 'info' },
      h('div', { class: 'row-head' },
        h('div', { class: 'title' }, doc.title),
        doc.tags.length ? h('div', { class: 'tags' }, doc.tags.map((x) => h('span', { class: 'tag' }, x))) : null,
      ),
      doc.description ? h('div', { class: 'row-desc' }, doc.description) : null,
      h('div', { class: 'meta' }, `${t.sections} secties · ${t.steps} stappen · ${t.minutes ? `${t.minutes} min` : 'geen tijdslimiet'} · `, lastRunText(runs)),
    ),
    h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'btn small subtle', onClick: () => go(`#view/${doc.id}`) }, 'Bekijken'),
      h('button', { type: 'button', class: 'btn small', onClick: () => go(`#edit/${doc.id}`) }, 'Bewerken'),
      open ? h('button', { type: 'button', class: 'btn small primary', title: 'Onderbroken run hervatten', onClick: () => start(doc.id, open.mode, open._file) }, 'Verder') : null,
      h('button', { type: 'button', class: 'btn small', onClick: () => start(doc.id, 'rehearsal') }, 'Repetitie'),
      h('button', { type: 'button', class: 'btn small go', onClick: () => start(doc.id, 'live') }, 'Start live'),
      overflowMenu(doc, runs),
    ),
  );
}

async function takenIds() {
  return new Set((await api.list()).map((i) => i.id).filter(Boolean));
}

async function duplicate(doc) {
  const copy = structuredClone(doc);
  copy.title = `${doc.title} (kopie)`;
  copy.id = uniqueId(`${doc.id}-kopie`, await takenIds());
  await api.save(copy.id, copy).catch(fail);
  toast('Gedupliceerd');
  renderList();
}

async function remove(doc, runs = []) {
  const n = runs.length;
  const choice = n
    ? await ask(`"${doc.title}" verwijderen? Er ${n === 1 ? 'is 1 run' : `zijn ${n} runs`}.`, { ok: 'Verwijderen, runs bewaren', alt: 'Alles verwijderen' })
    : await ask(`"${doc.title}" verwijderen? Het JSON-bestand wordt gewist.`, { ok: 'Verwijderen', danger: true });
  if (!choice) return;
  try { await api.remove(doc.id, choice === 'alt'); toast('Verwijderd'); } catch (e) { fail(e); }
  renderList();
}

// Checks before going live. Returns lines for a dialog and how many are problems.
async function preflight(id) {
  const lines = [];
  let bad = 0;
  const line = (ok, text) => { if (ok === false) bad++; lines.push(`${ok === false ? '✗' : ok ? '✓' : '•'} ${text}`); };
  let raw;
  try { raw = await api.load(id); } catch (e) { line(false, String(e)); return { lines, bad }; }
  const errors = validate(raw);
  line(!errors.length, errors.length ? `Leidraad ongeldig: ${errors[0]}` : 'Leidraad geldig');
  const r = await api.preflight(id).catch((e) => ({ error: String(e) }));
  if (r.error) line(false, r.error);
  if (r.uploads) line(!r.missingAssets.length, r.missingAssets.length ? `Ontbreekt in assets/: ${r.missingAssets.join(', ')}` : 'Uploadbestanden aanwezig');
  if (r.browser) {
    const host = new URL(raw.browser.baseUrl).host;
    if (!r.browser.ok) line(false, `Autopilot: ${r.browser.error}`);
    else if (r.urlChecked) line(true, `Browser start en ${host} is bereikbaar`);
    else line(null, `Browser start; ${host} niet gecontroleerd (niet toegestaan)`);
  }
  const secrets = errors.length ? 0 : secretFields(raw).length;
  if (secrets) line(null, `${secrets} ${secrets === 1 ? 'wachtwoord wordt' : 'wachtwoorden worden'} gevraagd bij de start`);
  return { lines, bad };
}

async function showPreflight(id) {
  const doc = await api.load(id).catch(() => null);
  if (doc?.browser) await approveHost(doc);
  toast('Controleren…');
  const { lines, bad } = await preflight(id);
  await ask(bad ? 'Niet alles is in orde:' : 'Klaar voor live.', { ok: 'Sluiten', cancel: null, details: lines });
}

// resume: run file of an interrupted run to continue.
async function start(id, mode, resume = null) {
  try {
    forgetBrowser();
    const doc = await api.load(id);
    const auto = doc.browser ? await approveHost(doc) : false; // declined: the run starts without autopilot
    if (mode === 'live') {
      toast('Controleren…');
      const { lines, bad } = await preflight(id);
      if (bad && !(await ask('Niet alles is in orde voor deze live-demo:', { ok: 'Toch starten', details: lines }))) return;
    }
    if (auto && !(await provideSecrets(doc))) return;
    await api.startRun(id, mode, resume);
    if (resume) toast('Run hervat: overlay staat rechtsboven');
    else toast(mode === 'live' ? 'Live gestart: overlay staat rechtsboven' : 'Repetitie gestart: overlay staat rechtsboven');
  } catch (e) { fail(e); }
}

async function importFiles(fileList, existing) {
  const taken = new Set(existing.map((i) => i.id).filter(Boolean));
  let lastId = null;
  for (const file of fileList) {
    const text = await file.text();
    let doc;
    if (/\.(md|markdown)$/i.test(file.name)) {
      doc = markdownToLeidraad(text, { takenIds: taken });
    } else {
      try { doc = JSON.parse(text); } catch (e) { await ask(`${file.name} is geen geldige JSON.`, { cancel: null, details: [String(e.message)] }); continue; }
      if (!isValidId(doc.id)) doc.id = slugify(doc.title ?? file.name.replace(/\.json$/i, ''), 'leidraad');
      if (taken.has(doc.id)) doc.id = uniqueId(doc.id, new Set(taken));
      const errors = validate(doc);
      if (errors.length) { await ask(`${file.name} volgt het schema niet:`, { cancel: null, details: errors.slice(0, 15) }); continue; }
      doc = normalize(doc);
    }
    taken.add(doc.id);
    try { await api.save(doc.id, doc); lastId = doc.id; } catch (e) { fail(e); }
  }
  if (!lastId) return renderList();
  toast('Geïmporteerd');
  go(`#edit/${lastId}`);
}

// ---------- Editor ----------
async function renderEditor(id) {
  if (!editorState || editorState.forId !== (id ?? '#new')) {
    let doc, previousId = null;
    if (id) {
      const raw = await api.load(id);
      doc = validate(raw).length ? raw : normalize(raw);
      previousId = id;
    } else {
      doc = newLeidraad('Nieuwe leidraad', await takenIds());
    }
    editorState = { forId: id ?? '#new', doc, previousId, dirty: false, tab: validate(doc).length ? 'json' : 'form', selected: 'general' };
  }
  drawEditor();
}

function markDirty() {
  editorState.dirty = true;
  updateStatus();
}

let statusEl, errorsEl, saveBtn;
function updateStatus() {
  const errors = validate(editorState.doc);
  statusEl.className = `status ${errors.length ? 'bad' : editorState.dirty ? 'dirty' : 'ok'}`;
  statusEl.textContent = errors.length ? `${errors.length} fout(en)` : editorState.dirty ? 'Niet bewaard' : 'Bewaard · geldig';
  saveBtn.disabled = errors.length > 0 || !editorState.dirty;
  clear(errorsEl);
  errorsEl.hidden = !errors.length || editorState.tab === 'json';
  if (errors.length) errorsEl.append(h('strong', {}, 'Nog op te lossen voor je kan bewaren'), h('ul', {}, errors.slice(0, 8).map((e) => h('li', {}, e))));
}

async function saveEditor() {
  const es = editorState;
  const errors = validate(es.doc);
  if (errors.length) return;
  const doc = normalize(es.doc);
  try {
    await api.save(doc.id, doc, es.previousId);
    es.doc = doc;
    es.previousId = doc.id;
    es.forId = doc.id;
    es.dirty = false;
    toast('Bewaard');
    if (location.hash !== `#edit/${doc.id}`) { ignoreHash = true; location.hash = `#edit/${doc.id}`; lastHash = location.hash; }
    drawEditor();
  } catch (e) { fail(e); }
}

function drawEditor() {
  const es = editorState;
  statusEl = h('span');
  errorsEl = h('div', { class: 'errors' });
  saveBtn = h('button', { type: 'button', class: 'btn primary', onClick: saveEditor }, 'Bewaren');
  const tab = (key, label) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(es.tab === key), onClick: () => switchTab(key) }, label);
  const top = h('div', { class: 'top' },
    h('a', { href: '#', class: 'back' }, '← Leidraden'),
    h('h1', {}, es.doc.title || 'Naamloze leidraad'),
    statusEl,
    h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Weergave' }, tab('form', 'Formulier'), tab('json', 'JSON')),
    saveBtn,
    es.previousId ? h('button', { type: 'button', class: 'btn', onClick: () => start(es.previousId, 'rehearsal'), title: 'Start de bewaarde versie' }, 'Repetitie') : null,
    es.previousId ? h('button', { type: 'button', class: 'btn go', onClick: () => start(es.previousId, 'live'), title: 'Start live met de bewaarde versie' }, 'Start live') : null,
  );
  const body = es.tab === 'json' ? jsonPanel() : formPanel();
  fill(view, h('div', { class: 'page wide' }, top, errorsEl, body));
  updateStatus();
}

function switchTab(key) {
  const es = editorState;
  if (key === es.tab) return;
  if (es.tab === 'json') {
    const ta = document.getElementById('json-text');
    try { es.doc = JSON.parse(ta.value); } catch (e) { return toast(`JSON klopt niet: ${e.message}`, 'bad'); }
    if (validate(es.doc).length) return toast('Los eerst de fouten op voor je naar het formulier gaat', 'bad');
    es.doc = { ...normalize(es.doc), id: es.doc.id };
  }
  es.tab = key;
  drawEditor();
}

function jsonPanel() {
  const es = editorState;
  const out = h('div', { class: 'errors', hidden: true });
  const ta = h('textarea', { id: 'json-text', class: 'json', spellcheck: 'false', 'aria-label': 'JSON van de leidraad', value: JSON.stringify(es.doc, null, 2) });
  const check = () => {
    clear(out);
    let parsed;
    try { parsed = JSON.parse(ta.value); } catch (e) { out.hidden = false; out.append(h('strong', {}, 'Geen geldige JSON: '), e.message); return; }
    es.doc = parsed;
    markDirty();
    const errors = validate(parsed);
    out.hidden = !errors.length;
    if (errors.length) out.append(h('strong', {}, 'Schemafouten'), h('ul', {}, errors.slice(0, 15).map((x) => h('li', {}, x))));
  };
  ta.addEventListener('input', check);
  return h('div', { class: 'card panel' },
    h('div', { class: 'eyebrow' }, 'JSON · schema leidraad/v1 (zie schema/leidraad.schema.json)'),
    out, ta);
}

function formPanel() {
  const es = editorState;
  const doc = es.doc;
  const nav = h('div', { class: 'secnav' },
    h('div', { class: `item ${es.selected === 'general' ? 'active' : ''}`, onClick: () => select('general') }, h('span', { class: 'name' }, 'Algemeen')),
    h('div', { class: 'eyebrow', style: { padding: '8px 4px 2px' } }, `Secties · ${totals(doc).minutes} min`),
    doc.sections.map((s, i) => h('div', { class: `item ${es.selected === i ? 'active' : ''}`, onClick: () => select(i) },
      h('div', { class: 'item-text' },
        h('span', { class: 'name' }, s.title || '(zonder titel)'),
        h('span', { class: 'mins' }, `${s.minutes ? `${s.minutes} min` : 'checklist'} · ${s.steps.length} ${s.steps.length === 1 ? 'stap' : 'stappen'}`),
      ),
      h('div', { class: 'sec-ops' },
        h('button', { type: 'button', class: 'mini', title: 'Omhoog', 'aria-label': 'Sectie omhoog', onClick: (e) => { e.stopPropagation(); moveSection(i, -1); } }, '↑'),
        h('button', { type: 'button', class: 'mini', title: 'Omlaag', 'aria-label': 'Sectie omlaag', onClick: (e) => { e.stopPropagation(); moveSection(i, 1); } }, '↓'),
      ),
    )),
    h('button', { type: 'button', class: 'btn', onClick: addSection }, '+ Sectie'),
  );
  const panel = es.selected === 'general' ? generalPanel() : sectionPanel(es.selected);
  return h('div', { class: 'editor' }, nav, panel);
}

function select(key) { editorState.selected = key; drawEditor(); }

function moveSection(i, dir) {
  const s = editorState.doc.sections;
  const j = i + dir;
  if (j < 0 || j >= s.length) return;
  [s[i], s[j]] = [s[j], s[i]];
  if (editorState.selected === i) editorState.selected = j;
  markDirty(); drawEditor();
}

function addSection() {
  const doc = editorState.doc;
  const sec = newSection(`Sectie ${doc.sections.length + 1}`);
  sec.id = uniqueId(sec.id, new Set(doc.sections.map((s) => s.id)));
  doc.sections.push(sec);
  editorState.selected = doc.sections.length - 1;
  markDirty(); drawEditor();
}

// Input bound to obj[key]; updates without re-rendering so focus stays put.
function bind(obj, key, props = {}, transform = (v) => v) {
  const tag = props.multiline ? 'textarea' : 'input';
  const el = h(tag, { type: props.type ?? 'text', class: props.class, value: obj[key] ?? '', placeholder: props.placeholder, 'aria-label': props.label, min: props.min, max: props.max, rows: props.rows });
  el.addEventListener('input', () => { obj[key] = transform(el.value); markDirty(); props.onInput?.(); });
  return el;
}
const field = (label, input, help) => h('label', { class: 'field' }, label, input, help ? h('span', { class: 'help' }, help) : null);
const lines = (v) => v.split('\n').map((x) => x.trim()).filter(Boolean);

function generalPanel() {
  const doc = editorState.doc;
  const ctxList = h('div', { class: 'steps' });
  const drawCtx = () => fill(ctxList, 
    doc.contexts.length ? h('div', { class: 'ctxrow head' }, ['Id', 'Label', 'Kleur', ''].map((t) => h('span', {}, t))) : null,
    doc.contexts.map((c, i) => {
      const color = h('input', { type: 'color', value: c.color, 'aria-label': `Kleur context ${c.id}` });
      color.addEventListener('input', () => { c.color = color.value; markDirty(); });
      return [h('div', { class: 'ctxrow' },
        bind(c, 'id', { label: 'Id', placeholder: 'A' }),
        bind(c, 'label', { label: 'Label', placeholder: 'webadmin' }),
        color,
        h('button', { type: 'button', class: 'mini', 'aria-label': 'Context verwijderen', onClick: () => { doc.contexts.splice(i, 1); markDirty(); drawCtx(); } }, '✕')),
        doc.browser ? h('div', { class: 'actwrap' }, h('span', { class: 'help' }, `Voorbereiding van ${c.id} (bv. inloggen), loopt bij het starten van de browser:`),
          actionsStrip(doc, { obj: c, key: 'setup', ctx: c.id, onChange: markDirty })) : null];
    }),
    h('button', { type: 'button', class: 'btn small', style: { alignSelf: 'flex-start' }, onClick: () => {
      const used = new Set(doc.contexts.map((c) => c.id));
      const id = 'ABCDEFGHIJ'.split('').find((x) => !used.has(x)) ?? 'X';
      doc.contexts.push({ id, label: '', color: DEFAULT_COLORS[doc.contexts.length % DEFAULT_COLORS.length] });
      markDirty(); drawCtx();
    } }, '+ Context'),
  );
  drawCtx();
  const tags = h('input', { type: 'text', value: doc.tags.join(', '), 'aria-label': 'Tags' });
  const baseUrl = h('input', { type: 'url', value: doc.browser?.baseUrl ?? '', placeholder: 'https://…', 'aria-label': 'Demo-URL' });
  baseUrl.addEventListener('input', () => {
    const v = baseUrl.value.trim();
    if (v) doc.browser = { ...doc.browser, baseUrl: v }; else delete doc.browser;
    markDirty();
  });
  baseUrl.addEventListener('change', drawCtx);
  tags.addEventListener('input', () => { doc.tags = tags.value.split(',').map((t) => t.trim()).filter(Boolean); markDirty(); });
  return h('div', { class: 'card panel' },
    h('div', { class: 'grid2' },
      field('Titel', bind(doc, 'title', { label: 'Titel' })),
      field('Id (bestandsnaam)', bind(doc, 'id', { label: 'Id' }), 'kleine letters, cijfers en koppeltekens'),
    ),
    field('Omschrijving', bind(doc, 'description', { multiline: true, rows: 2, label: 'Omschrijving' })),
    field('Tags', tags, 'gescheiden door komma’s'),
    field('Demo-URL (autopilot)', baseUrl, 'bv. https://demo.ddev.site. Met een URL kan Chrome de stappen voor je uitvoeren en kan je ze opnemen. Bewaar eerst.'),
    h('div', { class: 'eyebrow' }, 'Contexten'),
    h('div', { class: 'detail' }, 'Vensters, accounts of rollen waarin een stap gebeurt. Ze krijgen een gekleurd label in de overlay.'),
    ctxList,
  );
}

function sectionPanel(i) {
  const doc = editorState.doc;
  const sec = doc.sections[i];
  if (!sec) { editorState.selected = 'general'; return generalPanel(); }
  const stepsEl = h('div', { class: 'steps' });
  const ctxSelect = (st) => {
    const sel = h('select', { 'aria-label': 'Context' },
      h('option', { value: '' }, '—'),
      doc.contexts.map((c) => h('option', { value: c.id }, `${c.id} ${c.label}`)));
    sel.value = st.ctx ?? '';
    sel.addEventListener('change', () => { st.ctx = sel.value; markDirty(); });
    return sel;
  };
  const drawSteps = () => fill(stepsEl,
    sec.steps.map((st, j) => h('div', { class: 'steprow' },
      h('div', { class: 'step-head' },
        h('span', { class: 'step-num' }, `#${j + 1}`),
        ctxSelect(st),
        h('div', { class: 'ops' },
          h('button', { type: 'button', class: 'mini', title: 'Stap omhoog', 'aria-label': 'Stap omhoog', onClick: () => { if (j > 0) { [sec.steps[j - 1], sec.steps[j]] = [sec.steps[j], sec.steps[j - 1]]; markDirty(); drawSteps(); } } }, '↑'),
          h('button', { type: 'button', class: 'mini', title: 'Stap omlaag', 'aria-label': 'Stap omlaag', onClick: () => { if (j < sec.steps.length - 1) { [sec.steps[j + 1], sec.steps[j]] = [sec.steps[j], sec.steps[j + 1]]; markDirty(); drawSteps(); } } }, '↓'),
          h('button', { type: 'button', class: 'mini danger', title: 'Stap verwijderen', 'aria-label': 'Stap verwijderen', onClick: () => { sec.steps.splice(j, 1); markDirty(); drawSteps(); } }, '✕'),
        ),
      ),
      bind(st, 'do', { label: `Stap ${j + 1}`, placeholder: 'Actie: bv. **Inhoud → Toevoegen**' }),
      h('div', { class: 'step-sub' },
        field('Te kopiëren waarde', bind(st, 'copy', { label: 'Te kopiëren', placeholder: 'tekst of URL', class: 'mono-input' })),
        field('Detail / verwacht resultaat', bind(st, 'detail', { label: 'Detail', placeholder: 'optioneel verwacht resultaat' })),
      ),
      doc.browser ? h('div', { class: 'actwrap' }, actionsStrip(doc, {
        obj: st, key: 'actions', ctx: st.ctx || doc.contexts[0]?.id || '', onChange: markDirty,
        next: () => {
          if (!sec.steps[j + 1]) sec.steps.push({ ...newStep('Opgenomen stap'), ctx: st.ctx });
          markDirty(); drawSteps();
          const n = sec.steps[j + 1];
          startRecording(doc, { obj: n, key: 'actions', ctx: n.ctx || doc.contexts[0]?.id || '', onChange: markDirty });
        },
      })) : null)),
  );
  drawSteps();
  const addStepBtn = h('button', { type: 'button', class: 'btn small', onClick: () => { sec.steps.push(newStep()); markDirty(); drawSteps(); stepsEl.querySelectorAll('.steprow input[aria-label^="Stap "]').item(sec.steps.length - 1)?.focus(); } }, '+ Stap');
  const delSecBtn = h('button', { type: 'button', class: 'btn small danger', onClick: async () => {
    if (doc.sections.length === 1) return toast('Een leidraad heeft minstens één sectie', 'bad');
    if (!(await ask(`Sectie "${sec.title}" verwijderen?`, { ok: 'Verwijderen', danger: true }))) return;
    doc.sections.splice(i, 1); editorState.selected = Math.max(0, i - 1); markDirty(); drawEditor();
  } }, 'Sectie verwijderen');
  const say = h('textarea', { rows: 4, value: sec.say.join('\n'), 'aria-label': 'Zeggen' });
  say.addEventListener('input', () => { sec.say = lines(say.value); markDirty(); });
  const fb = h('textarea', { rows: 4, value: sec.fallback.join('\n'), 'aria-label': 'Fallback' });
  fb.addEventListener('input', () => { sec.fallback = lines(fb.value); markDirty(); });
  const minutes = bind(sec, 'minutes', { type: 'number', min: 0, max: 600, label: 'Duur' }, (v) => (v === '' ? 0 : Number(v)));
  return h('div', { class: 'card panel' },
    h('div', { class: 'grid2' },
      field('Titel', bind(sec, 'title', { label: 'Sectietitel', onInput: () => { sec.id = uniqueId(slugify(sec.title, 'sectie'), new Set(doc.sections.filter((s) => s !== sec).map((s) => s.id))); } })),
      field('Duur (minuten)', minutes, '0 = checklist zonder timer'),
    ),
    field('Doel (wat het publiek wil zien)', bind(sec, 'goal', { label: 'Doel' })),
    field('Notitie', bind(sec, 'note', { label: 'Notitie' })),
    h('div', { class: 'eyebrow' }, 'Stappen · opmaak: **vet**, *cursief*, `kopieerbaar`'),
    stepsEl,
    h('div', { class: 'panel-foot' }, addStepBtn, delSecBtn),
    h('div', { class: 'grid2' },
      field('Zeggen (één punt per regel)', say),
      field('Fallback / valkuilen (één per regel)', fb),
    ),
  );
}

// ---------- Read view (second screen, follows the overlay) ----------
const checkKey = (id) => `leidraad-checks:${id}`;
const loadChecks = (id) => { try { return JSON.parse(localStorage.getItem(checkKey(id)) ?? '{}'); } catch { return {}; } };
const storeChecks = (id, v) => { try { localStorage.setItem(checkKey(id), JSON.stringify(v)); } catch { /* storage unavailable */ } };

async function renderReadView(id) {
  const doc = normalize(await api.load(id));
  const checks = loadChecks(id);
  const ctx = (cid) => doc.contexts.find((c) => c.id === cid);
  const t = totals(doc);
  page(
    h('div', { class: 'top' },
      h('a', { href: '#', class: 'back' }, '← Leidraden'),
      h('h1', {}, doc.title),
      h('button', { type: 'button', class: 'btn', onClick: async () => {
        if (await ask('Alle vinkjes van deze leidraad wissen?', { ok: 'Wissen', danger: true })) { storeChecks(id, {}); renderReadView(id); }
      } }, 'Vinkjes wissen'),
      h('button', { type: 'button', class: 'btn', onClick: () => go(`#edit/${id}`) }, 'Bewerken'),
      h('button', { type: 'button', class: 'btn go', onClick: () => start(id, 'live') }, 'Start live'),
    ),
    h('div', { class: 'detail' }, `${t.sections} secties · ${t.steps} stappen · ${t.minutes} min. Tijdens een run volgt deze pagina de overlay.`),
    doc.contexts.length ? h('div', { class: 'tags' }, doc.contexts.map((c) => h('span', { class: 'ctxb', style: { color: c.color } }, `${c.id} ${c.label}`))) : null,
    doc.sections.map((s, si) => {
      const isLiveSec = live.leidraadId === id && live.sectionIndex === si;
      return h('section', { class: `card sec ${isLiveSec ? 'live' : ''}`, id: `sec-${s.id}` },
        h('div', { class: 'top' },
          h('h2', {}, s.title),
          isLiveSec ? h('span', { class: 'live-pill' }, 'Live actief') : null,
          h('span', { class: 'detail', style: { marginLeft: 'auto' } }, s.minutes ? `${s.minutes} min` : 'checklist'),
        ),
      s.goal ? h('div', { class: 'goal' }, h('strong', {}, 'Doel: '), s.goal) : null,
      s.note ? h('div', { class: 'detail' }, inline(s.note, copyChip)) : null,
      h('ol', { class: 'chk' }, s.steps.map((st, j) => {
        const key = `${s.id}:${j}`;
        const c = ctx(st.ctx);
        const isNow = live.leidraadId === id && live.sectionIndex === si && live.stepIndex === j;
        const li = h('li', { class: `${checks[key] ? 'done' : ''} ${isNow ? 'now' : ''}` });
        const box = h('input', { type: 'checkbox', checked: !!checks[key], 'aria-label': `Stap ${j + 1} gedaan` });
        box.addEventListener('change', () => { if (box.checked) checks[key] = 1; else delete checks[key]; storeChecks(id, checks); li.classList.toggle('done', box.checked); });
        li.append(
          box,
          h('span', { class: `ctxb ${c ? '' : 'none'}`, style: c ? { color: c.color } : {} }, c ? c.id : '·'),
          h('div', {}, h('span', { class: 'what' }, inline(st.do, copyChip)),
            st.copy ? h('span', { class: 'sub' }, h('button', { type: 'button', class: 'chip', onClick: (e) => copyChip(st.copy, e.currentTarget) }, st.copy)) : null,
            st.detail ? h('span', { class: 'sub' }, inline(st.detail, copyChip)) : null),
        );
        return li;
      })),
      s.say.length ? h('div', { class: 'box say' }, h('h3', {}, 'Zeggen'), h('ul', {}, s.say.map((x) => h('li', {}, inline(x, copyChip))))) : null,
      s.fallback.length ? h('div', { class: 'box fb' }, h('h3', {}, 'Fallback'), h('ul', {}, s.fallback.map((x) => h('li', {}, inline(x, copyChip))))) : null,
    ); }),
  );
}

// ---------- Runs ----------
async function renderRuns(id) {
  const doc = normalize(await api.load(id));
  const runs = (await api.listRuns(id)).filter((r) => !r._error).reverse();
  page(
    h('div', { class: 'top' },
      h('a', { href: '#', class: 'back' }, '← Leidraden'),
      h('h1', {}, `Runs · ${doc.title}`),
      h('button', { type: 'button', class: 'btn', onClick: () => start(id, 'rehearsal') }, 'Nieuwe repetitie'),
    ),
    runs.length ? h('div', { class: 'card' }, h('table', { class: 'plain' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Wanneer'), h('th', {}, 'Soort'), h('th', {}, 'Gepland'), h('th', {}, 'Werkelijk'), h('th', {}, 'Verschil'), h('th', {}, ''))),
      h('tbody', {}, runs.map((r) => {
        const s = summarizeRun(r);
        return h('tr', {},
          h('td', {}, h('a', { href: `#run/${id}/${encodeURIComponent(r._file)}` }, new Date(r.startedAt).toLocaleString('nl-BE', { dateStyle: 'medium', timeStyle: 'short' }))),
          h('td', {}, r.mode === 'live' ? 'Live' : 'Repetitie', r.complete ? '' : r.resume ? ' · onderbroken ' : ' · gestopt',
            r.resume ? h('button', { type: 'button', class: 'btn small', onClick: () => start(id, r.mode, r._file) }, 'Verder') : null),
          h('td', { class: 'mono' }, formatSeconds(s.plannedSec)),
          h('td', { class: 'mono' }, formatSeconds(s.actualSec)),
          h('td', { class: `mono ${s.delta > 0 ? 'over' : 'under'}` }, formatDelta(s.delta)),
          h('td', {}, h('button', { type: 'button', class: 'btn small danger', onClick: async () => {
            if (!(await ask('Deze run verwijderen?', { ok: 'Verwijderen', danger: true }))) return;
            await api.deleteRun(id, r._file).catch(fail); renderRuns(id);
          } }, 'Verwijderen')));
      })))) : h('div', { class: 'card empty' }, 'Nog geen runs. Start een repetitie om tijden te meten.'),
  );
}

async function renderSummary(id, file) {
  const run = (await api.listRuns(id)).find((r) => r._file === file);
  if (!run) { toast('Run niet gevonden', 'bad'); return go(`#runs/${id}`); }
  const sum = summarizeRun(run);
  const stepsDone = sum.sections.reduce((a, s) => a + (s.stepsDone ?? 0), 0);
  const stepsTotal = sum.sections.reduce((a, s) => a + (s.stepsTotal ?? 0), 0);
  const scale = Math.max(60, ...sum.sections.map((s) => Math.max(s.plannedSec, s.actualSec)));
  const pct = (sec) => `${(sec / scale) * 100}%`;
  const marks = run.marks ?? [];
  const sectionTitle = (sid) => run.sections.find((s) => s.id === sid)?.title ?? sid;
  const saveMarks = h('button', { type: 'button', class: 'btn primary', disabled: true, onClick: async () => {
    const clean = { ...run }; delete clean._file;
    await api.saveRun(id, clean, file).then(() => { toast('Notities bewaard'); saveMarks.disabled = true; }).catch(fail);
  } }, 'Notities bewaren');
  page(
    h('div', { class: 'top' },
      h('a', { href: `#runs/${id}`, class: 'back' }, '← Runs'),
      h('h1', {}, `${run.mode === 'live' ? 'Live' : 'Repetitie'} ${new Date(run.startedAt).toLocaleDateString('nl-BE', { day: 'numeric', month: 'long' })} · ${run.title}`),
      h('button', { type: 'button', class: 'btn', onClick: () => go(`#edit/${id}`) }, 'Leidraad bewerken'),
    ),
    run.complete ? null : run.resume
      ? h('div', { class: 'warn-text' }, 'Deze run is onderbroken. ', h('button', { type: 'button', class: 'btn small', onClick: () => start(id, run.mode, file) }, 'Verder waar je was'))
      : h('div', { class: 'warn-text' }, 'Deze run is vroegtijdig gestopt.'),
    h('div', { class: 'stats' },
      h('div', { class: 'card stat' }, h('div', { class: 'k' }, 'Gepland'), h('div', { class: 'v' }, formatSeconds(sum.plannedSec))),
      h('div', { class: 'card stat' }, h('div', { class: 'k' }, 'Werkelijk'), h('div', { class: `v ${sum.delta > 0 ? 'over' : ''}` }, formatSeconds(sum.actualSec))),
      h('div', { class: 'card stat' }, h('div', { class: 'k' }, 'Verschil (getimede secties)'), h('div', { class: `v ${sum.delta > 0 ? 'over' : 'under'}` }, formatDelta(sum.delta))),
      h('div', { class: 'card stat' }, h('div', { class: 'k' }, 'Stappen'), h('div', { class: 'v' }, `${stepsDone} / ${stepsTotal}`)),
    ),
    h('div', { class: 'card panel' },
      h('div', { class: 'legend' }, h('span', { class: 'eyebrow' }, 'Tijd per sectie'), h('span', {}, '┄ gepland'), h('span', {}, '■ werkelijk'), h('span', { class: 'warn-text' }, '■ over tijd')),
      h('div', { class: 'bars' }, sum.sections.map((s) => [
        h('span', {}, s.title, s.skipped ? h('span', { class: 'detail' }, ' (niet gedaan)') : null),
        h('div', { class: 'barwrap', role: 'img', 'aria-label': `${s.title}: gepland ${formatSeconds(s.plannedSec)}, werkelijk ${formatSeconds(s.actualSec)}` },
          h('div', { class: `actual ${s.plannedSec && s.delta > 0 ? 'over' : ''}`, style: { width: pct(s.actualSec) } }),
          s.plannedSec ? h('div', { class: 'planned', style: { width: pct(s.plannedSec) } }) : null),
        h('span', { class: `delta ${s.delta > 0 ? 'over' : s.delta < 0 ? 'under' : ''}` }, s.plannedSec ? formatDelta(s.delta) : formatSeconds(s.actualSec)),
      ])),
    ),
    h('div', { class: 'card panel' },
      h('div', { class: 'eyebrow' }, 'Gemarkeerde momenten (⌃⌥M tijdens de run)'),
      marks.length ? h('div', { class: 'marks' }, marks.map((m) => {
        const input = h('input', { type: 'text', value: m.text ?? '', placeholder: `${sectionTitle(m.sectionId)} · stap ${m.stepIndex + 1}: wat gebeurde er?`, 'aria-label': 'Notitie bij moment' });
        input.addEventListener('input', () => { m.text = input.value; saveMarks.disabled = false; });
        return h('div', { class: 'mark' }, h('span', { class: 'mono' }, formatSeconds(m.at)), input);
      })) : h('div', { class: 'detail' }, 'Geen momenten gemarkeerd.'),
      marks.length ? h('div', {}, saveMarks) : null,
    ),
  );
}

// ---------- Settings (dialog; stored by Rust in the app config dir) ----------
const SHORTCUTS = [
  ['⌃⌥ →', 'Volgende stap (op het einde van een sectie: volgende sectie starten)'],
  ['⌃⌥ ←', 'Vorige stap'],
  ['⌃⌥ ↵', 'Sectie afronden / volgende sectie starten'],
  ['⌃⌥ C', 'Waarde van de huidige stap kopiëren'],
  ['⌃⌥ N', 'Notities (zeggen, fallback, doel) tonen of verbergen'],
  ['⌃⌥ Space', 'Pauze / verder'],
  ['⌃⌥ M', 'Moment markeren (notitie achteraf in de nabespreking)'],
  ['⌃⌥ H', 'Overlay verbergen of tonen'],
  ['⌃⌥ = / ⌃⌥ −', 'Tekst in de overlay groter / kleiner'],
];

async function openSettings() {
  if (document.querySelector('dialog.settings')) return;
  const s = await api.getSettings().catch(() => ({}));
  const libPath = await api.libraryPath().catch(() => '');
  const theme = h('select', { 'aria-label': 'Weergave' },
    [['system', 'Systeem'], ['light', 'Licht'], ['dark', 'Donker']].map(([v, l]) => h('option', { value: v }, l)));
  theme.value = s.theme ?? 'system';
  const dir = h('input', { type: 'text', value: s.libraryDir ?? '', placeholder: '~/Leidraden (standaard)', 'aria-label': 'Map', spellcheck: 'false', class: 'mono-input' });
  const num = (key, max, ph, label) => h('input', { type: 'number', min: 0, max, step: key === 'pace' ? 100 : 5, value: s[key] ?? '', placeholder: ph, 'aria-label': label });
  const pace = num('pace', 3000, '800', 'Pauze tussen acties');
  const typing = num('typing', 500, '35', 'Typsnelheid');
  const save = async () => {
    const next = { theme: theme.value };
    if (dir.value.trim()) next.libraryDir = dir.value.trim();
    if (pace.value !== '') next.pace = Number(pace.value);
    if (typing.value !== '') next.typing = Number(typing.value);
    try {
      await api.saveSettings(next);
      close();
      toast('Instellingen bewaard');
      if ((next.libraryDir ?? '') !== (s.libraryDir ?? '')) route();
    } catch (e) { fail(e); }
  };
  const close = () => { dlg.close(); dlg.remove(); };
  const dlg = h('dialog', { class: 'dlg settings', 'aria-label': 'Instellingen' },
    h('div', { class: 'top' }, h('h2', {}, 'Instellingen')),
    h('div', { class: 'eyebrow' }, 'Weergave'),
    field('Thema', theme, 'Geldt voor het beheervenster; de overlay blijft donker.'),
    h('div', { class: 'eyebrow' }, 'Map'),
    field('Map met leidraden', h('div', { class: 'pathrow' }, dir,
      h('button', { type: 'button', class: 'btn', onClick: async () => { const p = await api.pickLibraryDir().catch(fail); if (p) dir.value = p; } }, 'Kiezen…')),
      'Leeg = ~/Leidraden. Bestaande bestanden worden niet verplaatst.'),
    h('div', {}, h('span', { class: 'detail' }, 'Nu: '), h('code', {}, libPath), ' ',
      h('button', { type: 'button', class: 'btn-link', onClick: () => api.openLibrary().catch(fail) }, 'Tonen in Finder')),
    h('div', { class: 'eyebrow' }, 'Autopilot (standaard; een leidraad kan dit zelf overschrijven)'),
    h('div', { class: 'grid2' },
      field('Pauze tussen acties (ms)', pace, '0 = zo snel mogelijk, zonder cursor'),
      field('Typsnelheid (ms per teken)', typing)),
    h('div', { class: 'eyebrow' }, 'Sneltoetsen tijdens een run'),
    h('table', { class: 'plain' }, h('tbody', {}, SHORTCUTS.map(([k, v]) => h('tr', {}, h('td', {}, h('span', { class: 'kbd' }, k)), h('td', {}, v))))),
    h('div', { class: 'detail' }, 'Werken overal zolang een run loopt, ook zonder focus op de overlay. De overlay is onzichtbaar bij schermdelen; test dat één keer met je eigen vergadertool.'),
    h('div', { class: 'dlg-actions' },
      h('button', { type: 'button', class: 'btn', onClick: close }, 'Annuleren'),
      h('button', { type: 'button', class: 'btn primary', onClick: save }, 'Bewaren')),
  );
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  document.body.append(dlg);
  dlg.showModal();
}

// ---------- Boot ----------
api.listen('run-progress', (p) => {
  Object.assign(live, p);
  if (location.hash === `#view/${p.leidraadId}`) {
    const y = view.scrollTop;
    renderReadView(p.leidraadId).then(() => { view.scrollTop = y; document.querySelector('.chk li.now')?.scrollIntoView({ block: 'center', behavior: 'smooth' }); });
  }
});
api.listen('run-finished', ({ leidraadId, file }) => {
  live.leidraadId = null;
  if (file) go(`#run/${leidraadId}/${encodeURIComponent(file)}`);
  else route();
});
window.addEventListener('hashchange', route);
// Files may change outside the app (an editor, git, an agent): redraw the list when it differs.
window.addEventListener('focus', async () => {
  if (location.hash && location.hash !== '#') return;
  const items = await api.list().catch(() => null);
  if (items && JSON.stringify(items) !== listSig) renderList();
});
document.addEventListener('click', (e) => {
  document.querySelectorAll('details.more[open]').forEach((d) => { if (!d.contains(e.target)) d.open = false; });
});
document.addEventListener('keydown', (e) => {
  if (e.metaKey && e.key === ',') { e.preventDefault(); openSettings(); }
  if (e.key === 'Escape') document.querySelectorAll('details.more[open]').forEach((d) => { d.open = false; });
});
route();
