/** Script-based source-language detection for the five v1 languages. */

export const DETECT_PATTERNS = {
  th: /[\u0E00-\u0E7F]/u,
  ko: /[\uAC00-\uD7AF]/u,
  ja: /[\u3040-\u30FF]/u,
  zh: /[\u4E00-\u9FFF]/u,
  en: /[A-Za-z]/u,
};

/**
 * Detect one of th/ko/ja/zh/en from text.
 * Han-only Japanese is ambiguous; the caller should require --source in that case.
 */
export function detectLanguage(text) {
  const chars = [...String(text ?? '')].filter((ch) => /\p{L}/u.test(ch));
  const counts = { th: 0, ko: 0, ja: 0, zh: 0, en: 0 };
  for (const ch of chars) {
    if (DETECT_PATTERNS.th.test(ch)) counts.th++;
    else if (DETECT_PATTERNS.ko.test(ch)) counts.ko++;
    else if (DETECT_PATTERNS.ja.test(ch)) counts.ja++;
    else if (DETECT_PATTERNS.zh.test(ch)) counts.zh++;
    else if (DETECT_PATTERNS.en.test(ch)) counts.en++;
  }
  const total = chars.length;
  if (!total) return { lang: null, confidence: 0, counts, total };

  // Japanese usually contains kana; if so, count kana + Han as Japanese evidence.
  if (counts.ja > 0) {
    const jaEvidence = counts.ja + counts.zh;
    return { lang: 'ja', confidence: jaEvidence / total, counts, total };
  }

  const ordered = ['ko', 'th', 'zh', 'en'];
  let best = ordered[0];
  for (const lang of ordered) if (counts[lang] > counts[best]) best = lang;
  return { lang: best, confidence: counts[best] / total, counts, total };
}
