/**
 * Language tiers.
 *
 * The five languages in LANGS ("verified") keep their tuned prompts, review
 * routing and quality checks unchanged. Every other language that the bundled
 * faster-whisper 1.2.1 can return is "experimental": it uses the generic
 * prompt path, gets a warning, and skips automatic review unless a review model
 * is chosen explicitly. This allowlist is the ASR capability list, not a
 * per-language prompt table; ICU names are only used for display.
 */

import { LANGS } from './config.mjs';

// Mirrors faster_whisper.tokenizer._LANGUAGE_CODES (faster-whisper 1.2.1).
export const ASR_LANGUAGE_CODES = Object.freeze([
  'af', 'am', 'ar', 'as', 'az', 'ba', 'be', 'bg', 'bn', 'bo', 'br', 'bs', 'ca',
  'cs', 'cy', 'da', 'de', 'el', 'en', 'es', 'et', 'eu', 'fa', 'fi', 'fo', 'fr',
  'gl', 'gu', 'ha', 'haw', 'he', 'hi', 'hr', 'ht', 'hu', 'hy', 'id', 'is', 'it',
  'ja', 'jw', 'ka', 'kk', 'km', 'kn', 'ko', 'la', 'lb', 'ln', 'lo', 'lt', 'lv',
  'mg', 'mi', 'mk', 'ml', 'mn', 'mr', 'ms', 'mt', 'my', 'ne', 'nl', 'nn', 'no',
  'oc', 'pa', 'pl', 'ps', 'pt', 'ro', 'ru', 'sa', 'sd', 'si', 'sk', 'sl', 'sn',
  'so', 'sq', 'sr', 'su', 'sv', 'sw', 'ta', 'te', 'tg', 'th', 'tk', 'tl', 'tr',
  'tt', 'uk', 'ur', 'uz', 'vi', 'yi', 'yo', 'zh', 'yue',
]);
const ASR_LANGUAGE_SET = new Set(ASR_LANGUAGE_CODES);
// Intl canonicalizes these legacy Whisper codes to other ISO codes.
const LOCALE_TO_ASR = new Map([['jv', 'jw'], ['fil', 'tl']]);
const LANGUAGE_CODE = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/;
const ENGLISH_NAMES = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });
const CHINESE_NAMES = new Intl.DisplayNames(['zh-Hans'], { type: 'language', fallback: 'none' });
// ICU 77 (bundled with Electron 40) has no display name for these two codes yet.
const NAME_FALLBACKS = new Map([
  ['ba', { name: 'Bashkir', native: '巴什基尔语' }],
  ['bo', { name: 'Tibetan', native: '藏语' }],
]);
const cache = new Map();

function displayName(displayNames, raw, code) {
  for (const candidate of [raw, code]) {
    try {
      const name = displayNames.of(candidate);
      if (name) return name;
    } catch {
      // Try the canonical code, then the small fallback table.
    }
  }
  return null;
}

/**
 * Resolve a language tag to its canonical ASR code and display metadata.
 * Case, region and legacy variants are normalized (EN, en-US, spa -> en/es).
 * Returns null for malformed codes and codes faster-whisper cannot identify.
 *
 * @param {string} value
 * @returns {{id:string,code:string,name:string,native:string,verified:boolean}|null}
 */
export function languageInfo(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw || !LANGUAGE_CODE.test(raw)) return null;
  if (cache.has(raw)) return cache.get(raw);

  let info = null;
  let localeBase = '';
  try {
    localeBase = new Intl.Locale(raw).language.toLowerCase();
  } catch {
    localeBase = '';
  }
  const id = LOCALE_TO_ASR.get(localeBase) ?? localeBase;
  if (ASR_LANGUAGE_SET.has(id)) {
    if (Object.hasOwn(LANGS, id)) {
      // Keep the exact tuned profile unchanged; verified variants share its id.
      info = { ...LANGS[id], id, verified: true };
    } else {
      const fallback = NAME_FALLBACKS.get(id);
      const name = displayName(ENGLISH_NAMES, raw, id) || fallback?.name || id;
      const native = displayName(CHINESE_NAMES, raw, id) || fallback?.native || name;
      info = { id, code: raw, name, native, verified: false };
    }
  }
  cache.set(raw, info);
  return info;
}

export function isVerifiedLanguage(value) {
  return Boolean(languageInfo(value)?.verified);
}

export function isExperimentalLanguage(value) {
  const info = languageInfo(value);
  return Boolean(info && !info.verified);
}
