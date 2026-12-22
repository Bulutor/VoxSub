/**
 * Calibration draft storage.
 *
 * `work/translation.json`     current draft (what the editor and export read)
 * `work/translation.machine.json` immutable machine draft (used for the diff)
 *
 * Both files share one schema so the diff can compare cue ids directly.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  assignInitialCueTracks,
  hydrateCuePlacement,
  normalizeCueLayer,
  normalizeCuePosition,
  normalizeSubtitleStyle,
} from './subtitle-style.mjs';

export const TRANSLATION_SCHEMA_VERSION = 3;
const MAX_CUES = 20000;
const MAX_TEXT = 20000;

function toMs(value) {
  const ms = Math.round(Number(value));
  return Number.isFinite(ms) ? Math.max(0, ms) : 0;
}

function cleanText(value, max = MAX_TEXT) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .slice(0, max);
}

function cleanFlag(flag) {
  const code = String(flag?.code ?? '').trim().slice(0, 64);
  if (!code) return null;
  return { code, detail: String(flag?.detail ?? '').slice(0, 500) };
}

function cleanFlagList(flags) {
  return Array.isArray(flags) ? flags.map(cleanFlag).filter(Boolean) : [];
}

function cleanStringList(values, max = 8, length = 48) {
  return Array.isArray(values)
    ? values.map((value) => String(value).slice(0, length)).slice(0, max)
    : [];
}

function cleanReview(review) {
  if (!review || typeof review !== 'object') return null;
  const similarity = Number(review.similarity);
  const judge = review.judge && typeof review.judge === 'object'
    ? {
      model: review.judge.model ? String(review.judge.model).slice(0, 100) : null,
      verdict: review.judge.verdict ? String(review.judge.verdict).slice(0, 32) : null,
      reason: review.judge.reason ? String(review.judge.reason).slice(0, 500) : null,
    }
    : null;
  return {
    selected: Boolean(review.selected),
    reasons: Array.isArray(review.reasons) ? review.reasons.map((item) => String(item).slice(0, 48)).slice(0, 8) : [],
    riskReasons: cleanStringList(review.riskReasons),
    model: review.model ? String(review.model).slice(0, 100) : null,
    draftFlags: cleanFlagList(review.draftFlags),
    candidateText: review.candidateText == null ? null : cleanText(review.candidateText, 8000),
    candidateFlags: cleanFlagList(review.candidateFlags),
    similarity: Number.isFinite(similarity) ? similarity : null,
    outcome: review.outcome ? String(review.outcome).slice(0, 64) : null,
    judge,
  };
}

export function sanitizeCue(cue, index = 0) {
  const source = cue && typeof cue === 'object' ? cue : {};
  const id = typeof source.id === 'string' && source.id.trim()
    ? source.id.trim().slice(0, 80)
    : `c${index + 1}`;
  const position = normalizeCuePosition(source.position);
  return {
    id,
    startMs: toMs(source.startMs),
    endMs: toMs(source.endMs),
    sourceText: cleanText(source.sourceText),
    targetText: cleanText(source.targetText),
    draftText: cleanText(source.draftText),
    flags: cleanFlagList(source.flags),
    reviewed: Boolean(source.reviewed),
    edited: Boolean(source.edited),
    fallback: Boolean(source.fallback),
    riskReasons: cleanStringList(source.riskReasons),
    review: cleanReview(source.review),
    ...(position ? { position } : {}),
    layer: normalizeCueLayer(source.layer),
  };
}

export function sanitizeCues(cues) {
  if (!Array.isArray(cues)) throw new Error('cues must be an array');
  if (cues.length > MAX_CUES) throw new Error(`too many cues: ${cues.length} > ${MAX_CUES}`);
  const used = new Set();
  return cues.map((cue, index) => {
    const next = sanitizeCue(cue, index);
    if (used.has(next.id)) {
      let suffix = 2;
      while (used.has(`${next.id}-${suffix}`)) suffix++;
      next.id = `${next.id}-${suffix}`;
    }
    used.add(next.id);
    return next;
  });
}

/** Sorted copy for SRT/video export; overlaps stay allowed. */
export function sortedCuesForExport(cues) {
  return [...cues].sort((a, b) => (
    a.startMs - b.startMs
    || a.endMs - b.endMs
    || String(a.id).localeCompare(String(b.id))
  ));
}

export function summarizeTranslation(cues) {
  const summary = {
    total: cues.length,
    empty: 0,
    edited: 0,
    flagged: 0,
    fallback: 0,
    flagCounts: {},
  };
  for (const cue of cues) {
    if (!String(cue.targetText ?? '').trim()) summary.empty++;
    if (cue.edited) summary.edited++;
    if (cue.fallback) summary.fallback++;
    const flags = Array.isArray(cue.flags) ? cue.flags : [];
    if (flags.length) summary.flagged++;
    for (const flag of flags) {
      summary.flagCounts[flag.code] = (summary.flagCounts[flag.code] ?? 0) + 1;
    }
  }
  return summary;
}

export function translationPaths(jobDir) {
  const work = path.join(jobDir, 'work');
  return {
    work,
    current: path.join(work, 'translation.json'),
    machine: path.join(work, 'translation.machine.json'),
    prepared: path.join(work, 'prepared.json'),
  };
}

export function writeJsonAtomic(file, data) {
  const tmp = `${file}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.rmSync(file, { force: true });
  fs.renameSync(tmp, file);
}

export function createTranslationDraft(jobDir, doc) {
  const paths = translationPaths(jobDir);
  const style = normalizeSubtitleStyle(doc.style, {
    lang: doc.targetLang,
    preset: doc.options?.stylePreset,
  });
  const rawCues = doc.cues ?? [];
  const hasExplicitTrack = rawCues.some((cue) => cue && cue.layer !== undefined && cue.layer !== null);
  const initialTracks = hasExplicitTrack ? null : assignInitialCueTracks(rawCues);
  const cues = sanitizeCues(rawCues).map((cue, index) => hydrateCuePlacement(
    initialTracks ? { ...cue, layer: initialTracks[index] } : cue,
    style,
  ));
  const base = {
    schemaVersion: TRANSLATION_SCHEMA_VERSION,
    jobId: doc.jobId,
    createdAt: doc.createdAt ?? new Date().toISOString(),
    input: doc.input,
    sourceLang: doc.sourceLang,
    targetLang: doc.targetLang,
    subtitleSource: doc.subtitleSource,
    durationMs: toMs(doc.durationMs),
    summary: summarizeTranslation(cues),
    machineSummary: doc.machineSummary ?? null,
    layout: doc.layout ?? null,
    warnings: Array.isArray(doc.warnings) ? doc.warnings : [],
    options: doc.options ?? {},
    style,
    cues,
  };
  writeJsonAtomic(paths.machine, {
    ...base,
    machine: true,
    cues: cues.map((cue) => ({ ...cue, edited: false })),
  });
  writeJsonAtomic(paths.current, { ...base, updatedAt: base.createdAt });
  return base;
}

export function readTranslationDraft(jobDir) {
  const paths = translationPaths(jobDir);
  if (!fs.existsSync(paths.current)) throw new Error('translation draft not found');
  const doc = JSON.parse(fs.readFileSync(paths.current, 'utf8'));
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.cues)) {
    throw new Error('translation draft is invalid');
  }
  const previousVersion = Number(doc.schemaVersion) || 0;
  doc.style = normalizeSubtitleStyle(doc.style, {
    lang: doc.targetLang,
    preset: doc.options?.stylePreset,
  });
  const rawCues = doc.cues;
  const initialTracks = previousVersion < TRANSLATION_SCHEMA_VERSION
    ? assignInitialCueTracks(rawCues)
    : null;
  doc.cues = sanitizeCues(rawCues).map((cue, index) => hydrateCuePlacement(
    initialTracks ? { ...cue, layer: initialTracks[index] } : cue,
    doc.style,
  ));
  doc.schemaVersion = TRANSLATION_SCHEMA_VERSION;
  doc.summary = summarizeTranslation(doc.cues);
  return doc;
}

/**
 * Save the calibration draft. `style` is optional so callers that only change
 * cue text (for example AI review import) keep the task's current style.
 */
export function saveTranslationDraft(jobDir, cues, style = undefined) {
  const doc = readTranslationDraft(jobDir);
  const nextStyle = style === undefined
    ? doc.style
    : normalizeSubtitleStyle(style, {
      lang: doc.targetLang,
      preset: doc.options?.stylePreset,
    });
  const clean = sanitizeCues(cues).map((cue) => hydrateCuePlacement(cue, nextStyle));
  const next = {
    ...doc,
    updatedAt: new Date().toISOString(),
    cues: clean,
    style: nextStyle,
    summary: summarizeTranslation(clean),
  };
  writeJsonAtomic(translationPaths(jobDir).current, next);
  return next;
}

export function readMachineDraft(jobDir) {
  const file = translationPaths(jobDir).machine;
  if (!fs.existsSync(file)) return null;
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    return doc && Array.isArray(doc.cues) ? doc : null;
  } catch {
    return null;
  }
}

/**
 * Compare the current draft with the machine draft by cue id.
 * split -> added + edited; merge/delete -> removed.
 */
export function diffAgainstMachine(currentCues, machineCues) {
  const diff = { edited: 0, timeAdjusted: 0, added: 0, removed: 0 };
  const machineById = new Map((machineCues ?? []).map((cue) => [cue.id, cue]));
  const currentIds = new Set();
  for (const cue of currentCues ?? []) {
    currentIds.add(cue.id);
    const base = machineById.get(cue.id);
    if (!base) {
      diff.added++;
      continue;
    }
    if (base.targetText !== cue.targetText || base.sourceText !== cue.sourceText) diff.edited++;
    if (base.startMs !== cue.startMs || base.endMs !== cue.endMs) diff.timeAdjusted++;
  }
  for (const cue of machineCues ?? []) {
    if (!currentIds.has(cue.id)) diff.removed++;
  }
  return diff;
}

export function validateForExport(cues, { allowEmpty = false } = {}) {
  const errors = [];
  if (!Array.isArray(cues) || !cues.length) errors.push('没有可导出的字幕');
  (cues ?? []).forEach((cue, index) => {
    const label = `第 ${index + 1} 条`;
    if (!Number.isFinite(cue.startMs) || !Number.isFinite(cue.endMs)) {
      errors.push(`${label}时间无效`);
      return;
    }
    if (cue.endMs <= cue.startMs) errors.push(`${label}结束时间必须大于开始时间`);
    if (!allowEmpty && !String(cue.targetText ?? '').trim()) errors.push(`${label}译文为空`);
  });
  return errors;
}

export function readPrepared(jobDir) {
  const file = translationPaths(jobDir).prepared;
  if (!fs.existsSync(file)) throw new Error('job preparation is missing');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
