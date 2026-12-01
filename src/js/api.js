// Thin wrapper around the Rust commands (src-tauri/src/lib.rs).
const tauri = window.__TAURI__;
const invoke = (cmd, args) => tauri.core.invoke(cmd, args);

export const api = {
  libraryPath: () => invoke('library_path'),
  getSettings: () => invoke('get_settings'),
  saveSettings: (settings) => invoke('save_settings', { settings }),
  openLibrary: () => invoke('open_library'),
  pickLibraryDir: () => invoke('pick_library_dir'),
  list: () => invoke('list_leidraden'),
  load: (id) => invoke('load_leidraad', { id }),
  save: (id, doc, previousId = null) => invoke('save_leidraad', { id, doc, previousId }),
  remove: (id) => invoke('delete_leidraad', { id }),
  listRuns: (leidraadId) => invoke('list_runs', { leidraadId }),
  saveRun: (leidraadId, run, file = null) => invoke('save_run', { leidraadId, run, file }),
  deleteRun: (leidraadId, file) => invoke('delete_run', { leidraadId, file }),
  copy: (text) => invoke('copy_text', { text }),
  startRun: (id, mode) => invoke('start_run', { id, mode }),
  endRun: (leidraadId, file = null) => invoke('end_run', { leidraadId, file }),
  autopilotStart: (id) => invoke('autopilot_start', { id }),
  autopilotStep: (id, section, step, req) => invoke('autopilot_step', { id, section, step, req }),
  autopilotActions: (ctx, actions, req) => invoke('autopilot_actions', { ctx, actions, req }),
  autopilotRecord: (ctx, req) => invoke('autopilot_record', { ctx, req }),
  autopilotStopRecord: (req) => invoke('autopilot_stop_record', { req }),
  autopilotStop: () => invoke('autopilot_stop'),
  autopilotApprove: (origin) => invoke('autopilot_approve', { origin }),
  listen: (event, fn) => tauri.event.listen(event, (e) => fn(e.payload)),
  emit: (event, payload) => tauri.event.emit(event, payload),
  startDragging: () => tauri.window.getCurrentWindow().startDragging(),
};
