/**
 * Conservative clean-up for ASR cue text.
 *
 * Whisper sometimes repeats the previous cue at the start of the next one
 * (Thai has no word spaces, so the prefix is often copied verbatim). Trim that
 * prefix instead of translating the same sentence twice.
 *
 * Only strict string prefixes are trimmed; anything else is left untouched.
 */

export function trimOverlappingCues(cues, opts = {}) {
  const minOverlap = Math.max(2, opts.minOverlap ?? 4);
  const maxGapMs = opts.maxGapMs ?? 400;
  const out = [];
  let trimmed = 0;

  for (const cue of cues ?? []) {
    const prev = out[out.length - 1];
    if (prev) {
      const gap = cue.startMs - prev.endMs;
      const prevText = String(prev.text ?? '').trim();
      const text = String(cue.text ?? '').trim();
      if (
        gap >= -200
        && gap <= maxGapMs
        && prevText.length >= minOverlap
        && text.length > prevText.length
        && text.startsWith(prevText)
      ) {
        const rest = text.slice(prevText.length).trim();
        if (rest.length >= 2) {
          out.push({ ...cue, text: rest });
          trimmed++;
          continue;
        }
      }
    }
    out.push({ ...cue });
  }

  out.forEach((cue, i) => { cue.index = i + 1; });
  return { cues: out, trimmed };
}

const SHORT_MERGE_MAX_CHARS = { zh: 24, ja: 24, ko: 28, th: 36, en: 70 };

function joinCueText(a, b, sourceLang) {
  const separator = sourceLang === 'zh' || sourceLang === 'ja' ? '' : ' ';
  return `${String(a ?? '').trim()}${separator}${String(b ?? '').trim()}`.trim();
}

/**
 * Merge a very short cue into the cue after it when the pause is brief.
 *
 * This runs on ASR source cues before translation, so the model sees one
 * complete phrase (e.g. "原来" + "我们以前这么开心啊") instead of two tiny
 * flashes. Only the short leading cue triggers a merge; the merged cue is
 * not chained again, keeping long runs of short lines from collapsing.
 */
export function mergeShortCues(cues, opts = {}) {
  const sourceLang = opts.sourceLang ?? 'zh';
  const settings = {
    shortCueMs: opts.shortCueMs ?? 800,
    maxGapMs: opts.maxGapMs ?? 800,
    maxCombinedMs: opts.maxCombinedMs ?? 3500,
    maxChars: opts.maxChars ?? SHORT_MERGE_MAX_CHARS[sourceLang] ?? 24,
  };
  const list = Array.isArray(cues) ? cues : [];
  const out = [];
  const changes = [];
  for (let i = 0; i < list.length; i++) {
    const cue = list[i];
    const next = list[i + 1];
    if (!cue) continue;
    const duration = cue.endMs - cue.startMs;
    const gap = next ? next.startMs - cue.endMs : Number.NaN;
    const combinedDuration = next ? next.endMs - cue.startMs : Number.NaN;
    const text = next ? joinCueText(cue.text, next.text, sourceLang) : String(cue.text ?? '');
    const chars = [...text.replace(/\s+/g, '')].length;
    const eligible = Boolean(next)
      && Number.isFinite(duration) && duration > 0
      && duration < settings.shortCueMs
      && Number.isFinite(gap) && gap >= 0 && gap <= settings.maxGapMs
      && combinedDuration <= settings.maxCombinedMs
      && chars <= settings.maxChars;
    if (eligible) {
      out.push({ ...cue, text, endMs: next.endMs });
      changes.push({
        index: cue.index ?? i + 1,
        startMs: cue.startMs,
        endMs: next.endMs,
        gapMs: gap,
        texts: [cue.text, next.text],
        mergedText: text,
      });
      i++;
    } else {
      out.push({ ...cue });
    }
  }
  out.forEach((cue, i) => { cue.index = i + 1; });
  return {
    cues: out,
    changes,
    summary: {
      enabled: true,
      method: 'short-cue-merge',
      sourceLang,
      settings,
      inputCues: list.length,
      outputCues: out.length,
      mergedGroups: changes.length,
      applied: changes.length > 0,
    },
  };
}
