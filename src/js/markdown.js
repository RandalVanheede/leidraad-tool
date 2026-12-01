// Markdown → leidraad/v1. Pure module (UI + Node tests).
//
// Conventions it understands (the format of a hand-written demo script):
//   # Title                         → leidraad title
//   ## Section (10') – venster A    → section; "(10')" or "(10 min)" = minutes; "venster A" = default context
//   ### Sub                         → own section "Section · Sub" (parent without steps is dropped)
//   - [ ] item / - [x] item         → step
//   | # | Klik | Typ / kies |       → each row a step: first non-number column = do, rest = detail
//   **Zeggen**: + bullet list       → say
//   **Valkuil**/**Fallback**/**Let op …**: text  → fallback
//   **… wil zien**/**Doel**: text   → goal
//   **Tonen**: text                 → step
//   > quote                         → section note
// Contexts are the letters seen in "Venster X" / "venster X".

import { SCHEMA, slugify, uniqueId, DEFAULT_COLORS } from './schema.js';

const MINUTES_RE = /\((\d+(?:[.,]\d+)?)\s*(?:'|’|min\b|minuten\b)/i;
const CTX_RE = /\bvenster\s+\**([A-Z])\b/i;

function cleanTitle(raw) {
  return raw
    .replace(MINUTES_RE, '')
    .replace(/\s+[–—-]\s+venster\b.*$/i, '')
    .replace(/\s+[–—-]\s*$/, '')
    .replace(/^\d+\.\s+/, '')
    .replace(/[()]/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function splitRow(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
}

function isSeparatorRow(cells) {
  return cells.every((c) => /^:?-{2,}:?$/.test(c));
}

export function markdownToLeidraad(md, { takenIds = new Set() } = {}) {
  const lines = String(md).replace(/\r\n?/g, '\n').split('\n');
  let title = '';
  const sections = [];
  const contexts = new Set();
  let parent = null; // current ## heading {title, minutes, ctx}
  let cur = null; // current section being filled
  let mode = null; // 'say' while reading a "Zeggen" list
  let table = null; // {header: [...]} while inside a table

  const ctxOf = (text, fallback) => {
    const m = CTX_RE.exec(text);
    if (m) { contexts.add(m[1].toUpperCase()); return m[1].toUpperCase(); }
    return fallback || '';
  };
  const firstCode = (text) => (/`([^`]+)`/.exec(text) || [])[1] || '';
  const open = (rawTitle, heading) => {
    const minutesMatch = MINUTES_RE.exec(rawTitle) || (heading && heading.minutesRaw ? [null, heading.minutesRaw] : null);
    cur = {
      title: cleanTitle(rawTitle),
      minutes: minutesMatch ? Math.round(parseFloat(String(minutesMatch[1]).replace(',', '.'))) : 0,
      ctx: ctxOf(rawTitle, heading?.ctx),
      goal: '', note: '', steps: [], say: [], fallback: [],
    };
    sections.push(cur);
    mode = null;
    table = null;
  };
  const addStep = (text, detail = '') => {
    if (!cur) open('Algemeen');
    const t = text.trim();
    if (!t) return;
    const ctx = ctxOf(t, cur.ctx);
    cur.steps.push({ do: t, ctx, copy: firstCode(detail), detail: detail.trim() });
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();

    if (/^#\s+/.test(trimmed) && !/^##/.test(trimmed)) { title = trimmed.replace(/^#\s+/, '').trim(); continue; }
    if (/^##\s+/.test(trimmed) && !/^###/.test(trimmed)) {
      const raw = trimmed.replace(/^##\s+/, '');
      const m = MINUTES_RE.exec(raw);
      parent = { title: cleanTitle(raw), minutesRaw: m ? m[1] : null, ctx: ctxOf(raw, '') };
      open(raw);
      continue;
    }
    if (/^###\s+/.test(trimmed)) {
      const raw = trimmed.replace(/^###\s+/, '');
      const name = parent ? `${parent.title} · ${cleanTitle(raw)}` : cleanTitle(raw);
      open(name, parent ? { ctx: parent.ctx } : null);
      if (MINUTES_RE.test(raw)) cur.minutes = Math.round(parseFloat(MINUTES_RE.exec(raw)[1].replace(',', '.')));
      continue;
    }
    if (trimmed === '' ) { table = null; if (mode === 'say-wait') continue; mode = mode === 'say' ? null : mode; continue; }
    if (/^-{3,}$/.test(trimmed)) { mode = null; table = null; continue; }

    if (trimmed.startsWith('|')) {
      const cells = splitRow(trimmed);
      if (isSeparatorRow(cells)) continue;
      if (!table) { table = { header: cells }; continue; }
      const body = /^\d+$/.test(cells[0]) ? cells.slice(1) : cells;
      const [doText = '', ...rest] = body;
      addStep(doText, rest.filter(Boolean).join(' · '));
      continue;
    }
    table = null;

    if (trimmed.startsWith('>')) {
      if (!cur) open('Algemeen');
      const q = trimmed.replace(/^>\s?/, '');
      cur.note = cur.note ? `${cur.note} ${q}` : q;
      continue;
    }

    const label = /^\*\*([^*]+)\*\*\s*:?\s*(.*)$/.exec(trimmed);
    if (label) {
      const name = label[1].replace(/:$/, '').trim().toLowerCase();
      const rest = label[2].replace(/^:\s*/, '').trim();
      if (!cur) open('Algemeen');
      if (name.startsWith('zeggen')) { mode = 'say-wait'; if (rest) cur.say.push(rest); continue; }
      if (/^(valkuil|fallback|let op|machinenaam)/.test(name)) { cur.fallback.push(rest || label[1]); mode = null; continue; }
      if (/wil zien$|^doel$/.test(name)) { cur.goal = rest; mode = null; continue; }
      if (name === 'tonen') { addStep(rest); mode = null; continue; }
    }

    const check = /^[-*]\s+\[[ xX]\]\s+(.*)$/.exec(trimmed);
    if (check) { addStep(check[1]); continue; }

    const bullet = /^[-*]\s+(.*)$/.exec(trimmed);
    if (bullet) {
      if (mode === 'say-wait' || mode === 'say') { mode = 'say'; cur.say.push(bullet[1].trim()); continue; }
      addStep(bullet[1]);
      continue;
    }
    // Plain paragraph text: keep it as a note on the section.
    if (cur && !/^\*\*/.test(trimmed)) cur.note = cur.note ? `${cur.note} ${trimmed}` : trimmed;
  }

  // Drop sections that only hold a heading (e.g. a parent of ### subsections).
  const kept = sections.filter((s) => s.steps.length || s.say.length || s.fallback.length || s.goal);
  const sectionIds = new Set();
  const ctxList = [...contexts].sort();
  return {
    schema: SCHEMA,
    id: uniqueId(slugify(title || 'geimporteerde-leidraad'), new Set(takenIds)),
    title: title || 'Geïmporteerde leidraad',
    description: '',
    tags: ['import'],
    contexts: ctxList.map((id, i) => ({ id, label: `Venster ${id}`, color: DEFAULT_COLORS[i % DEFAULT_COLORS.length] })),
    sections: kept.map((s) => ({
      id: uniqueId(slugify(s.title, 'sectie'), sectionIds),
      title: s.title,
      minutes: s.minutes,
      goal: s.goal,
      note: s.note,
      steps: s.steps.map((st) => ({ do: st.do, ctx: st.ctx, copy: st.copy, detail: st.detail })),
      say: s.say,
      fallback: s.fallback,
    })),
  };
}
