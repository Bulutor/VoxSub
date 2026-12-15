/**
 * Duration presets for the desktop composer.
 *
 * The trade-off is deliberate:
 * - short clips may spend time on quality (review all, hard subtitles)
 * - long clips spend time on throughput (no review, soft subtitles)
 * ASR prefers the best model that is already downloaded; falling back to small
 * keeps a preset one click even before medium/large-v3 is on disk.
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

const PRESET_CONFIG = {
  under1: {
    review: 'all',
    reviewModel: 'auto',
    burn: 'hard',
    asrPreference: ['large-v3', 'medium', 'small'],
  },
  '1to5': {
    review: 'flagged',
    reviewModel: 'qwen3.5-4b',
    burn: 'hard',
    asrPreference: ['medium', 'small'],
  },
  '5to10': {
    review: 'flagged',
    reviewModel: 'qwen3.5-4b',
    burn: 'hard',
    asrPreference: ['medium', 'small'],
  },
  '10to30': {
    review: 'off',
    reviewModel: 'off',
    burn: 'soft',
    asrPreference: ['small'],
  },
  over30: {
    review: 'off',
    reviewModel: 'off',
    burn: 'soft',
    asrPreference: ['small'],
  },
};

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
