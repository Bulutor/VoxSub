/**
 * Trim ASR subtitles back to their acoustic speech boundaries.
 *
 * Whisper timestamps are segment-level predictions: a cue often starts during
 * the silence before speech and keeps showing for seconds after the voice has
 * stopped. This module runs a fine-grained Silero VAD pass and removes only
 * the silent overhang at each cue's own edges, keeping a small lead-in and
 * hold time for readability. It never extends a cue, never merges or splits
 * cues, and leaves overlapping or speech-less cues untouched.
 *
 * All times are integer milliseconds; spans use `{ startMs, endMs }`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { scanSpeechSpans } from './asr.mjs';
import { mergeSpans } from './asr-coverage.mjs';
import { parseSrt, serializeSrt } from './srt.mjs';

export const DEFAULT_BOUNDARY_CALIBRATION = Object.freeze({
  // The subtitle should appear slightly before the voice and linger briefly
  // after it. Overhang beyond these allowances is what this pass removes.
  preRollMs: 80,
  postRollMs: 120,
  // Ignore tiny overhangs so normal timestamp jitter does not move cues.
  minTrimMs: 150,
  // Never trim a cue below this duration; a tiny blip is not worth a flicker.
  minDurationMs: 300,
  // A VAD chunk may start just before the next cue and mostly belong to it
  // (contiguous cues: the next sentence begins before the previous cue's
  // end). Ignore such a trailing chunk only when this cue holds at most this
  // much of it; a larger crossing chunk may be continuous speech that must
  // not be cut.
  maxCrossingOverlapMs: 250,
  // Finer than the coverage scan (500 ms silence, 400 ms padding). Without
  // the tighter padding VAD spans start/end hundreds of ms outside speech.
  vadMinSilenceMs: 120,
  vadSpeechPadMs: 30,
  // A lower threshold treats borderline sounds as speech (conservative: we
  // trim less), protecting soft word endings from being cut off.
  vadThreshold: 0.35,
});

function finiteMs(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function nonNegative(value, fallback) {
  const n = Number(value ?? fallback);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  const err = new Error('canceled');
  err.name = 'AbortError';
  throw err;
}

/**
 * Pure boundary refinement.
 *
 * @param {{startMs:number,endMs:number,text?:string,index?:number}[]} cues
 * @param {{startMs:number,endMs:number}[]} speech fine-grained VAD spans
 * @param {{preRollMs?:number,postRollMs?:number,minTrimMs?:number,minDurationMs?:number,maxCrossingOverlapMs?:number}} options
 * @returns {{cues:object[],changes:object[],summary:object}}
 */
export function refineCueBoundaries(cues, speech, options = {}) {
  const preRollMs = nonNegative(options.preRollMs, DEFAULT_BOUNDARY_CALIBRATION.preRollMs);
  const postRollMs = nonNegative(options.postRollMs, DEFAULT_BOUNDARY_CALIBRATION.postRollMs);
  const minTrimMs = nonNegative(options.minTrimMs, DEFAULT_BOUNDARY_CALIBRATION.minTrimMs);
  const minDurationMs = nonNegative(options.minDurationMs, DEFAULT_BOUNDARY_CALIBRATION.minDurationMs);
  const maxCrossingOverlapMs = nonNegative(
    options.maxCrossingOverlapMs,
    DEFAULT_BOUNDARY_CALIBRATION.maxCrossingOverlapMs,
  );
  const list = Array.isArray(cues) ? cues : [];
  const spans = mergeSpans(speech);
  const out = [];
  const changes = [];
  const skipped = { invalid: 0, overlap: 0, noSpeech: 0, ambiguous: 0, tooShort: 0, tight: 0 };
  let headTrimmed = 0;
  let tailTrimmed = 0;
  let trimmedMs = 0;

  for (let i = 0; i < list.length; i++) {
    const cue = list[i];
    const startMs = finiteMs(cue?.startMs);
    const endMs = finiteMs(cue?.endMs);
    if (startMs == null || endMs == null || endMs <= startMs) {
      out.push(cue);
      skipped.invalid++;
      continue;
    }
    // Overlapping neighbours make speech ownership ambiguous; leave them alone.
    const prevEnd = i > 0 ? finiteMs(list[i - 1]?.endMs) : null;
    const nextStart = i < list.length - 1 ? finiteMs(list[i + 1]?.startMs) : null;
    if ((prevEnd != null && prevEnd > startMs) || (nextStart != null && nextStart < endMs)) {
      out.push(cue);
      skipped.overlap++;
      continue;
    }

    // Speech portions that fall inside this cue. Internal pauses stay inside
    // the same cue; only the cue's first and last speech edges matter here.
    const inside = [];
    for (const span of spans) {
      if (span.endMs <= startMs) continue;
      if (span.startMs >= endMs) break;
      const portionStart = Math.max(span.startMs, startMs);
      const portionEnd = Math.min(span.endMs, endMs);
      if (portionEnd > portionStart) {
        inside.push({ startMs: portionStart, endMs: portionEnd, span });
      }
    }
    if (!inside.length) {
      out.push(cue);
      skipped.noSpeech++;
      continue;
    }

    // Trailing speech may really be the next sentence starting a little
    // before this cue's (too late) end. Attribute it to the next cue only when
    // most of that VAD chunk lies in the next cue and only a small piece of
    // it enters this cue; otherwise treat it as continuous speech and keep
    // the original end.
    let owned = inside;
    const lastPortion = inside[inside.length - 1];
    const nextCue = list[i + 1];
    const nextCueEnd = finiteMs(nextCue?.endMs);
    if (lastPortion.span.endMs > endMs && nextCueEnd != null && nextStart != null) {
      const insideMs = lastPortion.endMs - lastPortion.startMs;
      const nextOverlapMs = Math.min(lastPortion.span.endMs, nextCueEnd)
        - Math.max(lastPortion.span.startMs, nextStart);
      if (nextOverlapMs > insideMs && insideMs <= maxCrossingOverlapMs) {
        owned = inside.slice(0, -1);
      }
    }
    if (!owned.length) {
      out.push(cue);
      skipped.ambiguous++;
      continue;
    }

    const speechStartMs = inside[0].startMs;
    const speechEndMs = owned[owned.length - 1].endMs;
    const headTrimMs = speechStartMs - preRollMs - startMs;
    const tailTrimMs = endMs - (speechEndMs + postRollMs);
    const trimHead = headTrimMs >= minTrimMs;
    const trimTail = tailTrimMs >= minTrimMs;
    if (!trimHead && !trimTail) {
      out.push(cue);
      skipped.tight++;
      continue;
    }
    const trimmedStartMs = trimHead ? speechStartMs - preRollMs : startMs;
    const trimmedEndMs = trimTail ? speechEndMs + postRollMs : endMs;
    if (trimmedEndMs - trimmedStartMs < minDurationMs) {
      out.push(cue);
      skipped.tooShort++;
      continue;
    }

    const trimmedHeadMs = trimmedStartMs - startMs;
    const trimmedTailMs = endMs - trimmedEndMs;
    out.push({ ...cue, startMs: trimmedStartMs, endMs: trimmedEndMs });
    if (trimHead) headTrimmed++;
    if (trimTail) tailTrimmed++;
    trimmedMs += trimmedHeadMs + trimmedTailMs;
    changes.push({
      index: cue.index ?? i + 1,
      startMsBefore: startMs,
      endMsBefore: endMs,
      startMsAfter: trimmedStartMs,
      endMsAfter: trimmedEndMs,
      trimmedHeadMs,
      trimmedTailMs,
      speechStartMs,
      speechEndMs,
      text: cue.text ?? '',
    });
  }

  return {
    cues: out,
    changes,
    summary: {
      total: list.length,
      changed: changes.length,
      headTrimmed,
      tailTrimmed,
      trimmedMs,
      skipped,
    },
  };
}

/**
 * Scan the media with fine-grained VAD, trim all ASR cues in `srtPath` and
 * write a diagnostic report. The pre-trim SRT is kept once.
 *
 * @param {{
 *   input:string,
 *   srtPath:string,
 *   workDir:string,
 *   python?:string,
 *   worker?:string,
 *   signal?:AbortSignal,
 *   preRollMs?:number,
 *   postRollMs?:number,
 *   minTrimMs?:number,
 *   minDurationMs?:number,
 *   vadMinSilenceMs?:number,
 *   vadSpeechPadMs?:number,
 *   vadThreshold?:number,
 *   maxCrossingOverlapMs?:number,
 * }} opts
 */
export async function calibrateAsrBoundaries({
  input,
  srtPath,
  workDir,
  python,
  worker,
  signal,
  preRollMs,
  postRollMs,
  minTrimMs,
  minDurationMs,
  vadMinSilenceMs,
  vadSpeechPadMs,
  vadThreshold,
  maxCrossingOverlapMs,
}) {
  throwIfAborted(signal);
  const defaults = DEFAULT_BOUNDARY_CALIBRATION;
  const settings = {
    preRollMs: nonNegative(preRollMs, defaults.preRollMs),
    postRollMs: nonNegative(postRollMs, defaults.postRollMs),
    minTrimMs: nonNegative(minTrimMs, defaults.minTrimMs),
    minDurationMs: nonNegative(minDurationMs, defaults.minDurationMs),
    vadMinSilenceMs: nonNegative(vadMinSilenceMs, defaults.vadMinSilenceMs),
    vadSpeechPadMs: nonNegative(vadSpeechPadMs, defaults.vadSpeechPadMs),
    maxCrossingOverlapMs: nonNegative(maxCrossingOverlapMs, defaults.maxCrossingOverlapMs),
  };
  const threshold = Number(vadThreshold ?? defaults.vadThreshold);
  settings.vadThreshold = Number.isFinite(threshold) ? threshold : defaults.vadThreshold;

  const before = fs.readFileSync(srtPath, 'utf8');
  const cues = parseSrt(before);
  fs.mkdirSync(workDir, { recursive: true });
  const scan = await scanSpeechSpans({
    input,
    output: path.join(workDir, 'speech.json'),
    python,
    worker,
    signal,
    minSilenceMs: settings.vadMinSilenceMs,
    speechPadMs: settings.vadSpeechPadMs,
    threshold: settings.vadThreshold,
  });
  throwIfAborted(signal);
  const speech = Array.isArray(scan.speech) ? scan.speech : [];
  const refined = refineCueBoundaries(cues, speech, settings);
  const summary = {
    enabled: true,
    method: 'vad-boundary-trim',
    settings,
    durationMs: Number(scan.durationMs) || null,
    speechSpans: speech.length,
    ...refined.summary,
    applied: refined.changes.length > 0,
  };

  if (refined.changes.length) {
    const rawCopy = path.join(path.dirname(srtPath), 'original.asr.pre-boundary.srt');
    if (!fs.existsSync(rawCopy)) fs.writeFileSync(rawCopy, before, 'utf8');
    fs.writeFileSync(srtPath, serializeSrt(refined.cues), 'utf8');
  }
  fs.writeFileSync(
    path.join(workDir, 'report.json'),
    JSON.stringify({ ...summary, changes: refined.changes }, null, 2),
    'utf8',
  );
  return summary;
}
