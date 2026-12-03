---
name: leidraad-schrijven
description: Write or update a leidraad (step-by-step demo/training script for the Leidraad macOS app), optionally with autopilot browser actions. Use when the user asks for a demo script, leidraad, presentation walkthrough or "scripted demo" of a website or app.
---

# Leidraad schrijven

A leidraad is one JSON file (`leidraad/v1`) in the user's library folder. The Leidraad app lists every `<id>.json` there; the user follows it live in an overlay, and with a `browser` block Chromium performs the clicks per step.

## Tools

The CLI ships with this skill: `node <this skill's folder>/leidraad.mjs` (needs Node 20+; `leidraad` also works if the user ran `npm link` in the repo). Below, `leidraad` means either.

- `leidraad path`: the library folder. Save new leidraden there as `<id>.json`. Exit code 1 = the app is not on this machine (see below).
- `leidraad check <file|id>`: validates with the app's own code. Fix every `fout:`; read every `let op:`.
- `leidraad try <file|id> [--section N] [--show]`: runs the browser actions headless against the demo site and stops at the first failing action, printing it. `--show` runs visibly at presentation speed. If it says playwright-core is missing, run the one-time install it prints (Linux may need `npx playwright-core install --with-deps chromium`, which needs root); if that is not possible, skip `try` and say so.

Full format: `leidraad.schema.json` in this folder. Put `"$schema"` pointing at it at the top for editor validation.

### Without the app on this machine (remote devbox, CI)

- Write the file into the project instead, e.g. `docs/leidraad/<id>.json`, and tell the user to import it in the app (**Importeren**) or copy it into their library folder.
- Still run `check`; run `try` when the demo site is reachable from here (often it runs right here, e.g. ddev).
- No Node at all: follow `leidraad.schema.json` by hand and tell the user the file is unchecked, so they run `leidraad check` on their Mac.

## Workflow

1. Ask for or derive: audience, total time, sections (with minutes), demo URL, accounts/roles (contexts), and what must never go wrong.
2. Write the JSON. `id` = file name, lowercase `a-z0-9-`. Write it in the language of the audience (usually Dutch).
3. `leidraad check` until clean.
4. With autopilot: `leidraad try` until every step passes. Then `leidraad try --show` only if the user wants to watch.
5. Tell the user the file path, total minutes, and anything you could not verify (unchecked file, steps not run with `try`, `secret` fields to fill in).

## Content rules

- Section: `title`, `minutes` (0 = checklist without timer, use for preparation), `goal` (what the audience wants to see), `steps`, `say` (talking points), `fallback` (what to do when it breaks).
- Step: `do` is a short imperative ("**Inhoud → Toevoegen**", markup: `**bold**`, `*italic*`, `` `copyable` ``); `copy` = value for the clipboard (URL, text to paste); `detail` = expected result; `ctx` = context id.
- Contexts (`A`, `B`, ...) are windows/accounts/roles. With autopilot each gets its own browser window with its own cookies; put the login in the context's `setup`.
- Keep each step to one visible thing on screen. Prefer 3–8 steps per section.

## Autopilot actions

```json
"browser": { "baseUrl": "https://demo.ddev.site" },
"contexts": [{ "id": "A", "label": "beheerder", "setup": [
  { "goto": "/user/login" },
  { "fill": { "label": "Gebruikersnaam" }, "text": "admin" },
  { "fill": { "label": "Wachtwoord" }, "text": "", "secret": true },
  { "click": { "role": "button", "name": "Inloggen" } }
] }]
```

Verbs: `goto`, `click`, `hover` (opens hover menus, e.g. Drupal's admin toolbar; put it before the click on the submenu item), `fill` (+`text`), `check`, `select` (+`value`), `upload` (+`file`, relative to `<library>/assets`), `press`, `scroll`, `open` (`<details>`), `waitFor` (+`state`), `waitUrl`, `pause` (ms).

Targets, most robust first: `{ "role": "button", "name": "Opslaan" }`, `{ "label": "Titel" }`, `{ "text": "..." }`, `{ "css": "..." }`; add `"exact": true` or `"nth"` when ambiguous, `within` for a dialog, `frame` for an iframe inside it.

- Read the site's HTML/templates (or the codebase you are in) to find real labels and button names before writing selectors; do not guess.
- `goto` must stay on the `baseUrl` host. Uploads only from the assets folder.
- After an action that loads a page, add `waitFor` or `waitUrl` for what the next step needs.
- Never write real passwords into the file: use `"text": "", "secret": true`. The app asks for them right before a run and keeps them in memory only. The CLI `try` does not ask, so that login fails there; say so.
- Steps that change data (Opslaan, Verwijderen) cannot be undone by the app: mention a reset in the preparation section (e.g. `ddev snapshot restore`).
