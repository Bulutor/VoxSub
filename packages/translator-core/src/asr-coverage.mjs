/**
 * Speech-coverage audit for ASR subtitles.
 *
 * ASR can silently drop a stretch of speech (Whisper's no-speech / low-confidence
 * path, long-window decoding, VAD concatenation, ...). A "gap" between cue
 * timestamps is not proof that speech is missing, and the absence of a gap is
 * not proof that all speech is covered. This module compares the subtitle
 * timeline with Silero VAD speech regions so repairs are driven by actual
 * uncovered speech instead of cue boundaries.
 *
 * All times are integer milliseconds; spans use `{ startMs, endMs }`.
 */

export const DEFAULT_COVERAGE_TOLERANCE_MS = 300;
export const DEFAULT_MIN_MISSING_MS = 2_000;
export const DEFAULT_REPAIR_JOIN_GAP_MS = 1_000;
export const DEFAULT_REPAIR_PAD_MS = 150;
export const DEFAULT_REPAIR_MAX_UNIT_MS = 12_000;
export const DEFAULT_REPAIR_UNIT_OVERLAP_MS = 400;

function clampNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Sort valid spans without merging touching VAD chunks. */
function sanitizeSpans(spans) {
  const list = [];
  for (const span of spans ?? []) {
    const startMs = clampNumber(span?.startMs);
    const endMs = clampNumber(span?.endMs);
    if (startMs == null || endMs == null) continue;
    const start = Math.max(0, startMs);
    if (endMs <= start) continue;
    list.push({ startMs: start, endMs });
  }
  list.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  return list;
}

/** Sort and merge overlapping/touching spans. Invalid spans are ignored. */
export function mergeSpans(spans) {
  const merged = [];
  for (const span of sanitizeSpans(spans)) {
    const last = merged[merged.length - 1];
    if (last && span.startMs <= last.endMs) {
      if (span.endMs > last.endMs) last.endMs = span.endMs;
    } else {
      merged.push({ ...span });
    }
  }
  return merged;
}

/** Subtract `cuts` from `spans`, returning the remaining parts in order. */
export function subtractSpans(spans, cuts) {
  const base = mergeSpans(spans);
  const cut = mergeSpans(cuts);
  const out = [];
  let cutIndex = 0;
  for (const span of base) {
    let cursor = span.startMs;
    while (cutIndex < cut.length && cut[cutIndex].endMs <= cursor) cutIndex++;
    let k = cutIndex;
    while (k < cut.length && cut[k].startMs < span.endMs) {
      if (cut[k].startMs > cursor) {
        out.push({ startMs: cursor, endMs: Math.min(cut[k].startMs, span.endMs) });
      }
      cursor = Math.max(cursor, cut[k].endMs);
      if (cursor >= span.endMs) break;
      k++;
    }
    if (cursor < span.endMs) out.push({ startMs: cursor, endMs: span.endMs });
    cutIndex = k;
  }
  return out;
}

/** Intersect sorted spans with one `{ startMs, endMs }` range. */
export function clipSpans(spans, range) {
  if (!range) return mergeSpans(spans);
  const from = Math.max(0, Number(range.startMs) || 0);
  const to = Number(range.endMs);
  if (!Number.isFinite(to) || to <= from) return [];
  const out = [];
  for (const span of mergeSpans(spans)) {
    const startMs = Math.max(span.startMs, from);
    const endMs = Math.min(span.endMs, to);
    if (endMs > startMs) out.push({ startMs, endMs });
  }
  return out;
}

export function sumSpans(spans) {
  let total = 0;
  for (const span of spans ?? []) {
    const startMs = clampNumber(span?.startMs);
    const endMs = clampNumber(span?.endMs);
    if (startMs != null && endMs != null && endMs > startMs) total += endMs - startMs;
  }
  return total;
}

function overlapMs(spans, startMs, endMs) {
  let total = 0;
  for (const span of spans) {
    if (span.endMs <= startMs) continue;
    if (span.startMs >= endMs) break;
    total += Math.min(span.endMs, endMs) - Math.max(span.startMs, startMs);
  }
  return total;
}

/** Speech not covered by a subtitle cue. Cue edges may be off by `toleranceMs`. */
export function findUncoveredSpeech(speech, cues, {
  toleranceMs = DEFAULT_COVERAGE_TOLERANCE_MS,
} = {}) {
  const tolerance = Math.max(0, Number(toleranceMs) || 0);
  const covered = mergeSpans((cues ?? []).map((cue) => ({
    startMs: Math.max(0, Number(cue.startMs) - tolerance),
    endMs: Number(cue.endMs) + tolerance,
  })));
  return subtractSpans(speech, covered);
}

/**
 * Join uncovered pieces that are separated by a short pause (VAD chunk
 * boundaries, tiny silence) into one repair region. `missingMs` is the total
 * speech duration without subtitles; `durationMs` is the wall-clock span.
 */
export function groupUncoveredSpeech(uncovered, {
  joinGapMs = DEFAULT_REPAIR_JOIN_GAP_MS,
} = {}) {
  const gapLimit = Math.max(0, Number(joinGapMs) || 0);
  const clusters = [];
  for (const piece of mergeSpans(uncovered)) {
    const last = clusters[clusters.length - 1];
    if (last && piece.startMs - last.endMs <= gapLimit) {
      last.endMs = Math.max(last.endMs, piece.endMs);
      last.durationMs = last.endMs - last.startMs;
      last.missingMs += piece.endMs - piece.startMs;
      last.pieces.push(piece);
    } else {
      clusters.push({
        startMs: piece.startMs,
        endMs: piece.endMs,
        durationMs: piece.endMs - piece.startMs,
        missingMs: piece.endMs - piece.startMs,
        pieces: [piece],
      });
    }
  }
  return clusters;
}

/**
 * Turn VAD-uncovered speech into small re-transcription windows.
 *
 * A long uncovered region is NOT transcribed as one 30s block (long-window
 * decoding is where the missing-text bug shows up). Instead each Silero speech
 * chunk gets its own window with a little padding. Chunks longer than
 * `maxUnitMs` are split into overlapping sub-windows.
 */
export function planRepairWindows({
  speech,
  cues,
  durationMs = null,
  toleranceMs = DEFAULT_COVERAGE_TOLERANCE_MS,
  minMissingMs = DEFAULT_MIN_MISSING_MS,
  joinGapMs = DEFAULT_REPAIR_JOIN_GAP_MS,
  padMs = DEFAULT_REPAIR_PAD_MS,
  maxUnitMs = DEFAULT_REPAIR_MAX_UNIT_MS,
  overlapMs = DEFAULT_REPAIR_UNIT_OVERLAP_MS,
}) {
  // VAD chunks may touch end-to-start (e.g. ...35504 then 35504...). Keep the
  // original chunk boundaries for the repair windows: those small chunks are
  // what makes the re-transcription reliable.
  const chunks = sanitizeSpans(speech);
  const speechSpans = mergeSpans(speech);
  const uncovered = findUncoveredSpeech(speechSpans, cues, { toleranceMs });
  const clusters = groupUncoveredSpeech(uncovered, { joinGapMs });
  const gaps = clusters.filter((cluster) => cluster.missingMs >= minMissingMs);
  const cap = Number.isFinite(Number(durationMs)) && Number(durationMs) > 0
    ? Number(durationMs)
    : Infinity;
  const maxUnit = Math.max(1_000, Number(maxUnitMs) || DEFAULT_REPAIR_MAX_UNIT_MS);
  const overlap = Math.max(0, Math.min(maxUnit - 500, Number(overlapMs) || 0));
  const pad = Math.max(0, Number(padMs) || 0);
  const units = [];

  gaps.forEach((gap, gapIndex) => {
    for (const chunk of chunks) {
      if (chunk.endMs <= gap.startMs || chunk.startMs >= gap.endMs) continue;
      let missingInChunk = 0;
      for (const piece of gap.pieces) {
        const a = Math.max(chunk.startMs, piece.startMs);
        const b = Math.min(chunk.endMs, piece.endMs);
        if (b > a) missingInChunk += b - a;
      }
      if (missingInChunk <= 0) continue;

      const pushUnit = (naturalStart, naturalEnd) => {
        const startMs = Math.max(0, Math.round(naturalStart - pad));
        const endMs = Math.round(Math.min(cap, naturalEnd + pad));
        if (endMs > startMs) units.push({ gapIndex, startMs, endMs });
      };

      if (chunk.endMs - chunk.startMs <= maxUnit) {
        pushUnit(chunk.startMs, chunk.endMs);
        continue;
      }
      // One continuous speech chunk longer than maxUnit: slide an overlapping window.
      let cursor = chunk.startMs;
      while (cursor < chunk.endMs) {
        const naturalEnd = Math.min(chunk.endMs, cursor + maxUnit);
        pushUnit(cursor, naturalEnd);
        if (naturalEnd >= chunk.endMs) break;
        cursor = naturalEnd - overlap;
      }
    }
  });

  return { speech: speechSpans, uncovered, gaps, units };
}

/**
 * Decide which re-transcribed rows can be merged into the current subtitle set.
 *
 * A row is rejected when it mostly overlaps an existing cue (the previous
 * implementation merged `ขอบคุณครับ` on top of an existing cue) or when it does
 * not land on speech that is still uncovered (classic Whisper tail
 * hallucination). Accepted rows are clipped to the uncovered speech so they
 * cannot create new overlaps.
 */
export function selectRecoveredCues(candidates, {
  baseCues,
  uncovered,
  window,
  minMissingRatio = 0.5,
  maxExistingRatio = 0.5,
  minPieceMs = 200,
}) {
  const accepted = [];
  const rejected = [];
  const existing = mergeSpans(baseCues);
  let available = clipSpans(uncovered, window);

  for (const candidate of candidates ?? []) {
    const text = String(candidate?.text ?? '').trim();
    const startMs = clampNumber(candidate?.startMs);
    const endMs = clampNumber(candidate?.endMs);
    if (!text || startMs == null || endMs == null || endMs <= startMs) {
      rejected.push({ ...candidate, reason: 'invalid' });
      continue;
    }
    const inWindowStart = Math.max(startMs, window.startMs);
    const inWindowEnd = Math.min(endMs, window.endMs);
    if (inWindowEnd <= inWindowStart) {
      rejected.push({ ...candidate, reason: 'outside-window' });
      continue;
    }
    const duration = endMs - startMs;
    if (overlapMs(existing, startMs, endMs) > duration * maxExistingRatio) {
      rejected.push({ ...candidate, reason: 'overlaps-existing-cue' });
      continue;
    }
    const availableHere = clipSpans(available, { startMs: inWindowStart, endMs: inWindowEnd });
    const inWindowDuration = inWindowEnd - inWindowStart;
    if (sumSpans(availableHere) < inWindowDuration * minMissingRatio) {
      rejected.push({ ...candidate, reason: 'not-on-uncovered-speech' });
      continue;
    }
    const pieces = availableHere.filter((piece) => piece.endMs - piece.startMs >= minPieceMs);
    if (!pieces.length) {
      rejected.push({ ...candidate, reason: 'fragment-too-short' });
      continue;
    }
    for (const piece of pieces) {
      accepted.push({ startMs: piece.startMs, endMs: piece.endMs, text });
    }
    available = subtractSpans(available, pieces);
  }

  return { accepted, rejected };
}
