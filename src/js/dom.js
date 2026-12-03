// Tiny DOM helpers. User content always goes in as text nodes, never innerHTML:
// leidraden can be imported from anywhere and this webview may write files.
import { inlineTokens } from './schema.js';

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') Object.assign(el.style, v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  append(el, children);
  return el;
}

export function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function clear(el) {
  el.replaceChildren();
  return el;
}

// Replace el's children; arrays (from .map) are flattened, unlike Element.append.
export function fill(el, ...children) {
  el.replaceChildren();
  return append(el, children);
}

// **bold**, *italic*, `copy chip`. onCopy(text, button) is called on chip click.
export function inline(text, onCopy) {
  return inlineTokens(text).map((t) => {
    if (t.t === 'bold') return h('strong', {}, t.v);
    if (t.t === 'em') return h('em', {}, t.v);
    if (t.t === 'code') {
      return onCopy
        ? h('button', { type: 'button', class: 'chip', title: 'Kopiëren', onClick: (e) => onCopy(t.v, e.currentTarget) }, t.v)
        : h('code', {}, t.v);
    }
    return t.v;
  });
}

export function flash(el, cls = 'ok', ms = 900) {
  el.classList.add(cls);
  setTimeout(() => el.classList.remove(cls), ms);
}

// In-page confirm/notice dialog (native alert/confirm are not available in the webview).
// `alt`: an optional third (danger) button; it resolves with 'alt'.
export function ask(message, { ok = 'OK', cancel = 'Annuleren', danger = false, details = [], alt = null } = {}) {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'dlg' },
      h('p', {}, message),
      details.length ? h('ul', { class: 'dlg-list' }, details.map((d) => h('li', {}, d))) : null,
      h('div', { class: 'dlg-actions' },
        cancel ? h('button', { type: 'button', class: 'btn', onClick: () => close(false) }, cancel) : null,
        alt ? h('button', { type: 'button', class: 'btn danger', onClick: () => close('alt') }, alt) : null,
        h('button', { type: 'button', class: danger ? 'btn danger' : 'btn primary', onClick: () => close(true) }, ok),
      ),
    );
    const close = (v) => { dlg.close(); dlg.remove(); resolve(v); };
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(false); });
    document.body.append(dlg);
    dlg.showModal();
  });
}

let toastTimer;
export function toast(message, kind = '') {
  let el = document.getElementById('toast');
  if (!el) { el = h('div', { id: 'toast', role: 'status' }); document.body.append(el); }
  el.textContent = message;
  el.className = `show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = ''; }, 2600);
}
