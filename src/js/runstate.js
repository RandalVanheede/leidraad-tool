// State machine for a live run / rehearsal. Pure: every function takes the
// current state and returns a new one; `now` is passed in (ms) so tests are exact.
import { RUN_SCHEMA } from './schema.js';

export function createRunState(doc, runMode, now) {
  return {
    leidraadId: doc.id,
    runMode, // 'rehearsal' | 'live'
    runStartedAt: now,
    mode: 'step', // 'step' | 'end' (section done, waiting) | 'finished'
    sectionIndex: 0,
    stepIndex: 0,
    maxStep: 0,
    sectionStartedAt: now,
    pausedAt: null,
    pausedMs: 0,
    results: [],
    marks: [],
  };
}

export function elapsedSec(st, now) {
  const end = st.pausedAt ?? now;
  return Math.max(0, (end - st.sectionStartedAt - st.pausedMs) / 1000);
}

// gapMs: time the run was interrupted (or the app was down), not counted.
export function totalElapsedSec(st, now) {
  return Math.max(0, (now - st.runStartedAt - (st.gapMs ?? 0)) / 1000);
}

export function pause(st, now) {
  return st.pausedAt === null ? { ...st, pausedAt: now } : st;
}

export function resume(st, now) {
  return st.pausedAt === null ? st : { ...st, pausedMs: st.pausedMs + (now - st.pausedAt), pausedAt: null };
}

export function nextStep(st, doc, now) {
  if (st.mode !== 'step') return st;
  const last = doc.sections[st.sectionIndex].steps.length - 1;
  if (st.stepIndex >= last) return endSection(st, doc, now);
  const stepIndex = st.stepIndex + 1;
  return { ...st, stepIndex, maxStep: Math.max(st.maxStep, stepIndex) };
}

export function prevStep(st) {
  if (st.mode !== 'step' || st.stepIndex === 0) return st;
  return { ...st, stepIndex: st.stepIndex - 1 };
}

// Close the current section: freeze its time, record the result.
export function endSection(st, doc, now) {
  if (st.mode !== 'step') return st;
  const sec = doc.sections[st.sectionIndex];
  const frozen = pause(st, now);
  const result = {
    id: sec.id,
    title: sec.title,
    plannedSec: (sec.minutes || 0) * 60,
    actualSec: Math.round(elapsedSec(frozen, now)),
    stepsDone: sec.steps.length ? Math.min(sec.steps.length, st.maxStep + 1) : 0,
    stepsTotal: sec.steps.length,
  };
  const results = st.results.filter((r) => r.id !== sec.id).concat(result);
  const isLast = st.sectionIndex >= doc.sections.length - 1;
  return { ...frozen, results, mode: isLast ? 'finished' : 'end' };
}

// "Toch nog verder in deze sectie": unfreeze the clock.
export function reopenSection(st, now) {
  if (st.mode !== 'end') return st;
  return { ...resume(st, now), mode: 'step' };
}

export function startNextSection(st, doc, now) {
  if (st.mode !== 'end' || st.sectionIndex >= doc.sections.length - 1) return st;
  return {
    ...st,
    mode: 'step',
    sectionIndex: st.sectionIndex + 1,
    stepIndex: 0,
    maxStep: 0,
    sectionStartedAt: now,
    pausedAt: null,
    pausedMs: 0,
  };
}

/**
 * Continues an interrupted run from its saved state. `savedAt` is when it was last
 * saved: the time until `now` counts for neither the section nor the run.
 */
export function restoreRun(saved, doc, savedAt, now) {
  const ints = ['sectionIndex', 'stepIndex', 'maxStep', 'runStartedAt', 'sectionStartedAt', 'pausedMs'];
  if (!saved || !ints.every((k) => Number.isInteger(saved[k]) && saved[k] >= 0) || !Array.isArray(saved.results)
    || !Array.isArray(saved.marks) || !['step', 'end'].includes(saved.mode) || !Number.isFinite(savedAt)) {
    throw new Error('Deze run kan niet hervat worden');
  }
  // The leidraad may have changed since: stay inside it.
  const sectionIndex = Math.min(saved.sectionIndex, doc.sections.length - 1);
  const steps = doc.sections[sectionIndex].steps.length;
  let st = {
    ...saved,
    runMode: saved.runMode === 'live' ? 'live' : 'rehearsal',
    sectionIndex,
    stepIndex: Math.min(saved.stepIndex, Math.max(0, steps - 1)),
    gapMs: (saved.gapMs ?? 0) + Math.max(0, now - savedAt),
  };
  if (st.mode === 'end' && sectionIndex >= doc.sections.length - 1) st.mode = 'finished';
  // A running section clock stopped at the last save; a paused one stays paused.
  if (st.mode === 'step' && st.pausedAt === null) st = resume({ ...st, pausedAt: Math.min(savedAt, now) }, now);
  return st;
}

export function addMark(st, doc, now, text = '') {
  const sec = doc.sections[st.sectionIndex];
  return {
    ...st,
    marks: st.marks.concat({ at: Math.round(totalElapsedSec(st, now)), sectionId: sec.id, stepIndex: st.stepIndex, text }),
  };
}

export function toRunRecord(st, doc, now) {
  const byId = new Map(st.results.map((r) => [r.id, r]));
  return {
    schema: RUN_SCHEMA,
    leidraadId: doc.id,
    title: doc.title,
    mode: st.runMode,
    complete: st.mode === 'finished',
    startedAt: new Date(st.runStartedAt).toISOString(),
    endedAt: new Date(now).toISOString(),
    sections: doc.sections.map((s) => byId.get(s.id) ?? {
      id: s.id, title: s.title, plannedSec: (s.minutes || 0) * 60, actualSec: 0, stepsDone: 0, stepsTotal: s.steps.length, skipped: true,
    }),
    marks: st.marks,
  };
}
