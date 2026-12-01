// In-memory stand-in for window.__TAURI__ so the frontend runs in a plain browser (UI smoke test).
(() => {
  const store = JSON.parse(sessionStorage.getItem('mock-store') || 'null') || { leidraden: {}, runs: {}, calls: [], clipboard: '' };
  const persist = () => sessionStorage.setItem('mock-store', JSON.stringify(store));
  const listeners = {};
  const ok = (v) => Promise.resolve(structuredClone(v));
  const no = (m) => Promise.reject(m);
  const commands = {
    library_path: () => ok('/Users/demo/Leidraden'),
    get_settings: () => ok(store.settings || {}),
    save_settings: ({ settings }) => { store.settings = settings; persist(); return ok(null); },
    open_library: () => ok(null),
    pick_library_dir: () => ok('/Users/demo/Gekozen'),
    list_leidraden: () => ok(Object.keys(store.leidraden).sort().map((id) => ({ ...store.leidraden[id], _file: `${id}.json` }))),
    load_leidraad: ({ id }) => (store.leidraden[id] ? ok(store.leidraden[id]) : no(`Bestand niet gevonden: ${id}`)),
    save_leidraad: ({ id, doc, previousId }) => {
      const renamed = previousId && previousId !== id;
      if ((renamed || !previousId) && store.leidraden[id]) return no(`Er bestaat al een leidraad met id "${id}"`);
      store.leidraden[id] = doc;
      if (renamed) delete store.leidraden[previousId];
      persist(); return ok(null);
    },
    delete_leidraad: ({ id }) => { delete store.leidraden[id]; persist(); return ok(null); },
    list_runs: ({ leidraadId }) => ok(Object.entries(store.runs[leidraadId] || {}).sort().map(([file, r]) => ({ ...r, _file: file }))),
    save_run: ({ leidraadId, run, file }) => {
      const name = file || `${run.startedAt.replace(/[^A-Za-z0-9]/g, '-')}.json`;
      (store.runs[leidraadId] ||= {})[name] = run; persist(); return ok(name);
    },
    delete_run: ({ leidraadId, file }) => { delete store.runs[leidraadId][file]; persist(); return ok(null); },
    copy_text: ({ text }) => { store.clipboard = text; persist(); return ok(null); },
    start_run: (args) => { store.calls.push(['start_run', args]); persist(); return ok(null); },
    end_run: (args) => { store.calls.push(['end_run', args]); persist(); return ok(null); },
  };
  window.__TAURI__ = {
    core: { invoke: (cmd, args = {}) => { store.calls.push([cmd]); return commands[cmd] ? commands[cmd](args) : no(`unknown ${cmd}`); } },
    event: {
      listen: (ev, fn) => { (listeners[ev] ||= []).push(fn); return Promise.resolve(() => {}); },
      emit: (ev, payload) => { (listeners[ev] || []).forEach((f) => f({ payload })); return Promise.resolve(); },
    },
    window: { getCurrentWindow: () => ({ startDragging: () => Promise.resolve() }) },
  };
  window.__mock = { store, persist, fire: (ev, payload) => (listeners[ev] || []).forEach((f) => f({ payload })) };
})();
