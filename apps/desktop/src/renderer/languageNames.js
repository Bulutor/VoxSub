/**
 * Localized label for a language code.
 *
 * The five verified languages use the hand-written locale labels. Anything
 * else (for example an experimental source detected as "es" or "fr") falls
 * back to ICU display names, so no per-language table is needed in the UI.
 */
import { languageInfo } from '../../../../packages/translator-core/src/languages.mjs';

const displayNames = new Map();

export function languageLabel(code, t, locale = 'en') {
  if (!code) return '';
  if (code === 'auto') return t('lang.auto');
  const translated = t(`lang.${code}`, { defaultValue: '' });
  if (translated) return translated;
  const info = languageInfo(code);
  const lookup = String(code).toLowerCase();
  const language = /^zh/i.test(locale) ? 'zh-Hans' : (/^th/i.test(locale) ? 'th' : 'en');
  try {
    let names = displayNames.get(language);
    if (!names) {
      names = new Intl.DisplayNames([language], { type: 'language', fallback: 'code' });
      displayNames.set(language, names);
    }
    const name = names.of(lookup);
    if (name && name !== lookup) return name;
  } catch {
    // Fall through to the shared ASR-language name fallback.
  }
  if (info) return language === 'zh-Hans' ? info.native : info.name;
  return code;
}
