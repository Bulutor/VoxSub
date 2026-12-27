/** Cheap, deterministic quality gates for a translated cue. */

const SCRIPT = {
  th: /[\u0E00-\u0E7F]/u,
  ko: /[\uAC00-\uD7AF]/u,
  ja: /[\u3040-\u30FF\u4E00-\u9FFF]/u,
  zh: /[\u4E00-\u9FFF]/u,
  en: /[A-Za-z]/u,
};

export function normalizeForCompare(text) {
  return String(text ?? '').toLowerCase().replace(/\s+/g, '').replace(/[.,!?;:'"“”‘’]/g, '');
}

/** Map Thai and full-width digits to ASCII so a correct localized number is not flagged. */
export function normalizeDigits(text) {
  return String(text ?? '').replace(/[\u0E50-\u0E59\uFF10-\uFF19]/g, (ch) => {
    const code = ch.codePointAt(0);
    if (code >= 0x0E50 && code <= 0x0E59) return String.fromCharCode(0x30 + code - 0x0E50);
    if (code >= 0xFF10 && code <= 0xFF19) return String.fromCharCode(0x30 + code - 0xFF10);
    return ch;
  });
}

export function targetScriptRatio(text, targetLang) {
  const re = SCRIPT[targetLang];
  if (!re) return 1;
  const chars = [...String(text ?? '')].filter((ch) => /\p{L}/u.test(ch));
  if (!chars.length) return 0;
  return chars.filter((ch) => re.test(ch)).length / chars.length;
}

export function extractNumbers(text) {
  const normalized = normalizeDigits(text);
  return [...normalized.matchAll(/\d+(?:[.,]\d+)*/g)].map((m) => m[0].replace(/,/g, ''));
}

/**
 * Literal tokens that should survive translation untouched: URLs, e-mail
 * addresses and code-like alphanumeric tokens (GPT-4, Python 3.12, 3D, ...).
 * Acronyms are intentionally not included here — "AI" may legitimately become
 * "人工智能"; they are only review-risk hints, not validation failures.
 */
export function extractProtectedTokens(text) {
  const value = String(text ?? '');
  const patterns = [
    /https?:\/\/[^\s<>"'，。；！？、）】》]+/giu,
    /\bwww\.[^\s<>"'，。；！？、）】》]+/giu,
    /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/giu,
    /\b(?=[A-Za-z0-9_.-]*\d)(?=[A-Za-z0-9_.-]*[A-Za-z])[A-Za-z0-9][A-Za-z0-9_.-]*\b/g,
  ];
  const tokens = new Set();
  for (const pattern of patterns) {
    for (const match of value.matchAll(pattern)) {
      const token = match[0].replace(/[.,;:!?]+$/u, '');
      if (token) tokens.add(token);
    }
  }
  return [...tokens];
}

function hasUnbalancedDelimiters(text) {
  const pairs = [
    ['(', ')'], ['（', '）'], ['[', ']'], ['【', '】'],
    ['「', '」'], ['『', '』'], ['《', '》'], ['“', '”'], ['‘', '’'],
  ];
  for (const [open, close] of pairs) {
    const a = [...text].filter((ch) => ch === open).length;
    const b = [...text].filter((ch) => ch === close).length;
    if (a !== b) return `${open}${close}`;
  }
  if ((text.match(/"/g) ?? []).length % 2 !== 0) return '"';
  return null;
}

function hasImmediateRepetition(text) {
  const compact = normalizeForCompare(text);
  const match = compact.match(/(.{6,})\1/u);
  return Boolean(match && new Set([...match[1]]).size > 1);
}

/**
 * Soft flags feed the review plan / human calibration; only `empty`,
 * `script_mismatch` and `han_residue` are hard failures (see isHardFailure).
 *
 * @param {{source:string,target:string,targetLang:string,missingTags?:string[],
 *   glossary?:{source:string,target:string}[]}} input
 * @returns {{code:string,detail:string}[]}
 */
export function validateCue({ source, target, targetLang, missingTags = [], glossary = [] }) {
  const flags = [];
  const sourceText = String(source ?? '');
  const out = String(target ?? '').trim();
  if (!out) flags.push({ code: 'empty', detail: 'empty output' });
  if (out && normalizeForCompare(out) === normalizeForCompare(source)) {
    flags.push({ code: 'untranslated', detail: 'output equals source' });
  }
  const script = targetScriptRatio(out, targetLang);
  if (out && script < 0.2) {
    flags.push({ code: 'script_mismatch', detail: `target script ratio ${script.toFixed(2)}` });
  }
  if (out && !['zh', 'ja'].includes(targetLang)) {
    const han = [...out].filter((ch) => /[\u3400-\u4DBF\u4E00-\u9FFF]/u.test(ch)).length;
    if (han > 0) {
      flags.push({ code: 'han_residue', detail: `target still contains ${han} Han character(s)` });
    }
  }
  // Scripts carry very different amounts of information per code unit. In the
  // 24-video pilot, legitimate zh→th drafts had a median ratio of 3.1–3.5 and
  // zh→en 2.9–6.1, so the old 3.5 / 0.25 limits flagged half the subtitles
  // before review. Keep this only as a gross-anomaly guard; semantic
  // omissions are left to the model review pass and human calibration.
  const ratio = out.length / Math.max(1, String(source ?? '').length);
  if (out && (ratio > 10 || ratio < 0.1)) {
    flags.push({ code: 'length_outlier', detail: `length ratio ${ratio.toFixed(2)}` });
  }
  if (targetLang === 'ja' && out && !/[\u3040-\u30FF]/u.test(out)
    && [...out].filter((ch) => /[\u4E00-\u9FFF]/u.test(ch)).length >= 3) {
    flags.push({ code: 'ja_without_kana', detail: 'Japanese output has kanji but no kana' });
  }
  const srcNums = [...new Set(extractNumbers(sourceText))];
  if (srcNums.length) {
    const outNums = new Set(extractNumbers(out));
    const missing = srcNums.filter((n) => !outNums.has(n));
    if (missing.length) flags.push({ code: 'number_missing', detail: missing.join(', ') });
  }
  if (out) {
    const protectedTokens = extractProtectedTokens(sourceText);
    const comparable = normalizeDigits(out).toLowerCase();
    const missing = protectedTokens.filter((token) => !comparable.includes(normalizeDigits(token).toLowerCase()));
    if (missing.length) {
      flags.push({ code: 'token_missing', detail: missing.slice(0, 8).join(', ') });
    }
  }
  const compactSource = normalizeForCompare(sourceText);
  const compactOut = normalizeForCompare(out);
  if (out && glossary.length) {
    for (const entry of glossary) {
      const term = normalizeForCompare(entry?.source);
      const expected = normalizeForCompare(entry?.target);
      if (!term || !expected) continue;
      if (compactSource.includes(term) && !compactOut.includes(expected)) {
        flags.push({ code: 'term_missing', detail: `${entry.source} => ${entry.target}` });
      }
    }
  }
  if (out && hasImmediateRepetition(out)) {
    flags.push({ code: 'repetition', detail: 'an adjacent phrase is repeated' });
  }
  if (out) {
    const unbalanced = hasUnbalancedDelimiters(out);
    if (unbalanced) flags.push({ code: 'delimiter_unbalanced', detail: `unmatched ${unbalanced}` });
  }
  if (missingTags.length) {
    flags.push({ code: 'tag_missing', detail: missingTags.join(' ') });
  }
  return flags;
}

export function isHardFailure(flags) {
  return flags.some((f) => f.code === 'empty' || f.code === 'script_mismatch' || f.code === 'han_residue');
}

export function countFlags(records) {
  const counts = {};
  for (const r of records) {
    for (const f of r.flags ?? []) counts[f.code] = (counts[f.code] ?? 0) + 1;
  }
  return counts;
}
