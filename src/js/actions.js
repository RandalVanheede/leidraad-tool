// Autopilot actions: browser steps a leidraad can run with Playwright.
// Shared by the editor (validation) and autopilot/runner.mjs, which is the trust
// boundary: it re-checks every action, URL and upload path before running it.

export const VERBS = ['goto', 'click', 'hover', 'fill', 'check', 'select', 'upload', 'press', 'scroll', 'open', 'waitFor', 'waitUrl', 'pause'];
const TARGET_VERBS = new Set(['click', 'hover', 'fill', 'check', 'select', 'upload', 'scroll', 'open', 'waitFor']);

export const verbOf = (a) => VERBS.find((v) => a && Object.hasOwn(a, v));

function targetError(t) {
  if (typeof t === 'string') return t.trim() ? '' : 'lege selector';
  if (!t || typeof t !== 'object' || Array.isArray(t)) return 'selector (tekst) of { label | role+name | text | css }';
  const kinds = ['css', 'label', 'role', 'text'].filter((k) => t[k] !== undefined);
  if (kinds.length !== 1) return 'precies één van css, label, role, text';
  if (typeof t[kinds[0]] !== 'string' || !t[kinds[0]]) return `${kinds[0]} moet tekst zijn`;
  if (t.role && !/^[a-z]+$/.test(t.role)) return 'role zoals "button" of "link"';
  if (t.name !== undefined && typeof t.name !== 'string') return 'name moet tekst zijn';
  if (t.nth !== undefined && !(t.nth === 'first' || t.nth === 'last' || Number.isInteger(t.nth))) return 'nth: "first", "last" of een getal';
  return '';
}

// Upload files live in ~/Leidraden/assets: a relative path without "..".
export function safeAssetPath(p) {
  return typeof p === 'string' && /^\w[\w .\-/]*$/.test(p) && !p.split('/').includes('..');
}

// goto may only go to the demo host, its subdomains or other ports on it.
export function resolveUrl(target, baseUrl) {
  const base = new URL(baseUrl);
  const url = new URL(target, base);
  if (!/^https?:$/.test(url.protocol) || !(url.hostname === base.hostname || url.hostname.endsWith(`.${base.hostname}`))) {
    throw new Error(`${url.origin} valt buiten ${base.origin}`);
  }
  return url.href;
}

// Dutch error message, or '' when the action is fine.
export function actionError(a, baseUrl) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return 'moet een object zijn';
  const verbs = VERBS.filter((v) => Object.hasOwn(a, v));
  if (verbs.length !== 1) return `precies één actie: ${VERBS.join(', ')}`;
  const v = verbs[0];
  if (TARGET_VERBS.has(v)) { const e = targetError(a[v]); if (e) return `${v}: ${e}`; }
  for (const k of ['within', 'frame']) if (a[k] !== undefined && (typeof a[k] !== 'string' || !a[k])) return `${k}: CSS-selector`;
  if (v === 'goto') {
    if (typeof a.goto !== 'string' || !a.goto) return 'goto: pad of URL';
    if (!baseUrl) return 'goto: zet eerst browser.baseUrl';
    try { resolveUrl(a.goto, baseUrl); } catch (e) { return `goto: ${e.message}`; }
  }
  if (v === 'fill' && typeof a.text !== 'string') return 'fill: text ontbreekt';
  if (a.secret !== undefined && typeof a.secret !== 'boolean') return 'secret: true of false';
  if (v === 'select' && typeof a.value !== 'string') return 'select: value ontbreekt';
  if (v === 'upload' && !safeAssetPath(a.file)) return 'upload: file = pad binnen ~/Leidraden/assets, zonder ".."';
  if (v === 'press' && (typeof a.press !== 'string' || !a.press)) return 'press: toets zoals "Enter"';
  if (v === 'waitUrl' && (typeof a.waitUrl !== 'string' || !a.waitUrl)) return 'waitUrl: patroon zoals "**/layout"';
  if (v === 'pause' && !(Number.isInteger(a.pause) && a.pause >= 0 && a.pause <= 10000)) return 'pause: 0 tot 10000 ms';
  if (a.delay !== undefined && !(Number.isInteger(a.delay) && a.delay >= 0 && a.delay <= 500)) return 'delay: 0 tot 500 ms per teken';
  if (a.state !== undefined && !['visible', 'hidden', 'attached', 'detached'].includes(a.state)) return 'state: visible, hidden, attached of detached';
  return '';
}

export function browserError(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return 'moet een object zijn';
  try {
    if (!/^https?:$/.test(new URL(b.baseUrl).protocol)) throw new Error();
  } catch { return 'baseUrl: volledige http(s)-URL, bv. https://demo.ddev.site'; }
  if (b.pace !== undefined && !(Number.isInteger(b.pace) && b.pace >= 0 && b.pace <= 3000)) return 'pace: 0 tot 3000 ms tussen acties';
  if (b.typing !== undefined && !(Number.isInteger(b.typing) && b.typing >= 0 && b.typing <= 500)) return 'typing: 0 tot 500 ms per teken';
  return '';
}

// Converts an action from Playwright's recorder into a leidraad action (or null to skip).
// Recorder selectors are Playwright selector strings, iframes included, e.g.
// `internal:role=button[name="Opslaan"i]`; the runner accepts them as-is.
export function fromRecorded(a, baseUrl) {
  const sel = a.selector;
  switch (a.name) {
    case 'navigate': {
      let url = a.url;
      try {
        const u = new URL(url);
        if (u.origin === new URL(baseUrl).origin) url = u.pathname + u.search + u.hash;
      } catch { /* keep as recorded */ }
      return { goto: url };
    }
    case 'click': return { click: sel };
    case 'fill': return { fill: sel, text: a.text ?? '' };
    case 'check': return { check: sel };
    case 'uncheck': return { click: sel };
    case 'select': return { select: sel, value: a.options?.[0] ?? '' };
    case 'press': return { press: a.key };
    case 'setInputFiles': return { upload: sel, file: String(a.files?.[0] ?? '').split(/[\\/]/).pop() };
    default: return null; // openPage, closePage, assertions
  }
}

// `secret` fill actions without text: the app asks for these right before a run.
// `key` matches what Rust uses to fill them in: `setup/<ctx>/<i>` or `<section>/<step>/<i>`.
export function secretFields(doc) {
  const out = [];
  const scan = (actions, key, where) => (Array.isArray(actions) ? actions : []).forEach((a, i) => {
    if (a?.secret === true && !a.text) out.push({ key: `${key}/${i}`, where, target: a.fill });
  });
  (doc?.contexts ?? []).forEach((c) => scan(c.setup, `setup/${c.id}`, `inloggen ${c.id}${c.label ? ` (${c.label})` : ''}`));
  (doc?.sections ?? []).forEach((s, si) => (s.steps ?? []).forEach((st, ti) => scan(st.actions, `${si}/${ti}`, `${s.title} · stap ${ti + 1}`)));
  return out;
}
