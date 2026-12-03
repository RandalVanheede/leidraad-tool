# Leidraad

Desktop-app (macOS, Tauri 2) om stappenplannen voor demo's, opleidingen en checklists op te bouwen in JSON en ze live te volgen in een kleine overlay bovenop alle programma's.

- **Beheer**: leidraden maken, bewerken (formulier of JSON), dupliceren, verwijderen, importeren uit JSON of Markdown, lezen met afvinkbare stappen.
- **Overlay**: huidige stap, sectietimer (oranje bij de laatste minuut, rood over tijd), "Sectie ✓" → overzicht → volgende sectie starten, kopieerknop, notities (zeggen/fallback), pauze, momenten markeren. Altijd bovenop, op elke desktop, en **onzichtbaar bij schermdelen**.
- **Sneltoetsen overal** tijdens een run (ook zonder focus op de overlay).
- **Runs**: elke repetitie of live-run wordt bewaard: gepland vs. werkelijk per sectie, gemarkeerde momenten met notities achteraf.

## Starten

Vereist: Node 20+, Rust (via rustup), Xcode Command Line Tools.

```bash
npm install
npm run dev        # app starten in ontwikkelmodus
npm run build      # Leidraad.app bouwen (src-tauri/target/release/bundle/macos/)
npm test           # unit-tests (JS + Rust)
npm run test:ui    # UI-smoketest in headless Chrome met nagebootste Tauri-laag
npm run test:autopilot  # runner + echte Chromium tegen een lokale testpagina
```

Bij de eerste start komt er een voorbeeldleidraad in `~/Leidraden/`.

**Rust-versie**: `src-tauri/.cargo/config.toml` laat Cargo crate-versies kiezen die werken met de geïnstalleerde rustc (1.91). Na `rustup update` mag dat bestand weg.

## Instellingen

⚙ rechtsboven in de lijst (of ⌘,): thema (systeem/licht/donker), map met leidraden (met mappenkiezer), standaard autopilot-snelheid (`pace`, `typing`; een leidraad met eigen waarden wint) en het overzicht van de sneltoetsen. Bewaard in `~/Library/Application Support/app.leidraad.desktop/settings.json`.

## Sneltoetsen (tijdens een run)

| Toets | Actie |
|---|---|
| ⌃⌥ → | Volgende stap; op het einde van een sectie: volgende sectie starten |
| ⌃⌥ ← | Vorige stap |
| ⌃⌥ ↵ | Sectie afronden / volgende sectie starten |
| ⌃⌥ C | Waarde van de huidige stap kopiëren |
| ⌃⌥ N | Extra notities (doel, fallback, opmerking) tonen of verbergen; "Zeggen" staat altijd zichtbaar |
| ⌃⌥ Space | Pauze / verder |
| ⌃⌥ M | Moment markeren |
| ⌃⌥ H | Overlay verbergen of tonen |
| ⌃⌥ = / ⌃⌥ − | Tekst in de overlay groter / kleiner (blijft onthouden) |

## Onzichtbaar bij schermdelen

Verplaats de overlay door de kopregel te slepen; **–** verkleint hem tot één regel (timer en stap), **▢** maakt hem weer groot. Sneltoetsen blijven werken.

De overlay zet `content_protected` (macOS: `NSWindowSharingNone`). Teams, Zoom en Meet tonen hem dan niet, ook niet bij het delen van je hele scherm. Recente macOS-versies met ScreenCaptureKit respecteren dat niet altijd: **test het één keer** met je eigen vergadertool voor een echte demo.

## Bestanden

```
~/Leidraden/
  <id>.json                 één leidraad (schema: schema/leidraad.schema.json)
  runs/<id>/<tijdstip>.json elke run
```

Een run wordt tijdens het lopen bewaard (na elke stap en elke 30 s): sluit de app of valt je batterij leeg, dan staat de run tot dan in de historiek als "onderbroken", en ga je met **Verder** (in de lijst of bij de runs) verder waar je was; de tijd ertussen telt niet mee. Via ✕ in de overlay kies je zelf: **Onderbreken** (later verder) of **Afbreken** (kan niet meer verder; de rest telt als niet gedaan). Bij hervatten start de browser opnieuw: zet hem waar de stap begint, of druk ↻. Hernoem je een leidraad (andere id), dan verhuizen zijn runs mee. Bij verwijderen kies je: runs bewaren of alles verwijderen.

**Controleren voor live** (menu ⋯, en automatisch bij *Start live*): leidraad geldig, uploadbestanden aanwezig in `assets/`, en bij autopilot: Node, Playwright en Chromium starten en de demo-URL is bereikbaar.

Gewone JSON-bestanden: in git te zetten, te delen, met de hand te bewerken. Zet `"$schema": "<pad>/schema/leidraad.schema.json"` bovenaan voor autocomplete en validatie in je editor.

### Formaat (leidraad/v1)

```json
{
  "schema": "leidraad/v1",
  "id": "klantdemo",
  "title": "Klantdemo",
  "contexts": [{ "id": "A", "label": "beheerder", "color": "#7aa2ff" }],
  "sections": [
    {
      "title": "Scenario 1",
      "minutes": 10,
      "goal": "Wat het publiek wil zien",
      "steps": [
        { "ctx": "A", "do": "**Nieuw → Item**", "copy": "/admin/items/new", "detail": "verwacht resultaat" }
      ],
      "say": ["Wat je erbij zegt"],
      "fallback": ["Wat als het misloopt"]
    }
  ]
}
```

- `minutes`: 0 of weglaten = checklist zonder timer (bv. voorbereiding).
- `ctx`: venster, account of rol (gekleurd label in de overlay).
- `copy`: met één klik of ⌃⌥C naar het klembord. Zonder `copy` neemt ⌃⌥C de eerste `code` uit de stap.
- Opmaak in teksten: `**vet**`, `*cursief*`, `` `kopieerbaar` ``.

### Markdown importeren

`# Titel`, `## Sectie (10') – venster A` (minuten en standaardcontext uit de titel), `### Subsectie`, `- [ ] stap`, tabellen (elke rij een stap; eerste kolom met een nummer wordt overgeslagen), `**Zeggen**:` + lijst, `**Valkuil**:`/`**Fallback**:`/`**Let op …**:`, `**… wil zien**:`/`**Doel**:`, `**Tonen**:`, `> notitie`. "Venster X" in een stap wordt context X.

## Autopilot: de browser doet de klikken

Jij praat en drukt op **Volgende**; Chromium voert de acties van die stap uit (een cursor glijdt naar het element, licht het op en klikt; typt letter per letter). `pace` (standaard 800 ms) is de pauze tussen acties; `0` = zo snel mogelijk, zonder cursor. Is de browser nog bezig, dan vraagt **Volgende** (en ⌃⌥→) een tweede druk binnen 3 s: zo sla je geen stap over, maar zit je ook niet vast als een pagina hangt. **Vorige** voert niets uit, en een klik op "Opslaan" draai je niet terug: reset je demo-omgeving tussen repetities (bv. `ddev snapshot restore`).

**Eenmalig**: `cd autopilot && npm install && npm run browser` (installeert Playwright-Chromium, ~100 MB in `~/Library/Caches/ms-playwright`). Gewone Chrome kan niet: Chrome 158+ sluit een geautomatiseerde sessie na ~30 s.

**Opnemen in de app**: vul in de editor onder *Algemeen* de **Demo-URL** in en bewaar. Daarna heeft elke stap (en elke context, voor het inloggen) een balk met **● Opnemen**, **▶ Test** en **Wissen**. Tijdens een opname komt elke klik of ingevulde tekst live in de stap; **Volgende stap →** zet de rest van de opname in de volgende stap. Een wachtwoord dat je tijdens een opname typt, komt niet in de JSON: de actie krijgt `"text": "", "secret": true`. Vlak voor een run (en voor je in de editor de browser start) vraagt de app die wachtwoorden; ze blijven alleen in het geheugen tot de run stopt. Vul je zelf een `text` in bij `secret: true`, dan wordt die gebruikt en niets gevraagd.

```json
"browser": { "baseUrl": "https://demo.ddev.site", "pace": 800, "typing": 35 },
"contexts": [{ "id": "A", "setup": [
  { "goto": "/user/login" },
  { "fill": { "label": "Gebruikersnaam" }, "text": "admin" },
  { "fill": { "label": "Wachtwoord" }, "text": "", "secret": true, "delay": 0 },
  { "click": { "role": "button", "name": "Inloggen" } }
] }],
"steps": [{ "do": "Titel invullen", "ctx": "A", "actions": [
  { "goto": "/node/add/page" },
  { "fill": { "label": "Titel", "exact": true }, "text": "Infosessie" },
  { "upload": "input[type=file]", "within": ".ui-dialog", "file": "pagina.jpg" },
  { "fill": { "label": "Titel" }, "within": ".ui-dialog", "frame": "iframe", "text": "Vragen?" },
  { "click": "internal:role=button[name=\"Opslaan\"i]" }
] }]
```

- **Acties**: `goto`, `click`, `hover` (muis erboven, voor menu's die op hover openen; niet op te nemen, zet ze zelf vóór de klik), `fill` (+`text`), `check`, `select` (+`value`), `upload` (+`file`), `press`, `scroll`, `open` (klapt een `<details>`-blok open), `waitFor` (+`state`), `waitUrl`, `pause` (ms).
- **Doel**: een Playwright-selector als tekst (zo komt een opname binnen), of `{ "label" }`, `{ "role", "name" }`, `{ "text" }`, `{ "css" }`, met `exact` en `nth`. `within` = gebied (bv. een dialoog), `frame` = iframe daarin.
- Elke context (A, B, C …) krijgt een eigen venster met eigen cookies; `setup` loopt bij het starten, snel en zonder cursor (`pause`-acties gelden wel).
- `"auto": false` op een stap: de acties lopen niet vanzelf (↻ in de overlay kan wel).
- **Begrensd**: `goto` blijft op de host van `baseUrl` (en subdomeinen/poorten), uploads komen enkel uit `~/Leidraden/assets/`. De overlay geeft alleen sectie- en stapnummer door; de acties leest de app zelf uit het bestand.

## Leidraden laten schrijven door een agent

De app leest gewone JSON-bestanden, dus een agent (Claude Code e.a.) kan ze rechtstreeks in de map schrijven; de lijst ververst zodra je het venster weer focust.

```bash
npm link                         # eenmalig: maakt het commando `leidraad`
leidraad path                    # map met leidraden
leidraad check klantdemo         # schema + acties, zelfde code als de app
leidraad try klantdemo           # autopilot-acties onzichtbaar uitvoeren; stopt bij de eerste fout
leidraad try klantdemo --section 2 --show   # zichtbaar, op presentatietempo
```

Voor Claude Code staat een skill klaar in `agents/leidraad-schrijven/`. Eenmalig: `ln -s "$PWD/agents/leidraad-schrijven" ~/.claude/skills/leidraad-schrijven`.

De skill-map is zelfstandig: ze bevat de CLI (`leidraad.mjs`), de gedeelde modules en het schema, gekopieerd met `npm run build:skill` (een test faalt als de kopie verouderd is). Kopieer de map naar een andere machine (bv. een remote devbox) en gebruik `node <map>/leidraad.mjs check …`; voor `try` daar eenmalig `npm install && npm run browser` in die map. Zonder de app op die machine schrijft de agent de leidraad in het project, en importeer je hem op je Mac.

## Structuur

```
src/                  frontend (geen bundler; Tauri serveert de bestanden)
  index.html, js/app.js       beheervenster (+ instellingen-dialoog)
  overlay.html, js/overlay.js overlay
  js/schema.js        datamodel, validatie, opmaak (puur, getest)
  js/runstate.js      run-toestandsmachine en timing (puur, getest)
  js/markdown.js      Markdown-import (puur, getest)
src-tauri/src/lib.rs  bestandsopslag, instellingen, overlay-venster, sneltoetsen, klembord
schema/               JSON Schema
examples/             voorbeeldleidraad
bin/leidraad.mjs      CLI voor agents: path, check, try
agents/               Claude Code-skill om leidraden te schrijven
tests/                unit-tests, UI-smoketest
```
