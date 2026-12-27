/**
 * Blind-spot rescue for speech that VAD never flagged.
 *
 * Music and sound effects can make Silero VAD drop quiet speech entirely, so
 * the VAD-guided gap fill never sees it. This pass looks at long spans with
 * no subtitle at all, re-transcribes overlapping windows with `vadFilter:false`
 * and only accepts segments that pass confidence and language-script checks.
 */

import fs from 'node:fs';
import path from 'node:path';
import { parseSrt, serializeSrt } from './srt.mjs';
import { transcribe } from './asr.mjs';
import { extractAudioSegment } from './ffmpeg.mjs';
import { DEFAULT_RECOVERY_THRESHOLDS, evaluateRecoverySegment } from './asr-quality.mjs';

export const DEFAULT_GAP_RESCUE = Object.freeze({
  minGapMs: 5_000,
  windowMs: 12_000,
  strideMs: 10_000,
  mergeGapMs: 250,
  maxMergedMs: 8_000,
});

function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  const err = new Error('canceled');
  err.name = 'AbortError';
  throw err;
}

function overlapMs(a, b) {
  return Math.max(0, Math.min(a.endMs, b.endMs) - Math.max(a.startMs, b.startMs));
}

function joinSubtitleText(a, b, language) {
  const base = String(language ?? '').toLowerCase().split(/[-_]/)[0];
  const separator = base === 'zh' || base === 'ja' ? '' : ' ';
  return `${String(a).trim()}${separator}${String(b).trim()}`.trim();
}

function candidateScore(candidate) {
  const avg = Number.isFinite(Number(candidate.avgLogprob)) ? Number(candidate.avgLogprob) : -1;
  const noSpeech = Number.isFinite(Number(candidate.noSpeechProb)) ? Number(candidate.noSpeechProb) : 0;
  return avg - noSpeech;
}

/** Spans with no subtitle for at least `minGapMs` (including file head/tail). */
export function planCoverageGaps(cues, durationMs, { minGapMs = DEFAULT_GAP_RESCUE.minGapMs } = {}) {
  const limit = Number.isFinite(Number(durationMs)) ? Math.max(0, Number(durationMs)) : null;
  const sorted = (Array.isArray(cues) ? cues : [])
    .filter((cue) => Number.isFinite(Number(cue?.startMs)) && Number.isFinite(Number(cue?.endMs)))
    .map((cue) => ({ startMs: Number(cue.startMs), endMs: Number(cue.endMs) }))
    .sort((a, b) => a.startMs - b.startMs);
  const gaps = [];
  let cursor = 0;
  for (const cue of sorted) {
    if (cue.startMs - cursor >= minGapMs) gaps.push({ startMs: cursor, endMs: cue.startMs, durationMs: cue.startMs - cursor });
    cursor = Math.max(cursor, cue.endMs);
  }
  if (limit != null && limit - cursor >= minGapMs) gaps.push({ startMs: cursor, endMs: limit, durationMs: limit - cursor });
  return gaps;
}

/** Overlapping transcription windows covering every planned gap. */
export function planRescueWindows(gaps, {
  windowMs = DEFAULT_GAP_RESCUE.windowMs,
  strideMs = DEFAULT_GAP_RESCUE.strideMs,
} = {}) {
  const windows = [];
  const length = Math.max(1_000, Number(windowMs) || DEFAULT_GAP_RESCUE.windowMs);
  const stride = Math.max(500, Math.min(length, Number(strideMs) || DEFAULT_GAP_RESCUE.strideMs));
  for (const gap of gaps ?? []) {
    for (let startMs = gap.startMs; startMs < gap.endMs; startMs += stride) {
      const endMs = Math.min(gap.endMs, startMs + length);
      windows.push({ gapStartMs: gap.startMs, gapEndMs: gap.endMs, startMs, endMs });
      if (endMs >= gap.endMs) break;
    }
  }
  return windows;
}

/**
 * Filter, dedupe and join raw re-transcribed candidates.
 * Pure: callers pass already-absolute times (ms).
 */
export function selectRescueCues({
  candidates,
  existingCues = [],
  language,
  thresholds = DEFAULT_RECOVERY_THRESHOLDS,
  mergeGapMs = DEFAULT_GAP_RESCUE.mergeGapMs,
  maxMergedMs = DEFAULT_GAP_RESCUE.maxMergedMs,
}) {
  const accepted = [];
  const rejected = [];
  for (const candidate of candidates ?? []) {
    const verdict = evaluateRecoverySegment({
      text: candidate.text,
      avg_logprob: candidate.avgLogprob,
      no_speech_prob: candidate.noSpeechProb,
      compression_ratio: candidate.compressionRatio,
    }, language, thresholds);
    if (!verdict.ok) {
      rejected.push({ ...candidate, reasons: verdict.reasons });
      continue;
    }
    if ((existingCues ?? []).some((cue) => overlapMs(cue, candidate) > 0)) {
      rejected.push({ ...candidate, reasons: ['overlaps_cue'] });
      continue;
    }
    accepted.push({ ...candidate });
  }

  accepted.sort((a, b) => a.startMs - b.startMs || b.endMs - a.endMs);
  const unique = [];
  for (const candidate of accepted) {
    const index = unique.findIndex((kept) => overlapMs(kept, candidate) > 0);
    if (index < 0) {
      unique.push(candidate);
    } else {
      const kept = unique[index];
      const longer = candidate.endMs - candidate.startMs > kept.endMs - kept.startMs;
      if (candidateScore(candidate) > candidateScore(kept) || (candidateScore(candidate) === candidateScore(kept) && longer)) {
        unique[index] = candidate;
      }
    }
  }

  const merged = [];
  for (const candidate of unique) {
    const last = merged[merged.length - 1];
    if (last
      && candidate.startMs - last.endMs <= mergeGapMs
      && candidate.endMs - last.startMs <= maxMergedMs) {
      last.text = joinSubtitleText(last.text, candidate.text, language);
      last.endMs = Math.max(last.endMs, candidate.endMs);
      last.mergedSegments = (last.mergedSegments ?? 1) + 1;
    } else {
      merged.push({ ...candidate });
    }
  }
  return { accepted: merged, rejected };
}

function absoluteSegment(segment, windowStartMs) {
  const words = (Array.isArray(segment?.words) ? segment.words : [])
    .filter((word) => Number.isFinite(Number(word?.start)) && Number.isFinite(Number(word?.end))
      && Number(word.end) > Number(word.start));
  if (words.length) {
    return {
      startMs: windowStartMs + Math.round(Number(words[0].start) * 1000),
      endMs: windowStartMs + Math.round(Number(words[words.length - 1].end) * 1000),
    };
  }
  return {
    startMs: windowStartMs + Math.round(Number(segment?.start) * 1000),
    endMs: windowStartMs + Math.round(Number(segment?.end) * 1000),
  };
}

/**
 * Re-transcribe long uncovered spans with VAD disabled and add the confident,
 * script-consistent speech that was missed. Writes a report under workDir.
 */
export async function rescueUncoveredGaps({
  input,
  srtPath,
  workDir,
  durationMs,
  language,
  model,
  device,
  computeType,
  python,
  worker,
  modelDir,
  persistent = true,
  signal,
  minGapMs = DEFAULT_GAP_RESCUE.minGapMs,
  windowMs = DEFAULT_GAP_RESCUE.windowMs,
  strideMs = DEFAULT_GAP_RESCUE.strideMs,
  mergeGapMs = DEFAULT_GAP_RESCUE.mergeGapMs,
  maxMergedMs = DEFAULT_GAP_RESCUE.maxMergedMs,
  thresholds = DEFAULT_RECOVERY_THRESHOLDS,
  onProgress,
  transcribeImpl = transcribe,
  extractImpl = extractAudioSegment,
}) {
  throwIfAborted(signal);
  const before = fs.readFileSync(srtPath, 'utf8');
  const cues = parseSrt(before);
  const gaps = planCoverageGaps(cues, durationMs, { minGapMs });
  const windows = planRescueWindows(gaps, { windowMs, strideMs });
  fs.mkdirSync(workDir, { recursive: true });
  const candidates = [];
  const windowRecords = [];
  const errors = [];

  for (let index = 0; index < windows.length; index++) {
    throwIfAborted(signal);
    const window = windows[index];
    const stem = `rescue-${String(index + 1).padStart(2, '0')}`;
    const wav = path.join(workDir, `${stem}.wav`);
    const out = path.join(workDir, `${stem}.srt`);
    try {
      await extractImpl({
        input,
        startMs: window.startMs,
        endMs: window.endMs,
        out: wav,
        signal,
      });
      throwIfAborted(signal);
      const result = await transcribeImpl({
        input: wav,
        output: out,
        model,
        device,
        computeType,
        python,
        worker,
        modelDir,
        persistent,
        language,
        vadFilter: false,
        wordTimestamps: true,
        signal,
      });
      const segments = Array.isArray(result?.segments) ? result.segments : [];
      for (const segment of segments) {
        const text = String(segment?.text ?? '').trim();
        if (!text) continue;
        const { startMs, endMs } = absoluteSegment(segment, window.startMs);
        if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue;
        candidates.push({
          windowIndex: index,
          startMs,
          endMs,
          text,
          avgLogprob: segment.avg_logprob,
          noSpeechProb: segment.no_speech_prob,
          compressionRatio: segment.compression_ratio,
        });
      }
      windowRecords.push({ ...window, segments: segments.length });
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) throw err;
      const message = String(err?.message ?? err);
      if (/produced no timed segments/i.test(message)) {
        // A completely silent/music-only window is a normal empty result.
        windowRecords.push({ ...window, segments: 0 });
      } else {
        errors.push(message);
        windowRecords.push({ ...window, error: message });
      }
    } finally {
      fs.rmSync(wav, { force: true });
      fs.rmSync(out, { force: true });
    }
    onProgress?.(index + 1, windows.length);
  }

  const selected = selectRescueCues({
    candidates,
    existingCues: cues,
    language,
    thresholds,
    mergeGapMs,
    maxMergedMs,
  });
  const rejectionReasons = {};
  for (const item of selected.rejected) {
    for (const reason of item.reasons ?? []) rejectionReasons[reason] = (rejectionReasons[reason] ?? 0) + 1;
  }

  if (selected.accepted.length) {
    const rawCopy = path.join(path.dirname(srtPath), 'original.asr.pre-gap-rescue.srt');
    if (!fs.existsSync(rawCopy)) fs.writeFileSync(rawCopy, before, 'utf8');
    const merged = [...cues, ...selected.accepted.map((item) => ({
      startMs: item.startMs,
      endMs: item.endMs,
      text: item.text,
    }))].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
    merged.forEach((cue, index) => { cue.index = index + 1; });
    fs.writeFileSync(srtPath, serializeSrt(merged), 'utf8');
  }

  const summary = {
    enabled: true,
    method: 'uncovered-gap-rescue',
    settings: { minGapMs, windowMs, strideMs, mergeGapMs, maxMergedMs, ...thresholds },
    totalBefore: cues.length,
    totalAfter: cues.length + selected.accepted.length,
    gaps: gaps.length,
    windows: windows.length,
    candidates: candidates.length,
    accepted: selected.accepted.length,
    rejected: selected.rejected.length,
    rejectionReasons,
    errors: errors.slice(0, 5),
    addedCues: selected.accepted.map(({ startMs, endMs, text }) => ({ startMs, endMs, text })),
    applied: selected.accepted.length > 0,
  };
  fs.writeFileSync(
    path.join(workDir, 'report.json'),
    JSON.stringify({
      ...summary,
      gapList: gaps,
      windowList: windowRecords,
      rejectedExamples: selected.rejected.slice(0, 12),
    }, null, 2),
    'utf8',
  );
  return summary;
}
