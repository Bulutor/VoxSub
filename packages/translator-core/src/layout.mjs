/** Subtitle layout: line wrapping, CPS, minimum duration. */

export const DEFAULT_LAYOUT = {
  zh: { maxCharsPerLine: 16, maxLines: 2, cps: 9, minDurationMs: 800, maxDurationMs: 7000 },
  ja: { maxCharsPerLine: 16, maxLines: 2, cps: 9, minDurationMs: 800, maxDurationMs: 7000 },
  ko: { maxCharsPerLine: 18, maxLines: 2, cps: 10, minDurationMs: 800, maxDurationMs: 7000 },
  th: { maxCharsPerLine: 20, maxLines: 2, cps: 14, minDurationMs: 800, maxDurationMs: 7000 },
  en: { maxCharsPerLine: 42, maxLines: 2, cps: 20, minDurationMs: 800, maxDurationMs: 7000 },
};

const OPENING = new Set(['（', '《', '「', '『', '【', '〔', '(', '[', '{']);
const CLOSING = new Set(['，', '。', '！', '？', '、', '；', '：', '）', '》', '」', '』', '】', '〕', ',', '.', '!', '?', ';', ':', ')', ']', '}']);

const segmenterCache = new Map();
function segmenter(lang, granularity) {
  const key = `${lang}|${granularity}`;
  if (!segmenterCache.has(key)) segmenterCache.set(key, new Intl.Segmenter(lang, { granularity }));
  return segmenterCache.get(key);
}

export function countUnits(text, lang) {
  const clean = String(text ?? '').replace(/\s+/g, '');
  return [...segmenter(lang, 'grapheme').segment(clean)].length;
}

function splitLongToken(token, lang, maxChars) {
  const parts = [];
  let cur = '';
  for (const { segment } of segmenter(lang, 'grapheme').segment(token)) {
    if (cur && countUnits(cur + segment, lang) > maxChars) {
      parts.push(cur);
      cur = '';
    }
    cur += segment;
  }
  if (cur) parts.push(cur);
  return parts.length ? parts : [token];
}

function tokenize(text, lang) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (lang === 'th') {
    return [...segmenter('th', 'word').segment(clean)]
      .map((x) => x.segment)
      .filter((x) => x.trim());
  }
  if (lang === 'zh' || lang === 'ja') {
    return [...segmenter(lang, 'grapheme').segment(clean)]
      .map((x) => x.segment)
      .filter((x) => x.trim());
  }
  return clean.split(/\s+/).filter(Boolean);
}

function tokenJoin(left, right, lang) {
  if (!left) return right;
  if (lang === 'zh' || lang === 'ja' || lang === 'th') return left + right;
  return `${left} ${right}`;
}

function joinTokens(tokens, lang) {
  return tokens.reduce((acc, token) => tokenJoin(acc, token, lang), '');
}

/**
 * For exactly two lines, split at a token boundary and balance the widths
 * instead of leaving an orphan word on line 2.
 */
function balancedTwoLines(tokens, lang, maxChars) {
  let best = null;
  for (let k = 1; k < tokens.length; k++) {
    let leftTokens = tokens.slice(0, k);
    let rightTokens = tokens.slice(k);
    // Don't end a line with an opening mark; don't start a line with a closing mark.
    if (OPENING.has(leftTokens[leftTokens.length - 1])) {
      rightTokens = [leftTokens.pop(), ...rightTokens];
    }
    while (rightTokens.length && CLOSING.has(rightTokens[0])) {
      leftTokens.push(rightTokens.shift());
    }
    if (!leftTokens.length || !rightTokens.length) continue;
    const left = joinTokens(leftTokens, lang);
    const right = joinTokens(rightTokens, lang);
    const lu = countUnits(left, lang);
    const ru = countUnits(right, lang);
    if (lu > maxChars || ru > maxChars) continue;
    const score = Math.abs(lu - ru);
    if (!best || score < best.score) best = { lines: [left, right], score };
  }
  return best;
}

/**
 * Wrap into at most `maxLines` lines. Overflow is reported, never silently dropped.
 */
export function wrapText(text, lang, maxCharsPerLine, maxLines = 2) {
  const layout = DEFAULT_LAYOUT[lang] ?? DEFAULT_LAYOUT.en;
  const maxChars = maxCharsPerLine ?? layout.maxCharsPerLine;
  const tokens = tokenize(text, lang);
  const joined = joinTokens(tokens, lang);
  const totalUnits = countUnits(joined, lang);

  if (!tokens.length) return { lines: [], overflow: false };
  if (maxLines === 2 && totalUnits > maxChars && totalUnits <= maxChars * 2) {
    const balanced = balancedTwoLines(tokens, lang, maxChars);
    if (balanced) return { lines: balanced.lines, overflow: false };
  }
  if (maxLines === 1 && totalUnits <= maxChars) {
    return { lines: [joined], overflow: false };
  }

  const lines = [];
  let line = '';
  const addLine = () => {
    if (line.trim()) lines.push(line.trim());
    line = '';
  };

  for (const original of tokens) {
    const pieces = countUnits(original, lang) > maxChars ? splitLongToken(original, lang, maxChars) : [original];
    for (const token of pieces) {
      // Keep closing punctuation on the current line; don't end a line with an opening mark.
      if (line && CLOSING.has(token)) {
        line += token;
        continue;
      }
      if (line && OPENING.has(line.slice(-1))) {
        const last = line.slice(-1);
        line = line.slice(0, -1);
        addLine();
        line = last + token;
        continue;
      }
      const candidate = tokenJoin(line, token, lang);
      if (!line || countUnits(candidate, lang) <= maxChars) {
        line = candidate;
      } else {
        addLine();
        line = token;
      }
    }
  }
  addLine();

  const overflow = lines.length > maxLines;
  if (overflow) {
    const kept = lines.slice(0, maxLines - 1);
    kept.push(lines.slice(maxLines - 1).join(lang === 'en' || lang === 'ko' ? ' ' : ''));
    return { lines: kept, overflow: true };
  }
  return { lines, overflow: false };
}

function targetTextOf(cue) {
  return String(cue.targetText ?? cue.text ?? '').trim();
}

/**
 * @param {{startMs:number,endMs:number,targetText?:string,text?:string,flags?:any[]}[]} cues
 * @param {{targetLang:string,maxCharsPerLine?:number,maxLines?:number,cps?:number,minDurationMs?:number,maxDurationMs?:number}} opts
 */
export function layoutCues(cues, opts) {
  const lang = opts.targetLang;
  const layout = { ...(DEFAULT_LAYOUT[lang] ?? DEFAULT_LAYOUT.en), ...opts };
  const out = [];
  const summary = { total: cues.length, extended: 0, flags: {} };
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    const nextStart = cues[i + 1]?.startMs ?? Number.POSITIVE_INFINITY;
    const wrapped = wrapText(targetTextOf(cue), lang, layout.maxCharsPerLine, layout.maxLines);
    let start = cue.startMs;
    let end = cue.endMs;
    const flags = [];

    if (end - start < layout.minDurationMs) {
      const desired = start + layout.minDurationMs;
      if (desired <= nextStart - 80) {
        end = desired;
        summary.extended++;
      } else {
        flags.push({ code: 'min_duration', detail: `duration ${end - start}ms < ${layout.minDurationMs}ms` });
      }
    }

    let duration = Math.max(1, end - start);
    let units = countUnits(targetTextOf(cue), lang);
    let cps = units / (duration / 1000);
    if (cps > layout.cps) {
      const canExtendTo = Math.min(nextStart - 80, start + layout.maxDurationMs);
      if (canExtendTo > end) {
        end = canExtendTo;
        duration = end - start;
        cps = units / (duration / 1000);
      }
      if (cps > layout.cps) {
        flags.push({ code: 'cps_high', detail: `${cps.toFixed(1)} > ${layout.cps}` });
      }
    }
    if (end - start > layout.maxDurationMs) {
      flags.push({ code: 'too_long', detail: `duration ${end - start}ms > ${layout.maxDurationMs}ms` });
    }
    if (wrapped.overflow) {
      flags.push({ code: 'line_overflow', detail: `> ${layout.maxLines} lines` });
    }

    for (const f of flags) summary.flags[f.code] = (summary.flags[f.code] ?? 0) + 1;
    out.push({
      ...cue,
      startMs: start,
      endMs: end,
      targetText: wrapped.lines.join('\n'),
      lines: wrapped.lines,
      flags: [...(cue.flags ?? []), ...flags],
      layoutFlags: flags,
    });
  }
  return { cues: out, summary };
}
