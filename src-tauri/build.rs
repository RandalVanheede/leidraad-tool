// Declaring the app commands generates per-command permissions (allow-<name>),
// so each window's capability lists only what it needs.
const COMMANDS: &[&str] = &[
    "library_path",
    "get_settings",
    "save_settings",
    "open_library",
    "pick_library_dir",
    "list_leidraden",
    "load_leidraad",
    "save_leidraad",
    "delete_leidraad",
    "list_runs",
    "save_run",
    "delete_run",
    "copy_text",
    "start_run",
    "end_run",
    "overlay_size",
    "autopilot_start",
    "autopilot_step",
    "autopilot_actions",
    "autopilot_record",
    "autopilot_stop_record",
    "autopilot_stop",
    "autopilot_approve",
    "autopilot_secrets",
    "preflight",
];

fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("failed to run tauri-build");
}
