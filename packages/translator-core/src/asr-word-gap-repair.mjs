/**
 * Repair cues whose word timestamps contain a large internal gap.
 *
 * Whisper's DTW word alignment can leave the first word(s) of a cue on the
 * tail of the previous sentence and the rest seconds later. Such a cue is
 * re-anchored by re-transcribing only a short window around its trailing
 * speech group. The recovered text must be similar to the whole cue text
 * before its word bounds replace the current start/end.
 */

import fs from 'node:fs';
import path from 'node:path';
import { parseSrt, serializeSrt } from './srt.mjs';
import { scanSpeechSpans, transcribe } from './asr.mjs';
import { DEFAULT_BOUNDARY_CALIBRATION } from './asr-boundaries.mjs';
import { extractAudioSegment } from './ffmpeg.mjs';

export const DEFAULT_WORD_GAP_REPAIR = Object.freeze({
  minGapMs: 800,
  windowPreMs: 800,
  windowPostMs: 600,
  minSimilarity: 0.75,
  leadBeforeVadMs: 80,
});

function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  const err = new Error('canceled');
  err.name = 'AbortError';
  throw err;
}

/** Comparison form: case-folded letters/digits only (punctuation/space dropped). */
export function compactForMatch(text) {
  return String(text ?? '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

/** 1 - Levenshtein distance / longer length; 1 for two empty strings. */
export function textSimilarity(a, b) {
  const x = [...compactForMatch(a)];
  const y = [...compactForMatch(b)];
  if (!x.length && !y.length) return 1;
  if (!x.length || !y.length) return 0;
  let previous = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const current = [i];
    for (let j = 1; j <= y.length; j++) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return 1 - previous[y.length] / Math.max(x.length, y.length);
}

function validWords(words) {
  return (Array.isArray(words) ? words : [])
    .filter((word) => Number.isFinite(Number(word?.start)) && Number.isFinite(Number(word?.end))
      && Number(word.end) > Number(word.start) && Number(word.start) >= 0)
    .map((word) => ({
      startMs: Math.round(Number(word.start) * 1000),
      endMs: Math.round(Number(word.end) * 1000),
    }))
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
}

/**
 * Pure detection: cues whose matching ASR segment has a word-to-word gap of
 * at least minGapMs. Cues added by gap fill / rescue have no matching segment
 * and are ignored; duplicate texts are disambiguated by time proximity.
 */
export function findWordGapCandidates(cues, segments, { minGapMs = DEFAULT_WORD_GAP_REPAIR.minGapMs } = {}) {
  const rows = (Array.isArray(segments) ? segments : []).map((segment, index) => ({
    index,
    segment,
    key: compactForMatch(segment?.text),
    words: validWords(segment?.words),
  }));
  const byText = new Map();
  for (const row of rows) {
    if (row.words.length < 2) continue;
    if (!byText.has(row.key)) byText.set(row.key, []);
    byText.get(row.key).push(row);
  }
  const candidates = [];
  for (let cueIndex = 0; cueIndex < (cues ?? []).length; cueIndex++) {
    const cue = cues[cueIndex];
    const options = byText.get(compactForMatch(cue.text));
    if (!options?.length) continue;
    const rank = (row) => {
      const first = row.words[0].startMs;
      const last = row.words[row.words.length - 1].endMs;
      const overlap = Math.max(0, Math.min(last, cue.endMs) - Math.max(first, cue.startMs));
      const centerDistance = Math.abs((first + last) / 2 - (cue.startMs + cue.endMs) / 2);
      return overlap * 100000 - centerDistance;
    };
    const row = [...options].sort((a, b) => rank(b) - rank(a))[0];
    let bestGap = null;
    for (let wordIndex = 1; wordIndex < row.words.length; wordIndex++) {
      const gapMs = row.words[wordIndex].startMs - row.words[wordIndex - 1].endMs;
      if (gapMs >= minGapMs && (!bestGap || gapMs > bestGap.gapMs)) bestGap = { gapMs, wordIndex };
    }
    if (!bestGap) continue;
    const trailing = row.words.slice(bestGap.wordIndex);
    candidates.push({
      cueIndex,
      segmentIndex: row.index,
      gapMs: bestGap.gapMs,
      leadingEndMs: row.words[bestGap.wordIndex - 1].endMs,
      trailingStartMs: trailing[0].startMs,
      trailingEndMs: trailing[trailing.length - 1].endMs,
    });
  }
  return candidates;
}

function absoluteRecoveredSegments(segments, windowStartMs) {
  const out = [];
  for (const segment of Array.isArray(segments) ? segments : []) {
    const text = String(segment?.text ?? '').trim();
    if (!text) continue;
    const words = validWords(segment?.words);
    const startMs = windowStartMs + (words.length
      ? words[0].startMs
      : Math.round(Number(segment.start) * 1000));
    const endMs = windowStartMs + (words.length
      ? words[words.length - 1].endMs
      : Math.round(Number(segment.end) * 1000));
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue;
    out.push({ text, startMs, endMs });
  }
  return out;
}

/**
 * Pick the contiguous recovered-segment range whose joined text is most
 * similar to the whole cue text. Returns the best match plus its bounds.
 */
export function pickRecoveredRange(cueText, recovered) {
  const list = Array.isArray(recovered) ? recovered : [];
  let best = { similarity: 0, text: '', startMs: 0, endMs: 0, startIndex: -1, endIndex: -1 };
  for (let a = 0; a < list.length; a++) {
    let joined = '';
    for (let b = a; b < list.length; b++) {
      joined = `${joined} ${list[b].text}`;
      const similarity = textSimilarity(cueText, joined);
      if (similarity > best.similarity) {
        best = {
          similarity,
          text: joined.trim().replace(/\s+/g, ' '),
          startMs: list[a].startMs,
          endMs: list[b].endMs,
          startIndex: a,
          endIndex: b,
        };
      }
    }
  }
  return best;
}

/**
 * Detect large word gaps, re-transcribe a short window around the trailing
 * group with VAD off, and move the cue start/end to the recovered word bounds.
 */
export async function repairWordGapCues({
  input,
  srtPath,
  workDir,
  segments,
  language,
  model,
  device,
  computeType,
  python,
  worker,
  modelDir,
  persistent = true,
  signal,
  durationMs,
  speechSpans,
  minGapMs = DEFAULT_WORD_GAP_REPAIR.minGapMs,
  windowPreMs = DEFAULT_WORD_GAP_REPAIR.windowPreMs,
  windowPostMs = DEFAULT_WORD_GAP_REPAIR.windowPostMs,
  minSimilarity = DEFAULT_WORD_GAP_REPAIR.minSimilarity,
  leadBeforeVadMs = DEFAULT_WORD_GAP_REPAIR.leadBeforeVadMs,
  onProgress,
  transcribeImpl = transcribe,
  extractImpl = extractAudioSegment,
}) {
  throwIfAborted(signal);
  const before = fs.readFileSync(srtPath, 'utf8');
  const cues = parseSrt(before);
  const candidates = findWordGapCandidates(cues, segments, { minGapMs });
  fs.mkdirSync(workDir, { recursive: true });
  let vadSpans = Array.isArray(speechSpans) ? speechSpans : null;
  let vadScanned = false;
  if (!vadSpans && candidates.length) {
    const scan = await scanSpeechSpans({
      input,
      output: path.join(workDir, 'speech.json'),
      python,
      worker,
      signal,
      minSilenceMs: DEFAULT_BOUNDARY_CALIBRATION.vadMinSilenceMs,
      speechPadMs: DEFAULT_BOUNDARY_CALIBRATION.vadSpeechPadMs,
      threshold: DEFAULT_BOUNDARY_CALIBRATION.vadThreshold,
    });
    vadSpans = Array.isArray(scan.speech) ? scan.speech : [];
    vadScanned = true;
  }
  vadSpans = Array.isArray(vadSpans) ? vadSpans : [];
  const changes = [];
  const skipped = [];
  const errors = [];
  const mediaEnd = Number.isFinite(Number(durationMs)) && Number(durationMs) > 0 ? Number(durationMs) : Infinity;
  let vadShifted = 0;

  for (let index = 0; index < candidates.length; index++) {
    throwIfAborted(signal);
    const candidate = candidates[index];
    const cue = cues[candidate.cueIndex];
    const windowStartMs = Math.max(0, Math.round(candidate.trailingStartMs - windowPreMs));
    const windowEndMs = Math.min(mediaEnd, Math.round(candidate.trailingEndMs + windowPostMs));
    if (windowEndMs - windowStartMs < 500) {
      skipped.push({ index: cue.index, status: 'window_too_short', gapMs: candidate.gapMs });
      onProgress?.(index + 1, candidates.length);
      continue;
    }
    const windowSpans = vadSpans.filter((span) => (
      Number.isFinite(Number(span?.startMs)) && Number.isFinite(Number(span?.endMs))
      && Number(span.endMs) > windowStartMs && Number(span.startMs) < windowEndMs
    ));
    if (!windowSpans.length) {
      skipped.push({
        index: cue.index,
        status: 'no_vad_speech',
        gapMs: candidate.gapMs,
        window: { startMs: windowStartMs, endMs: windowEndMs },
      });
      onProgress?.(index + 1, candidates.length);
      continue;
    }
    const vadStartMs = Math.min(...windowSpans.map((span) => Math.max(windowStartMs, Number(span.startMs))));
    const stem = `repair-${String(index + 1).padStart(2, '0')}`;
    const wav = path.join(workDir, `${stem}.wav`);
    const out = path.join(workDir, `${stem}.srt`);
    try {
      await extractImpl({
        input,
        startMs: windowStartMs,
        endMs: windowEndMs,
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
      const recovered = absoluteRecoveredSegments(result?.segments, windowStartMs);
      const best = pickRecoveredRange(cue.text, recovered);
      if (best.similarity < minSimilarity) {
        skipped.push({
          index: cue.index,
          status: 'low_similarity',
          gapMs: candidate.gapMs,
          window: { startMs: windowStartMs, endMs: windowEndMs },
          recoveredText: best.text,
          similarity: Number(best.similarity.toFixed(3)),
        });
        continue;
      }
      const previousEnd = candidate.cueIndex > 0 ? Number(cues[candidate.cueIndex - 1].endMs) : 0;
      const nextStart = candidate.cueIndex < cues.length - 1
        ? Number(cues[candidate.cueIndex + 1].startMs)
        : Number.POSITIVE_INFINITY;
      let startMs = Math.max(0, best.startMs);
      let endMs = Math.min(mediaEnd, best.endMs);
      const recoveredStartMs = startMs;
      startMs = Math.max(startMs, vadStartMs - leadBeforeVadMs);
      if (startMs < previousEnd) startMs = previousEnd;
      if (endMs > nextStart) endMs = nextStart;
      if (endMs <= startMs || startMs >= cue.endMs) {
        skipped.push({
          index: cue.index,
          status: 'invalid_after_clamp',
          gapMs: candidate.gapMs,
          recoveredText: best.text,
          similarity: Number(best.similarity.toFixed(3)),
          window: { startMs: windowStartMs, endMs: windowEndMs },
        });
        continue;
      }
      if (startMs === cue.startMs && endMs === cue.endMs) {
        skipped.push({ index: cue.index, status: 'unchanged', gapMs: candidate.gapMs });
        continue;
      }
      changes.push({
        index: cue.index,
        text: cue.text,
        startMsBefore: cue.startMs,
        endMsBefore: cue.endMs,
        startMsAfter: startMs,
        endMsAfter: endMs,
        gapMs: candidate.gapMs,
        window: { startMs: windowStartMs, endMs: windowEndMs },
        recoveredText: best.text,
        similarity: Number(best.similarity.toFixed(3)),
        vadStartMs,
        headShiftedByVadMs: startMs - recoveredStartMs,
        status: 'repaired',
      });
      if (startMs > recoveredStartMs) vadShifted++;
      cue.startMs = startMs;
      cue.endMs = endMs;
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) throw err;
      const message = String(err?.message ?? err);
      if (/produced no timed segments/i.test(message)) {
        skipped.push({ index: cue.index, status: 'no_speech', gapMs: candidate.gapMs });
      } else {
        errors.push(message);
        skipped.push({ index: cue.index, status: 'error', error: message, gapMs: candidate.gapMs });
      }
    } finally {
      fs.rmSync(wav, { force: true });
      fs.rmSync(out, { force: true });
    }
    onProgress?.(index + 1, candidates.length);
  }

  if (changes.length) {
    const rawCopy = path.join(path.dirname(srtPath), 'original.asr.pre-word-repair.srt');
    if (!fs.existsSync(rawCopy)) fs.writeFileSync(rawCopy, before, 'utf8');
    fs.writeFileSync(srtPath, serializeSrt(cues), 'utf8');
  }

  const statusCounts = {};
  for (const item of skipped) statusCounts[item.status] = (statusCounts[item.status] ?? 0) + 1;
  const summary = {
    enabled: true,
    method: 'word-gap-rewind',
    settings: { minGapMs, windowPreMs, windowPostMs, minSimilarity, leadBeforeVadMs },
    totalCues: cues.length,
    suspicious: candidates.length,
    repaired: changes.length,
    vadShifted,
    vadScanned,
    skipped: skipped.length,
    statusCounts,
    errors: errors.slice(0, 5),
    applied: changes.length > 0,
  };
  fs.writeFileSync(
    path.join(workDir, 'report.json'),
    JSON.stringify({ ...summary, changes, skippedDetails: skipped }, null, 2),
    'utf8',
  );
  return summary;
}
