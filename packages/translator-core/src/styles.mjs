/** Hard-subtitle style presets for libass force_style. */

export const STYLE_PRESETS = {
  landscape: { fontSize: 20, outline: 1, shadow: 0, marginV: 24 },
  vertical: { fontSize: 30, outline: 2, shadow: 0, marginV: 96 },
  movie: { fontSize: 18, outline: 1, shadow: 0, marginV: 36 },
};

export const FONT_BY_LANG = {
  th: 'Leelawadee UI',
  zh: 'Microsoft YaHei',
  ja: 'Yu Gothic UI',
  ko: 'Malgun Gothic',
  en: 'Arial',
};

export function styleForPreset(preset, lang) {
  const base = STYLE_PRESETS[preset] ?? STYLE_PRESETS.landscape;
  return {
    ...base,
    fontName: FONT_BY_LANG[lang] ?? FONT_BY_LANG.en,
  };
}
