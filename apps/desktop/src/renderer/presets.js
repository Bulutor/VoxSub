/**
 * Duration presets for the desktop composer.
 *
 * P0 quality-first defaults: duration must not silently disable review or
 * downgrade ASR. Every preset applies the same quality settings; the user can
 * still change individual controls explicitly (e.g. soft subtitles or off).
 * Review uses the quality sampling policy (flagged + high-risk + 15% random).
 * ASR prefers the best model that is already downloaded; falling back keeps a
 * preset usable before large-v3 is on disk.
 */
export const DURATION_PRESETS = [
  { key: 'under1', maxSeconds: 60 },
  { key: '1to5', maxSeconds: 300 },
  { key: '5to10', maxSeconds: 600 },
  { key: '10to30', maxSeconds: 1800 },
  { key: 'over30', maxSeconds: Infinity },
];

const BASE = {
  draftModel: 'qwen3.5-4b',
  encoder: 'auto',
  stylePreset: 'landscape',
  asrDevice: 'auto',
  bilingual: false,
};

const QUALITY_PRESET = {
  review: 'flagged',
  reviewModel: 'auto',
  burn: 'hard',
  asrPreference: ['large-v3', 'medium', 'small'],
};

const PRESET_CONFIG = Object.fromEntries(
  DURATION_PRESETS.map((preset) => [preset.key, QUALITY_PRESET]),
);

function downloadedAsr(asrModels, id) {
  return asrModels.some((item) => item.id === id && item.downloaded);
}

export function presetConfig(key, asrModels = []) {
  const config = PRESET_CONFIG[key];
  if (!config) return null;
  const asrModel = config.asrPreference.find((id) => downloadedAsr(asrModels, id))
    || asrModels.find((item) => item.downloaded)?.id
    || 'small';
  return {
    ...BASE,
    review: config.review,
    reviewModel: config.reviewModel,
    burn: config.burn,
    asrModel,
  };
}

export function durationPresetForSeconds(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value)) return null;
  return DURATION_PRESETS.find((item) => value < item.maxSeconds)?.key ?? 'over30';
}
