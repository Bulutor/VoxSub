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

export function targetScriptRatio(text, targetLang) {
  const re = SCRIPT[targetLang];
  if (!re) return 1;
  const chars = [...String(text ?? '')].filter((ch) => /\p{L}/u.test(ch));
  if (!chars.length) return 0;
  return chars.filter((ch) => re.test(ch)).length / chars.length;
}

export function extractNumbers(text) {
  return [...String(text ?? '').matchAll(/\d+(?:[.,]\d+)?/g)].map((m) => m[0]);
}

/**
 * @param {{source:string,target:string,targetLang:string,missingTags?:string[]}} input
 * @returns {{code:string,detail:string}[]}
 */
export function validateCue({ source, target, targetLang, missingTags = [] }) {
  const flags = [];
  const out = String(target ?? '').trim();
  if (!out) flags.push({ code: 'empty', detail: 'empty output' });
  if (out && normalizeForCompare(out) === normalizeForCompare(source)) {
    flags.push({ code: 'untranslated', detail: 'output equals source' });
  }
  const script = targetScriptRatio(out, targetLang);
  if (out && script < 0.2) {
    flags.push({ code: 'script_mismatch', detail: `target script ratio ${script.toFixed(2)}` });
  }
  const ratio = out.length / Math.max(1, String(source ?? '').length);
  if (out && (ratio > 3.5 || ratio < 0.25)) {
    flags.push({ code: 'length_outlier', detail: `length ratio ${ratio.toFixed(2)}` });
  }
  const srcNums = extractNumbers(source);
  if (srcNums.length) {
    const missing = srcNums.filter((n) => !out.includes(n));
    if (missing.length) flags.push({ code: 'number_missing', detail: missing.join(', ') });
  }
  if (missingTags.length) {
    flags.push({ code: 'tag_missing', detail: missingTags.join(' ') });
  }
  return flags;
}

export function isHardFailure(flags) {
  return flags.some((f) => f.code === 'empty' || f.code === 'script_mismatch');
}

export function countFlags(records) {
  const counts = {};
  for (const r of records) {
    for (const f of r.flags ?? []) counts[f.code] = (counts[f.code] ?? 0) + 1;
  }
  return counts;
}
