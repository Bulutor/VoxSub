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
