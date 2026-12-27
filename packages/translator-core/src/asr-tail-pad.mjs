/**
 * Keep each subtitle visible briefly after the last word ends.
 *
 * Word-level timestamps stop at the last token's DTW boundary, usually before
 * the final syllable's release/decay finishes. Boundary calibration only trims
 * long overhangs; it does not add a hold to already tight cues. This pass adds
 * a consistent readable hold to every final source cue, optionally following
 * the fine VAD tail a little further, without ever crossing the next cue.
 */

import fs from 'node:fs';
import path from 'node:path';
import { parseSrt, serializeSrt } from './srt.mjs';

export const DEFAULT_TAIL_PAD = Object.freeze({
  postRollMs: 120,
  nextGapGuardMs: 50,
  maxVadExtraMs: 300,
});

function nonNegative(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/**
 * Pure tail padding.
 *
 * - Cue with no overlapping VAD speech (e.g. rescued under music): word end + postRollMs.
 * - Word end at/before VAD tail: follow the VAD tail up to `maxVadExtraMs` beyond
 *   the word end, then add `postRollMs`.
 * - Cue already ended after the VAD tail (boundary calibration already trimmed to
 *   tail + postRoll): leave it unchanged; never add a second hold.
 * - Always capped by next cue start - nextGapGuardMs and the media duration.
 *
 * @param {{startMs:number,endMs:number,text?:string,index?:number}[]} cues
 * @param {{startMs:number,endMs:number}[]} speechSpans fine-grained VAD spans
 * @param {{postRollMs?:number,nextGapGuardMs?:number,maxVadExtraMs?:number,durationMs?:number|null}} options
 */
export function applyTailPadding(cues, speechSpans = [], options = {}) {
  const postRollMs = nonNegative(options.postRollMs, DEFAULT_TAIL_PAD.postRollMs);
  const nextGapGuardMs = nonNegative(options.nextGapGuardMs, DEFAULT_TAIL_PAD.nextGapGuardMs);
  const maxVadExtraMs = nonNegative(options.maxVadExtraMs, DEFAULT_TAIL_PAD.maxVadExtraMs);
  const mediaEnd = Number.isFinite(Number(options.durationMs)) && Number(options.durationMs) > 0
    ? Number(options.durationMs)
    : Infinity;
  const spans = (Array.isArray(speechSpans) ? speechSpans : [])
    .map((span) => ({ startMs: Number(span?.startMs), endMs: Number(span?.endMs) }))
    .filter((span) => Number.isFinite(span.startMs) && Number.isFinite(span.endMs) && span.endMs > span.startMs && span.startMs >= 0)
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const list = Array.isArray(cues) ? cues : [];
  const out = [];
  const changes = [];
  let addedMs = 0;
  let vadExtended = 0;
  let skippedNoRoom = 0;

  for (let i = 0; i < list.length; i++) {
    const cue = list[i];
    const startMs = Number(cue?.startMs);
    const endMs = Number(cue?.endMs);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      out.push(cue);
      continue;
    }
    let vadEndMs = null;
    for (const span of spans) {
      if (span.endMs <= startMs) continue;
      if (span.startMs >= endMs) break;
      vadEndMs = vadEndMs == null ? span.endMs : Math.max(vadEndMs, span.endMs);
    }

    let desiredEndMs;
    let reason;
    if (vadEndMs != null && endMs <= vadEndMs) {
      desiredEndMs = Math.max(
        endMs + postRollMs,
        Math.min(vadEndMs + postRollMs, endMs + maxVadExtraMs),
      );
      reason = 'word-plus-vad';
    } else if (vadEndMs != null) {
      // The boundary-trim stage already applied tail + postRoll, or the last
      // word legitimately ends after the detected speech (breath, music, ...).
      desiredEndMs = endMs;
      reason = 'already-at-vad-tail';
    } else {
      desiredEndMs = endMs + postRollMs;
      reason = 'word-only';
    }

    const nextStartMs = i + 1 < list.length ? Number(list[i + 1]?.startMs) : Infinity;
    const nextLimitMs = Number.isFinite(nextStartMs) ? nextStartMs - nextGapGuardMs : Infinity;
    const newEndMs = Math.round(Math.min(desiredEndMs, nextLimitMs, mediaEnd));
    if (newEndMs <= endMs) {
      if (desiredEndMs > endMs) skippedNoRoom++;
      out.push(cue);
      continue;
    }
    out.push({ ...cue, endMs: newEndMs });
    if (reason === 'word-plus-vad') vadExtended++;
    addedMs += newEndMs - endMs;
    changes.push({
      index: cue.index ?? i + 1,
      text: cue.text ?? '',
      endMsBefore: endMs,
      endMsAfter: newEndMs,
      addedMs: newEndMs - endMs,
      vadEndMs,
      reason,
    });
  }

  return {
    cues: out,
    changes,
    summary: {
      total: list.length,
      adjusted: changes.length,
      addedMs,
      vadExtended,
      skippedNoRoom,
      settings: { postRollMs, nextGapGuardMs, maxVadExtraMs },
    },
  };
}

/**
 * Read a source SRT, add tail holds and write the SRT + report. A backup is
 * created only when at least one cue changes.
 */
export function padAsrTails({
  srtPath,
  workDir,
  speechSpans = [],
  durationMs = null,
  postRollMs = DEFAULT_TAIL_PAD.postRollMs,
  nextGapGuardMs = DEFAULT_TAIL_PAD.nextGapGuardMs,
  maxVadExtraMs = DEFAULT_TAIL_PAD.maxVadExtraMs,
}) {
  const before = fs.readFileSync(srtPath, 'utf8');
  const cues = parseSrt(before);
  const result = applyTailPadding(cues, speechSpans, {
    durationMs,
    postRollMs,
    nextGapGuardMs,
    maxVadExtraMs,
  });
  const summary = {
    enabled: true,
    method: 'vad-tail-hold',
    ...result.summary,
    applied: result.changes.length > 0,
  };
  fs.mkdirSync(workDir, { recursive: true });
  if (result.changes.length) {
    const rawCopy = path.join(path.dirname(srtPath), 'original.asr.pre-tail-pad.srt');
    if (!fs.existsSync(rawCopy)) fs.writeFileSync(rawCopy, before, 'utf8');
    fs.writeFileSync(srtPath, serializeSrt(result.cues), 'utf8');
  }
  fs.writeFileSync(
    path.join(workDir, 'report.json'),
    JSON.stringify({ ...summary, changes: result.changes }, null, 2),
    'utf8',
  );
  return summary;
}
