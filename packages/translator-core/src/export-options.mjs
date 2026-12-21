/** Selectable export products. Metadata (00 config + manifest) is always written. */
export const EXPORT_ARTIFACT_KEYS = Object.freeze([
  'original_video',
  'translated_video',
  'bilingual_video',
  'original_srt',
  'translated_srt',
  'bilingual_srt',
]);

/** Only the translated video is checked by default in the export dialog. */
export const DEFAULT_EXPORT_ARTIFACT_KEYS = Object.freeze(['translated_video']);

export function normalizeExportSelection(input) {
  if (!Array.isArray(input)) return [...DEFAULT_EXPORT_ARTIFACT_KEYS];
  const wanted = new Set(input.map((item) => String(item)));
  return EXPORT_ARTIFACT_KEYS.filter((key) => wanted.has(key));
}
