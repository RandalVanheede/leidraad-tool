# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Leidraad: macOS desktop app (Tauri 2) to build step-by-step guides for demos/trainings in JSON and follow them live in an always-on-top overlay that is hidden from screen sharing. Optional "autopilot" lets Playwright-driven Chromium perform each step's clicks. README.md (Dutch) documents the file format, shortcuts and autopilot actions in detail.

## Commands

```bash
npm install
npm run dev               # tauri dev
npm run build             # Leidraad.app in src-tauri/target/release/bundle/macos/
npm test                  # node --test tests/*.test.mjs, then cargo test (src-tauri)
npm run test:ui           # real frontend in headless Google Chrome with mocked Tauri (tests/ui/mock-tauri.js)
npm run test:autopilot    # autopilot/runner.mjs + Playwright Chromium against a local test page
cd autopilot && npm install && npm run browser   # one-time: Playwright Chromium for autopilot

node --test --test-name-pattern "validate reports" tests/core.test.mjs   # single JS test
cargo test --manifest-path src-tauri/Cargo.toml <name>                     # single Rust test
LEIDRAAD_HEADLESS=1 npm run test:autopilot                                  # without a visible browser
node bin/leidraad.mjs check|try <file|id>                                   # CLI for agents writing leidraden
```

`test:ui` and `test:autopilot` open a local HTTP server; inside the Claude sandbox that fails with `listen EPERM` (needs `sandbox.network.allowLocalBinding` or running outside the sandbox). No linter is configured.

`src-tauri/.cargo/config.toml` pins crate versions compatible with the installed rustc (1.91).

## Architecture

Three processes:

1. **Frontend** (`src/`): plain ES modules, no bundler, no framework; Tauri serves `src/` directly (`frontendDist`) with `withGlobalTauri`. Strict CSP: no inline scripts/styles. DOM is built with the `h()` helper in `js/dom.js`.
   - `index.html` + `js/app.js`: library/editor window (`main`), incl. the settings dialog (⌘,). `js/recorder.js` adds the autopilot record/test bar to the editor.
   - `overlay.html` + `js/overlay.js`: run overlay window.
   - Pure, unit-tested logic: `js/schema.js` (validate/normalize/formatting), `js/runstate.js` (run state machine + timing), `js/markdown.js` (Markdown import), `js/actions.js` (autopilot action validation).
   - `js/api.js` is the only place that calls Tauri `invoke`/events.
2. **Rust** (`src-tauri/src/lib.rs`): app settings (`settings.json` in the app config dir: library folder, theme applied natively via `set_theme` so `prefers-color-scheme` follows, autopilot `pace`/`typing` defaults merged into `browser` in `autopilot_start`), file storage in the library folder (default `~/Leidraden/`; `<id>.json`, `runs/<id>/<timestamp>.json`, `assets/`), id/filename validation, overlay window (`content_protected`), global Ctrl+Option shortcuts during a run (emitted to the overlay as `shortcut` events), clipboard, and the autopilot child process.
3. **Autopilot runner** (`autopilot/runner.mjs`, Node + playwright-core): spawned by Rust (`find_node` asks the login shell for `node`, since Finder apps have a minimal PATH). Protocol is JSON lines: commands on stdin (`start`, `step`, `record`, `stopRecord`), replies `{id, ok, error}` on stdout, which Rust re-emits as the `autopilot` Tauri event. Each leidraad context gets its own browser context (separate cookies/window).

`bin/leidraad.mjs` (CLI: `path`, `check`, `try`) reuses `schema.js`/`markdown.js` and drives `runner.mjs` the same way the app does; it reads the library folder from the app's `settings.json`. `agents/leidraad-schrijven/SKILL.md` documents the authoring workflow for agents; keep it in sync with format changes. That folder is also a portable copy of the CLI: after changing `bin/leidraad.mjs`, `src/js/{schema,actions,markdown}.js`, `autopilot/runner.mjs`, `autopilot/package.json` or the JSON schema, run `npm run build:skill` (a core test fails otherwise).

Cross-window events: overlay emits `run-progress`; Rust emits `run-finished` to `main` on `end_run`.

### Autopilot trust boundary

A leidraad file may be shared, so it is treated as untrusted:
- `src/js/actions.js` is shared by the editor and the runner. In the app bundle it is copied next to the runner (`tauri.conf.json` `bundle.resources`); the runner falls back to `../src/js/actions.js` in the repo. Keep it importable from both places.
- The runner re-validates every action: `goto` stays on the `browser.baseUrl` host (subdomains/ports allowed), uploads must resolve inside `<library>/assets`.
- During a run the overlay only passes section/step indices; Rust reads the actions from the saved file (`autopilot_step`). Only the editor sends raw actions (`autopilot_actions`).
- The user must approve the demo origin before the browser starts (`autopilot_approve`).
- Recording uses Playwright's private `_startRecording` API; typed passwords are blanked (`secret: true`).

## Conventions

- New Tauri commands must be added to `src-tauri/build.rs` `COMMANDS` and to the window's capability in `src-tauri/capabilities/`, and mocked in `tests/ui/mock-tauri.js`.
- User-facing strings and validation errors are Dutch; code comments are English.
- Data format is `leidraad/v1`; when changing it, keep `schema/leidraad.schema.json`, `src/js/schema.js` validation, README and `examples/voorbeeld-demo.json` in sync (core tests validate the example).
