/** Confidence and script checks for ASR text recovered from uncertain audio. */

const HAN = /[\u3400-\u4DBF\u4E00-\u9FFF]/u;
const KANA = /[\u3040-\u30FF]/u;
const HANGUL = /[\uAC00-\uD7AF\u1100-\u11FF]/u;
const THAI = /[\u0E00-\u0E7F]/u;
const LATIN = /\p{Script=Latin}/u;

export const DEFAULT_RECOVERY_THRESHOLDS = Object.freeze({
  minAvgLogprob: -1.0,
  maxNoSpeechProb: 0.5,
  maxCompressionRatio: 2.4,
});

function letters(text) {
  return [...String(text ?? '')].filter((ch) => /\p{L}/u.test(ch));
}

/**
 * Reject obvious script mixing for supported ASR languages. Unknown
 * (experimental) languages are not gated by script.
 */
export function scriptFitsLanguage(text, language) {
  const chars = letters(text);
  if (!chars.length) return false;
  const base = String(language ?? '').toLowerCase().split(/[-_]/)[0];
  const ratio = (test) => chars.filter((ch) => test.test(ch)).length / chars.length;
  if (base === 'zh') return ratio(HAN) >= 0.5 && !chars.some((ch) => KANA.test(ch));
  if (base === 'ja') return ratio((ch) => HAN.test(ch) || KANA.test(ch)) >= 0.5;
  if (base === 'ko') return ratio(HANGUL) >= 0.5;
  if (base === 'th') return ratio(THAI) >= 0.5;
  if (base === 'en') return ratio(LATIN) >= 0.5;
  return true;
}

function finiteNumber(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Decide whether a recovered ASR segment is trustworthy enough to become a
 * new subtitle. Missing metrics (older workers) skip only the numeric gates;
 * the script check still applies to supported languages.
 *
 * @param {{text?:string,avg_logprob?:number,no_speech_prob?:number,compression_ratio?:number}} segment
 * @param {string} language expected source language code
 * @param {{minAvgLogprob?:number,maxNoSpeechProb?:number,maxCompressionRatio?:number}} [options]
 */
export function evaluateRecoverySegment(segment, language, options = {}) {
  const thresholds = { ...DEFAULT_RECOVERY_THRESHOLDS, ...options };
  const text = String(segment?.text ?? '').trim();
  const reasons = [];
  if (!text) reasons.push('empty');
  const avgLogprob = finiteNumber(segment?.avg_logprob);
  if (avgLogprob != null && avgLogprob < thresholds.minAvgLogprob) reasons.push('low_confidence');
  const noSpeech = finiteNumber(segment?.no_speech_prob);
  if (noSpeech != null && noSpeech > thresholds.maxNoSpeechProb) reasons.push('no_speech');
  const compression = finiteNumber(segment?.compression_ratio);
  if (compression != null && compression > thresholds.maxCompressionRatio) reasons.push('repetition');
  if (text && !scriptFitsLanguage(text, language)) reasons.push('language_mismatch');
  return { ok: reasons.length === 0, reasons };
}
