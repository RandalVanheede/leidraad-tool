import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  validate, normalize, slugify, newLeidraad, inlineTokens, formatSeconds, formatDelta, summarizeRun, totals, sanitizeCopy,
} from '../src/js/schema.js';
import { markdownToLeidraad } from '../src/js/markdown.js';
import { createRunState, elapsedSec, pause, resume, endSection, startNextSection, nextStep, prevStep, addMark, toRunRecord, restoreRun, totalElapsedSec } from '../src/js/runstate.js';

const example = JSON.parse(readFileSync(new URL('../examples/voorbeeld-demo.json', import.meta.url), 'utf8'));

test('example leidraad is valid and survives normalize', () => {
  assert.deepEqual(validate(example), []);
  const n = normalize(example);
  assert.deepEqual(validate(n), []);
  assert.equal(n.sections.length, example.sections.length);
});

test('validate reports concrete problems', () => {
  const bad = { id: 'Bad Id', title: '', contexts: [{ id: 'A' }, { id: 'A' }], sections: [{ title: 'x', minutes: -1, steps: [{ do: '' , ctx: 'Z' }] }] };
  const errors = validate(bad);
  assert.ok(errors.some((e) => e.startsWith('id:')));
  assert.ok(errors.some((e) => e.startsWith('title:')));
  assert.ok(errors.some((e) => e.includes('dubbel')));
  assert.ok(errors.some((e) => e.startsWith('sections[0].minutes')));
  assert.ok(errors.some((e) => e.startsWith('sections[0].steps[0].do')));
  assert.ok(errors.some((e) => e.includes('context "Z"')));
  assert.deepEqual(validate(null), ['root: moet een JSON-object zijn']);
  assert.ok(validate({ id: 'x', title: 'x', sections: [] }).some((e) => e.startsWith('sections')));
});

test('ids are safe slugs (no path traversal)', () => {
  assert.equal(slugify('../../etc/passwd'), 'etc-passwd');
  assert.equal(slugify('Scénario 1 · Nieuwe pagina'), 'scenario-1-nieuwe-pagina');
  assert.equal(slugify('   '), 'item');
  assert.equal(validate({ ...newLeidraad('A'), id: '../x' }).length > 0, true);
  const n = newLeidraad('Demo', new Set(['demo']));
  assert.equal(n.id, 'demo-2');
});

test('inline tokens and time formatting', () => {
  assert.deepEqual(inlineTokens('Klik **Opslaan** en kopieer `abc` *nu*').map((t) => t.t), ['text', 'bold', 'text', 'code', 'text', 'em']);
  assert.equal(formatSeconds(65), '1:05');
  assert.equal(formatSeconds(-5), '−0:05');
  assert.equal(formatDelta(90), '+1:30');
  assert.equal(formatDelta(-30), '−0:30');
  assert.equal(formatDelta(0), '0:00');
});

test('markdown import builds sections, steps, contexts', () => {
  const md = readFileSync(new URL('./fixtures/voorbeeld-demo.md', import.meta.url), 'utf8');
  const doc = markdownToLeidraad(md);
  assert.deepEqual(validate(doc), []);
  assert.equal(doc.title, 'Leidraad productdemo Notitie-app');
  const titles = doc.sections.map((s) => s.title);
  assert.deepEqual(titles, ['Voorbereiding · Dag ervoor', 'Voorbereiding · 10 minuten vooraf', 'Intro', 'Scenario 1 – Notitie maken', 'Vragen']);
  const [dag, vooraf, intro, s1, vragen] = doc.sections;
  assert.equal(dag.minutes, 0);
  assert.equal(dag.steps.length, 2);
  assert.equal(vooraf.steps[0].ctx, 'A');
  assert.equal(intro.minutes, 5);
  assert.equal(intro.steps[0].do, 'dashboard, kort scrollen.');
  assert.equal(intro.say.length, 2);
  assert.equal(s1.minutes, 10);
  assert.equal(s1.goal, 'notitie maken, labels, delen.');
  assert.equal(s1.steps.length, 3);
  assert.equal(s1.steps[1].copy, 'Weekplanning');
  assert.equal(s1.steps[0].ctx, 'A');
  assert.equal(s1.steps[2].ctx, 'B');
  assert.deepEqual(s1.say, ['Labels zijn per team.']);
  assert.equal(s1.fallback.length, 1);
  assert.equal(s1.note, 'Labels in de UI zijn Engels.');
  assert.equal(vragen.minutes, 15);
  assert.equal(vragen.steps[0].do, 'Kan het offline?');
  assert.deepEqual(doc.contexts.map((c) => c.id), ['A', 'B']);
  assert.equal(totals(doc).minutes, 30);
});

test('run state: timing with pause, section end, marks, record', () => {
  const doc = normalize(example);
  let t = 1_000_000;
  let st = createRunState(doc, 'rehearsal', t);
  assert.equal(st.mode, 'step');
  t += 30_000; st = pause(st, t);
  t += 60_000; assert.equal(Math.round(elapsedSec(st, t)), 30, 'paused time does not count');
  st = resume(st, t);
  t += 10_000; assert.equal(Math.round(elapsedSec(st, t)), 40);
  st = nextStep(st, doc); assert.equal(st.stepIndex, 1);
  st = prevStep(st); assert.equal(st.stepIndex, 0);
  st = addMark(st, doc, t);
  st = endSection(st, doc, t);
  assert.equal(st.mode, 'end');
  assert.equal(st.results[0].actualSec, 40);
  t += 5_000;
  st = startNextSection(st, doc, t);
  assert.equal(st.sectionIndex, 1);
  assert.equal(Math.round(elapsedSec(st, t)), 0);
  // Finish every remaining section.
  while (st.mode !== 'finished') {
    t += 1_000;
    st = endSection(st, doc, t);
    if (st.mode === 'end') st = startNextSection(st, doc, t);
  }
  const rec = toRunRecord(st, doc, t);
  assert.equal(rec.sections.length, doc.sections.length);
  assert.equal(rec.marks.length, 1);
  assert.equal(rec.marks[0].sectionId, doc.sections[0].id);
  const sum = summarizeRun(rec);
  assert.equal(sum.sections[0].actualSec, 40);
  assert.ok(sum.plannedSec > 0);
});

test('run state: an interrupted run resumes without counting the gap', () => {
  const doc = normalize(example);
  let t = 1_000_000;
  let st = nextStep(createRunState(doc, 'live', t), doc);
  t += 20_000;
  const saved = JSON.parse(JSON.stringify(st)); // as in the run file
  const savedAt = t;
  t += 3_600_000; // app down for an hour
  st = restoreRun(saved, doc, savedAt, t);
  assert.equal(st.stepIndex, 1);
  assert.equal(st.runMode, 'live');
  assert.equal(Math.round(elapsedSec(st, t)), 20);
  assert.equal(Math.round(totalElapsedSec(st, t)), 20);
  t += 5_000; assert.equal(Math.round(elapsedSec(st, t)), 25);
  // A section that no longer exists: stay inside the leidraad.
  assert.equal(restoreRun({ ...saved, sectionIndex: 99, stepIndex: 99 }, doc, savedAt, t).sectionIndex, doc.sections.length - 1);
  assert.throws(() => restoreRun({ ...saved, stepIndex: 'x' }, doc, savedAt, t), /niet hervat/);
  assert.throws(() => restoreRun({ ...saved, mode: 'finished' }, doc, savedAt, t), /niet hervat/);
});

test('nextStep on last step ends the section', () => {
  const doc = normalize(example);
  let st = createRunState(doc, 'live', 0);
  for (let i = 0; i < doc.sections[0].steps.length; i++) st = nextStep(st, doc, 1000);
  assert.equal(st.mode, 'end');
});

test('copy values lose newlines, control, zero-width and bidi characters', () => {
  assert.equal(sanitizeCopy('rm -rf ~\n'), 'rm -rf ~');
  assert.equal(sanitizeCopy('a\u200bb\u202ec\u0007d'), 'abcd');
  assert.equal(sanitizeCopy(undefined), '');
  const doc = normalize({ id: 'x', title: 'x', sections: [{ title: 's', steps: [{ do: 'd', copy: 'ls\n' }] }] });
  assert.equal(doc.sections[0].steps[0].copy, 'ls');
});

import { actionError, fromRecorded, resolveUrl, safeAssetPath, secretFields } from '../src/js/actions.js';

test('autopilot: browser block, actions and setup are validated and kept', () => {
  const base = { id: 'x', title: 'x', browser: { baseUrl: 'https://demo.ddev.site' },
    contexts: [{ id: 'A', setup: [{ goto: '/user/login' }, { fill: { label: 'Naam' }, text: 'admin' }] }],
    sections: [{ title: 's', steps: [{ do: 'd', ctx: 'A', actions: [{ click: 'internal:role=button[name="Opslaan"i]' }], auto: false }] }] };
  assert.deepEqual(validate(base), []);
  const n = normalize(base);
  assert.equal(n.browser.baseUrl, 'https://demo.ddev.site');
  assert.equal(n.contexts[0].setup.length, 2);
  assert.equal(n.sections[0].steps[0].actions.length, 1);
  assert.equal(n.sections[0].steps[0].auto, false);
  assert.equal(normalize({ id: 'x', title: 'x', sections: [{ title: 's', steps: [{ do: 'd' }] }] }).sections[0].steps[0].actions, undefined);

  const bad = structuredClone(base);
  bad.sections[0].steps[0].actions = [{ click: 'a', fill: 'b' }, { goto: 'https://evil.example/x' }, { upload: '#f', file: '../../.ssh/id_rsa' }, { pause: 99999 }, { nope: 1 }];
  const errors = validate(bad);
  assert.equal(errors.filter((e) => e.includes('.actions[')).length, 5, errors.join('\n'));
  assert.ok(validate({ ...base, browser: undefined }).some((e) => e.includes('browser-blok')));
  assert.ok(validate({ ...base, browser: { baseUrl: 'file:///etc' } }).some((e) => e.startsWith('browser')));
});

test('autopilot: goto stays on the demo host, uploads stay in assets', () => {
  const b = 'https://fiola-demo.ddev.site';
  assert.equal(resolveUrl('/nl/node/add/page', b), 'https://fiola-demo.ddev.site/nl/node/add/page');
  assert.equal(resolveUrl('https://kasterhuis.fiola-demo.ddev.site/nl', b), 'https://kasterhuis.fiola-demo.ddev.site/nl');
  assert.equal(resolveUrl('https://fiola-demo.ddev.site:8026/', b), 'https://fiola-demo.ddev.site:8026/');
  for (const u of ['https://evil.com', 'https://fiola-demo.ddev.site.evil.com', 'javascript:alert(1)', 'file:///etc/passwd']) {
    assert.throws(() => resolveUrl(u, b), u);
  }
  assert.ok(safeAssetPath('pagina.jpg') && safeAssetPath('fiola/pagina 2.jpg'));
  for (const p of ['../x', '/etc/passwd', 'a/../../b', '', '~/.ssh/id_rsa']) assert.ok(!safeAssetPath(p), p);
  assert.equal(actionError({ fill: '#x' }, b), 'fill: text ontbreekt');
});

test('autopilot: recorder actions convert to leidraad actions', () => {
  const b = 'https://fiola-demo.ddev.site';
  const sel = 'internal:role=textbox[name="Titel"i]';
  assert.deepEqual(fromRecorded({ name: 'navigate', url: 'https://fiola-demo.ddev.site/nl/node/add/page?x=1' }, b), { goto: '/nl/node/add/page?x=1' });
  assert.deepEqual(fromRecorded({ name: 'navigate', url: 'https://kasterhuis.fiola-demo.ddev.site/nl' }, b), { goto: 'https://kasterhuis.fiola-demo.ddev.site/nl' });
  assert.deepEqual(fromRecorded({ name: 'fill', selector: sel, text: 'Hallo' }, b), { fill: sel, text: 'Hallo' });
  assert.deepEqual(fromRecorded({ name: 'click', selector: sel }, b), { click: sel });
  assert.deepEqual(fromRecorded({ name: 'select', selector: '#s', options: ['draft'] }, b), { select: '#s', value: 'draft' });
  assert.deepEqual(fromRecorded({ name: 'setInputFiles', selector: '#f', files: ['/Users/x/Desktop/pagina.jpg'] }, b), { upload: '#f', file: 'pagina.jpg' });
  assert.equal(fromRecorded({ name: 'openPage', url: 'about:blank' }, b), null);
  for (const a of [{ goto: '/x' }, { fill: sel, text: 'x' }, { upload: '#f', file: 'pagina.jpg' }]) assert.equal(actionError(a, b), '');
});

test('leidraad check CLI: example passes, broken file fails with the schema error', async () => {
  const { spawnSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const cli = new URL('../bin/leidraad.mjs', import.meta.url).pathname;
  const ok = spawnSync(process.execPath, [cli, 'check', new URL('../examples/voorbeeld-demo.json', import.meta.url).pathname], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  const bad = `${mkdtempSync(`${tmpdir()}/leidraad-`)}/kapot.json`;
  writeFileSync(bad, JSON.stringify({ id: 'kapot', title: 'x', sections: [{ title: 's', steps: [{ do: 'a', actions: [{ click: '' }] }] }] }));
  const no = spawnSync(process.execPath, [cli, 'check', bad], { encoding: 'utf8' });
  assert.equal(no.status, 1);
  assert.match(no.stdout, /fout: .*actions\[0\]/);
});

test('portable skill copy is in sync (npm run build:skill)', async () => {
  const { SKILL_FILES } = await import('../scripts/build-skill.mjs');
  const root = new URL('..', import.meta.url);
  for (const [from, to] of SKILL_FILES) {
    assert.ok(readFileSync(new URL(from, root)).equals(readFileSync(new URL(to, root))), `${to} is verouderd: npm run build:skill`);
  }
});

test('secretFields lists blank secret fills with the keys Rust fills in', () => {
  const doc = {
    contexts: [{ id: 'A', label: 'beheer', setup: [{ goto: '/login' }, { fill: { label: 'Wachtwoord' }, text: '', secret: true }] }],
    sections: [{ title: 'S', steps: [{ do: 'x', actions: [{ fill: 'pw', text: 'al ingevuld', secret: true }, { fill: 'pw2', text: '', secret: true }] }] }],
  };
  assert.deepEqual(secretFields(doc).map((f) => [f.key, f.where]), [['setup/A/1', 'inloggen A (beheer)'], ['0/0/1', 'S · stap 1']]);
  assert.deepEqual(secretFields({}), []);
});

test('hover is a target action', () => {
  assert.equal(actionError({ hover: { role: 'link', name: 'Inhoud' } }), '');
  assert.match(actionError({ hover: '' }), /^hover:/);
});
