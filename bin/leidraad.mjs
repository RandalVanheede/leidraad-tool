#!/usr/bin/env node
// Command line for people and agents who write leidraden by hand.
//   leidraad path                         library folder (where the app reads leidraden)
//   leidraad check <file|id>...           schema + autopilot actions, same code as the app
//   leidraad try <file|id> [--section N] [--show]
//                                         run the autopilot actions in Chromium and report the first failure
import { readFileSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

// In the repo the modules live in src/js and autopilot/; in the portable skill copy
// (npm run build:skill) they sit in ./lib next to this file.
const portable = existsSync(new URL('./lib/schema.js', import.meta.url));
const { validate, normalize } = await import(portable ? './lib/schema.js' : '../src/js/schema.js');
const { markdownToLeidraad } = await import(portable ? './lib/markdown.js' : '../src/js/markdown.js');
const RUNNER = new URL(portable ? './lib/runner.mjs' : '../autopilot/runner.mjs', import.meta.url).pathname;

// Same place the app keeps its settings (tauri.conf.json identifier).
const SETTINGS = path.join(homedir(), 'Library/Application Support/app.leidraad.desktop/settings.json');
const readSettings = () => { try { return JSON.parse(readFileSync(SETTINGS, 'utf8')); } catch { return {}; } };
const libraryDir = () => readSettings().libraryDir || path.join(homedir(), 'Leidraden');

function resolveFile(arg) {
  if (existsSync(arg)) return arg;
  const inLib = path.join(libraryDir(), `${arg}.json`);
  if (/^[a-z0-9-]+$/.test(arg) && existsSync(inLib)) return inLib;
  throw new Error(`${arg}: bestand niet gevonden (ook niet als id in ${libraryDir()})`);
}

function load(file) {
  const text = readFileSync(file, 'utf8');
  if (/\.(md|markdown)$/i.test(file)) return markdownToLeidraad(text);
  try { return JSON.parse(text); } catch (e) { throw new Error(`${file}: geen geldige JSON: ${e.message}`); }
}

// Problems that block the app, plus warnings for things that load but will not work as meant.
function report(doc, file) {
  const errors = validate(doc);
  const warnings = [];
  if (!errors.length) {
    const stem = path.basename(file).replace(/\.(json|md|markdown)$/i, '');
    if (/\.json$/i.test(file) && stem !== doc.id) warnings.push(`id "${doc.id}" ≠ bestandsnaam "${stem}": de app toont hem als kapot`);
    const n = normalize(doc);
    n.sections.forEach((s, i) => s.steps.forEach((st, j) => {
      for (const a of st.actions ?? []) if (a.secret && !a.text) warnings.push(`sections[${i}].steps[${j}]: wachtwoord (secret): de app vraagt het bij de start, try typt niets`);
      if (st.actions?.length && !n.browser) warnings.push(`sections[${i}].steps[${j}]: acties zonder browser.baseUrl`);
    }));
    for (const c of n.contexts) for (const a of c.setup ?? []) if (a.secret && !a.text) warnings.push(`contexts ${c.id}: wachtwoord (secret): de app vraagt het bij de start, try typt niets`);
  }
  return { errors, warnings };
}

function check(args) {
  if (!args.length) throw new Error('gebruik: leidraad check <bestand|id>...');
  let bad = 0;
  for (const arg of args) {
    const file = resolveFile(arg);
    const doc = load(file);
    const { errors, warnings } = report(doc, file);
    if (errors.length) bad++;
    const t = errors.length ? '✖' : '✔';
    console.log(`${t} ${file}${errors.length ? '' : ` (${doc.sections.length} secties)`}`);
    for (const e of errors) console.log(`  fout: ${e}`);
    for (const w of warnings) console.log(`  let op: ${w}`);
  }
  return bad ? 1 : 0;
}

async function tryRun(args) {
  const show = args.includes('--show');
  const si = args.indexOf('--section');
  const onlySection = si >= 0 ? Number(args[si + 1]) : null;
  const target = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--section');
  if (!target) throw new Error('gebruik: leidraad try <bestand|id> [--section N] [--show]');
  const file = resolveFile(target);
  const raw = load(file);
  const { errors } = report(raw, file);
  if (errors.length) { console.log(`✖ eerst oplossen (leidraad check):\n  ${errors.join('\n  ')}`); return 1; }
  const doc = normalize(raw);
  if (!doc.browser) { console.log('✖ geen browser.baseUrl: niets uit te voeren'); return 1; }
  if (onlySection !== null && !doc.sections[onlySection - 1]) throw new Error(`--section ${onlySection}: er zijn ${doc.sections.length} secties`);

  const settings = readSettings();
  // Headless and fast by default; --show uses the presentation speed (cursor, pauses).
  const browser = show
    ? { pace: settings.pace, typing: settings.typing, ...doc.browser }
    : { ...doc.browser, pace: 0, typing: 0 };
  for (const k of ['pace', 'typing']) if (browser[k] === undefined) delete browser[k];
  console.log(`Chromium op ${new URL(doc.browser.baseUrl).origin}${show ? '' : ' (onzichtbaar)'}`);

  // playwright-core is the one dependency; on a fresh machine (devbox) it is usually missing.
  try { createRequire(RUNNER).resolve('playwright-core'); } catch {
    const dir = path.dirname(new URL(portable ? './package.json' : '../autopilot/package.json', import.meta.url).pathname);
    console.log(`✖ playwright-core ontbreekt. Eenmalig: cd ${dir} && npm install && npm run browser`);
    return 1;
  }
  const runner = spawn(process.execPath, [RUNNER], {
    env: { ...process.env, LEIDRAAD_HEADLESS: show ? '0' : '1' }, stdio: ['pipe', 'pipe', 'inherit'],
  });
  const replies = new Map();
  createInterface({ input: runner.stdout }).on('line', (l) => { try { const m = JSON.parse(l); replies.get(m.id)?.(m); } catch { /* not ours */ } });
  let n = 0;
  const send = (msg) => new Promise((resolve) => { const id = ++n; replies.set(id, resolve); runner.stdin.write(`${JSON.stringify({ id, ...msg })}\n`); });
  runner.on('exit', () => { for (const r of replies.values()) r({ ok: false, error: 'runner gestopt' }); });

  let code = 0;
  try {
    const contexts = doc.contexts.map((c) => ({ id: c.id, setup: c.setup ?? [] }));
    const start = await send({ op: 'start', browser, assets: path.join(libraryDir(), 'assets'), contexts });
    if (!start.ok) { console.log(`✖ start/voorbereiding: ${start.error}`); return 1; }
    console.log(`✔ start${contexts.some((c) => c.setup.length) ? ' + voorbereiding per context' : ''}`);
    for (const [i, s] of doc.sections.entries()) {
      if (onlySection !== null && i !== onlySection - 1) continue;
      for (const [j, st] of s.steps.entries()) {
        if (!st.actions?.length) continue;
        const where = `sectie ${i + 1} "${s.title}" stap ${j + 1}`;
        const r = await send({ op: 'step', ctx: st.ctx || doc.contexts[0]?.id || '', actions: st.actions });
        if (!r.ok) {
          const k = Number(/^actie (\d+)/.exec(r.error)?.[1]);
          console.log(`✖ ${where}: ${r.error}${k ? `\n  actie: ${JSON.stringify(st.actions[k - 1])}` : ''}`);
          code = 1; break;
        }
        console.log(`✔ ${where} (${st.actions.length} acties)`);
      }
      if (code) break;
    }
  } finally {
    runner.stdin.end();
  }
  if (!code) console.log('Alle acties gelukt.');
  return code;
}

const [cmd, ...rest] = process.argv.slice(2);
try {
  if (cmd === 'path') {
    // Missing folder = not the machine with the app (e.g. a remote devbox): say so instead of a dead path.
    if (existsSync(libraryDir())) console.log(libraryDir());
    else { console.error(`✖ ${libraryDir()} bestaat niet: de Leidraad-app staat niet op deze machine`); process.exitCode = 1; }
  }
  else if (cmd === 'check') process.exitCode = check(rest);
  else if (cmd === 'try') process.exitCode = await tryRun(rest);
  else { console.log('gebruik: leidraad path | check <bestand|id>... | try <bestand|id> [--section N] [--show]'); process.exitCode = cmd ? 2 : 0; }
} catch (e) {
  console.error(`✖ ${e.message}`);
  process.exitCode = 1;
}
