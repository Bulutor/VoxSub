/**
 * Static configuration for the translation core.
 *
 * 2026-12-18 quality baseline (P0):
 * - Qwen3.5:4b stays the fast batch draft model.
 * - When review is enabled, HY-MT1.5:7B is resolved for every supported
 *   direction. The earlier 2026-11-07 blind test had only a few cues for most
 *   directions, so its partial map is no longer a reason to silently skip QA.
 * - Quality mode defaults to the best installed Whisper model (large-v3).
 *
 * The desktop UI may still override the draft and review model per job.
 */

export const LANGS = {
  zh: { name: 'Chinese (Simplified)', code: 'zh-Hans', native: '中文' },
  th: { name: 'Thai', code: 'th', native: '泰语' },
  ja: { name: 'Japanese', code: 'ja', native: '日语' },
  ko: { name: 'Korean', code: 'ko', native: '韩语' },
  en: { name: 'English', code: 'en', native: '英语' },
};

export const SUPPORTED_LANGS = Object.keys(LANGS);

/**
 * Every supported direction resolves to the dedicated translation model for
 * `auto`. The desktop UI reads this map to show which reviewer a pair will use.
 * `auto` source language resolves to null until ASR has identified the source.
 */
const HY_REVIEW_MODEL = 'hy-mt-7b';
export const REVIEW_BY_PAIR = Object.fromEntries(
  SUPPORTED_LANGS.flatMap((source) => SUPPORTED_LANGS
    .filter((target) => target !== source)
    .map((target) => [`${source}-${target}`, HY_REVIEW_MODEL])),
);

/**
 * Every profile is a complete, runnable description. Adding a model here is
 * enough for the CLI and the desktop picker to use it.
 */
export const MODELS = {
  'qwen3.5-4b': {
    id: 'qwen3.5-4b',
    model: 'qwen3.5:4b',
    label: 'Qwen3.5 4B',
    mode: 'chat-json',
    batchSize: 8,
    maxBatchChars: 700,
    think: false,
    temperature: 0.2,
    numCtx: 4096,
    numPredict: 2048,
  },
  'hy-mt-7b': {
    id: 'hy-mt-7b',
    model: 'demonbyron/HY-MT1.5-7B:Q4_K_M',
    label: 'HY-MT1.5 7B',
    mode: 'plain-per-cue',
    batchSize: 1,
    temperature: 0.3,
    numCtx: 4096,
    numPredict: 512,
  },
  'translategemma-4b': {
    id: 'translategemma-4b',
    model: 'translategemma:4b',
    label: 'TranslateGemma 4B',
    mode: 'plain-per-cue',
    batchSize: 1,
    temperature: 0.1,
    numCtx: 4096,
    numPredict: 512,
  },
  'gemma3-4b': {
    id: 'gemma3-4b',
    model: 'gemma3:4b',
    label: 'Gemma3 4B',
    mode: 'chat-json',
    batchSize: 4,
    maxBatchChars: 500,
    think: false,
    temperature: 0.2,
    numCtx: 4096,
    numPredict: 2048,
  },
};

export const DEFAULT_DRAFT_MODEL = 'qwen3.5-4b';
export const DEFAULT_REVIEW_MODEL = 'auto';
export const REVIEW_MODEL_AUTO = 'auto';
export const REVIEW_MODEL_OFF = 'off';
export const DEFAULT_ASR_MODEL = 'large-v3';
export const DEFAULT_KEEP_ALIVE = '2h';
export const KEEP_ALIVE_CHOICES = ['2h', '4h', '8h', 'forever'];

/** Rough VRAM footprints used only for the desktop residency guard. */
export const MODEL_VRAM_GB = {
  'qwen3.5-4b': 3.3,
  'hy-mt-7b': 4.3,
  'translategemma-4b': 3.1,
  'gemma3-4b': 3.3,
};

export const ASR_VRAM_GB = {
  small: 0.5,
  medium: 1.5,
  'large-v3': 3.0,
  'qwen3-asr-1.7b': 4.4,
};

/** Generic profile for a model that was pulled after this build shipped. */
function fallbackProfile(name) {
  return {
    id: name,
    model: name,
    label: name,
    mode: 'chat-json',
    batchSize: 4,
    maxBatchChars: 500,
    think: false,
    temperature: 0.2,
    numCtx: 8192,
    numPredict: 2048,
    custom: true,
  };
}

/**
 * Accept a profile id (`qwen3.5-4b`) or the exact Ollama tag (`qwen3.5:4b`).
 * Unknown tags stay usable instead of crashing the job.
 */
export function profileForModel(model) {
  const value = String(model ?? '').trim();
  if (!value) return MODELS[DEFAULT_DRAFT_MODEL];
  if (MODELS[value]) return MODELS[value];
  const byTag = Object.values(MODELS).find((item) => item.model === value);
  if (byTag) return byTag;
  return fallbackProfile(value);
}

export const JSON_SCHEMA = {
  type: 'object',
  properties: {
    translations: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          text: { type: 'string' },
        },
        required: ['id', 'text'],
      },
    },
  },
  required: ['translations'],
};

export function pairKey(sourceLang, targetLang) {
  return `${sourceLang}-${targetLang}`;
}

export function reviewModelForPair(sourceLang, targetLang) {
  if (!sourceLang || sourceLang === 'auto' || !targetLang || sourceLang === targetLang) return null;
  return REVIEW_BY_PAIR[pairKey(sourceLang, targetLang)] ?? null;
}

/**
 * Resolve the per-job review choice.
 * - `auto` keeps the blind-test routing.
 * - `off` disables the review pass even when reviewMode is flagged/all.
 * - anything else is treated as an explicit model id or Ollama tag.
 */
export function resolveReviewProfile(sourceLang, targetLang, reviewModel) {
  const choice = String(reviewModel ?? DEFAULT_REVIEW_MODEL).trim();
  if (choice === REVIEW_MODEL_OFF) return null;
  if (!choice || choice === REVIEW_MODEL_AUTO) {
    const id = reviewModelForPair(sourceLang, targetLang);
    return id ? profileForModel(id) : null;
  }
  return profileForModel(choice);
}
