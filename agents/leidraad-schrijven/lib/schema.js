// Leidraad data model (schema "leidraad/v1"): validation, normalisation, helpers.
// Pure module: used by the UI and by the Node tests.

import { actionError, browserError } from './actions.js';

export const SCHEMA = 'leidraad/v1';
export const RUN_SCHEMA = 'leidraad-run/v1';

const ID_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;
const CTX_RE = /^[A-Za-z0-9]{1,3}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export const DEFAULT_COLORS = ['#7aa2ff', '#c3a1f0', '#9aa3b5', '#7fd3a8', '#f0b35c', '#ff9d93'];

export function slugify(text, fallback = 'item') {
  const slug = String(text ?? '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 60).replace(/-+$/, '');
  return slug || fallback;
}

export function uniqueId(base, taken) {
  let id = base, n = 2;
  while (taken.has(id)) id = `${base}-${n++}`;
  taken.add(id);
  return id;
}

// Copy values end up in terminals and forms: drop control, zero-width and bidi
// characters (incl. newlines) so a pasted value never runs or hides text.
export function sanitizeCopy(text) {
  return String(text ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim();
}

export function isValidId(id) {
  return typeof id === 'string' && ID_RE.test(id);
}

export function newLeidraad(title = 'Nieuwe leidraad', takenIds = new Set()) {
  return {
    schema: SCHEMA,
    id: uniqueId(slugify(title, 'leidraad'), new Set(takenIds)),
    title,
    description: '',
    tags: [],
    contexts: [],
    sections: [newSection('Sectie 1')],
  };
}

export function newSection(title = 'Nieuwe sectie', minutes = 10) {
  return { id: slugify(title, 'sectie'), title, minutes, goal: '', note: '', steps: [newStep()], say: [], fallback: [] };
}

export function newStep(text = '') {
  return { do: text, ctx: '', copy: '', detail: '' };
}

const str = (v) => (typeof v === 'string' ? v : '');
const strList = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim() !== '') : []);

// Fill optional fields, fix section ids, drop unknown keys. Assumes validate() passed.
export function normalize(doc) {
  const sectionIds = new Set();
  return {
    schema: SCHEMA,
    id: doc.id,
    title: doc.title.trim(),
    description: str(doc.description),
    tags: strList(doc.tags),
    ...(doc.browser ? { browser: doc.browser } : {}),
    contexts: (doc.contexts ?? []).map((c, i) => ({
      id: c.id,
      label: str(c.label) || `Context ${c.id}`,
      color: COLOR_RE.test(c.color ?? '') ? c.color : DEFAULT_COLORS[i % DEFAULT_COLORS.length],
      ...(c.setup?.length ? { setup: c.setup } : {}),
    })),
    sections: doc.sections.map((s) => ({
      id: uniqueId(isValidId(s.id) ? s.id : slugify(s.title, 'sectie'), sectionIds),
      title: s.title.trim(),
      minutes: typeof s.minutes === 'number' && s.minutes > 0 ? s.minutes : 0,
      goal: str(s.goal),
      note: str(s.note),
      steps: (s.steps ?? []).map((st) => ({
        do: st.do, ctx: str(st.ctx), copy: sanitizeCopy(st.copy), detail: str(st.detail),
        ...(st.actions?.length ? { actions: st.actions } : {}),
        ...(st.auto === false ? { auto: false } : {}),
      })),
      say: strList(s.say),
      fallback: strList(s.fallback),
    })),
  };
}

// Returns a list of human-readable problems (Dutch); empty list = valid.
export function validate(doc) {
  const errors = [];
  const err = (path, msg) => errors.push(`${path}: ${msg}`);
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return ['root: moet een JSON-object zijn'];
  if (doc.schema !== undefined && doc.schema !== SCHEMA) err('schema', `verwacht "${SCHEMA}"`);
  if (!isValidId(doc.id)) err('id', 'kleine letters, cijfers en koppeltekens (max. 80 tekens)');
  if (typeof doc.title !== 'string' || !doc.title.trim()) err('title', 'verplicht');
  if (doc.description !== undefined && typeof doc.description !== 'string') err('description', 'moet tekst zijn');
  if (doc.tags !== undefined && !(Array.isArray(doc.tags) && doc.tags.every((t) => typeof t === 'string'))) err('tags', 'moet een lijst met tekst zijn');

  const baseUrl = doc.browser?.baseUrl;
  if (doc.browser !== undefined) { const e = browserError(doc.browser); if (e) err('browser', e); }
  const checkActions = (path, list) => {
    if (list === undefined) return;
    if (!Array.isArray(list)) return err(path, 'moet een lijst met acties zijn');
    if (list.length && doc.browser === undefined) err(path, 'acties vragen een browser-blok met baseUrl');
    list.forEach((a, k) => { const e = actionError(a, baseUrl); if (e) err(`${path}[${k}]`, e); });
  };

  const ctxIds = new Set();
  if (doc.contexts !== undefined) {
    if (!Array.isArray(doc.contexts)) err('contexts', 'moet een lijst zijn');
    else doc.contexts.forEach((c, i) => {
      if (!c || typeof c !== 'object') return err(`contexts[${i}]`, 'moet een object zijn');
      if (!CTX_RE.test(c.id ?? '')) err(`contexts[${i}].id`, '1 tot 3 letters of cijfers');
      else if (ctxIds.has(c.id)) err(`contexts[${i}].id`, `"${c.id}" komt dubbel voor`);
      else ctxIds.add(c.id);
      if (c.label !== undefined && typeof c.label !== 'string') err(`contexts[${i}].label`, 'moet tekst zijn');
      if (c.color !== undefined && !COLOR_RE.test(c.color)) err(`contexts[${i}].color`, 'hex-kleur zoals #7aa2ff');
      checkActions(`contexts[${i}].setup`, c.setup);
    });
  }

  if (!Array.isArray(doc.sections) || doc.sections.length === 0) {
    err('sections', 'minstens één sectie');
    return errors;
  }
  doc.sections.forEach((s, i) => {
    const p = `sections[${i}]`;
    if (!s || typeof s !== 'object') return err(p, 'moet een object zijn');
    if (typeof s.title !== 'string' || !s.title.trim()) err(`${p}.title`, 'verplicht');
    if (s.id !== undefined && !isValidId(s.id)) err(`${p}.id`, 'kleine letters, cijfers en koppeltekens');
    if (s.minutes !== undefined && !(typeof s.minutes === 'number' && s.minutes >= 0 && s.minutes <= 600)) err(`${p}.minutes`, 'getal van 0 tot 600 (0 = geen timer)');
    for (const k of ['goal', 'note']) if (s[k] !== undefined && typeof s[k] !== 'string') err(`${p}.${k}`, 'moet tekst zijn');
    for (const k of ['say', 'fallback']) if (s[k] !== undefined && !(Array.isArray(s[k]) && s[k].every((x) => typeof x === 'string'))) err(`${p}.${k}`, 'moet een lijst met tekst zijn');
    if (s.steps !== undefined && !Array.isArray(s.steps)) return err(`${p}.steps`, 'moet een lijst zijn');
    (s.steps ?? []).forEach((st, j) => {
      const q = `${p}.steps[${j}]`;
      if (!st || typeof st !== 'object') return err(q, 'moet een object zijn');
      if (typeof st.do !== 'string' || !st.do.trim()) err(`${q}.do`, 'verplicht');
      for (const k of ['ctx', 'copy', 'detail']) if (st[k] !== undefined && typeof st[k] !== 'string') err(`${q}.${k}`, 'moet tekst zijn');
      if (st.ctx && !ctxIds.has(st.ctx)) err(`${q}.ctx`, `context "${st.ctx}" bestaat niet in contexts`);
      checkActions(`${q}.actions`, st.actions);
      if (st.auto !== undefined && typeof st.auto !== 'boolean') err(`${q}.auto`, 'true of false');
    });
  });
  return errors;
}

export function totals(doc) {
  const minutes = doc.sections.reduce((a, s) => a + (s.minutes || 0), 0);
  const steps = doc.sections.reduce((a, s) => a + s.steps.length, 0);
  return { minutes, steps, sections: doc.sections.length };
}

// Inline markup used in step texts: **bold**, *italic*, `copyable`.
// Returns tokens so the UI can build DOM nodes without innerHTML.
export function inlineTokens(text) {
  const tokens = [];
  const re = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*/g;
  let last = 0, m;
  const s = String(text ?? '');
  while ((m = re.exec(s))) {
    if (m.index > last) tokens.push({ t: 'text', v: s.slice(last, m.index) });
    if (m[1] !== undefined) tokens.push({ t: 'code', v: m[1] });
    else if (m[2] !== undefined) tokens.push({ t: 'bold', v: m[2] });
    else tokens.push({ t: 'em', v: m[3] });
    last = re.lastIndex;
  }
  if (last < s.length) tokens.push({ t: 'text', v: s.slice(last) });
  return tokens;
}

export function plainText(text) {
  return inlineTokens(text).map((t) => t.v).join('');
}

export function formatSeconds(sec) {
  const neg = sec < 0;
  const s = Math.abs(Math.round(sec));
  return `${neg ? '−' : ''}${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function formatDelta(sec) {
  const s = Math.round(sec);
  if (s === 0) return '0:00';
  return (s > 0 ? '+' : '') + formatSeconds(s);
}

// Summarise a run: totals and per-section delta (seconds, + = over budget).
export function summarizeRun(run) {
  const sections = run.sections.map((s) => ({
    ...s,
    delta: s.plannedSec > 0 ? s.actualSec - s.plannedSec : 0,
  }));
  const plannedSec = sections.reduce((a, s) => a + s.plannedSec, 0);
  const actualSec = sections.reduce((a, s) => a + s.actualSec, 0);
  const timedActual = sections.filter((s) => s.plannedSec > 0).reduce((a, s) => a + s.actualSec, 0);
  return { sections, plannedSec, actualSec, delta: timedActual - plannedSec };
}
