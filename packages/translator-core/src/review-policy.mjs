/**
 * Review coverage policy and small deterministic helpers.
 *
 * The 2026-12-18 P0 quality mode is intentionally conservative:
 *   - every cue carrying a validation flag is reviewed;
 *   - every cue with a high-risk signal is reviewed;
 *   - remaining cues are randomly sampled inside time strata (15% by default).
 * A sampled cue is only flagged as a review conflict when the two models
 * disagree materially. It is never silently replaced by the second model.
 */

import { normalizeForCompare } from './validate.mjs';

export const DEFAULT_REVIEW_SAMPLE_RATE = 0.15;
export const DEFAULT_REVIEW_STRATUM_MS = 5 * 60 * 1000;
export const REVIEW_CONFLICT_SIMILARITY = 0.6;

const NEGATION_PATTERNS = [
  /\b(?:not|no|never|none|nobody|nothing|neither|nor|without|cannot|can't|won't|don't|doesn't|didn't|isn't|aren't|wasn't|weren't|haven't|hasn't|hadn't|shouldn't|wouldn't|couldn't|mustn't)\b|n't\b/iu,
  /[不沒没无無未别別勿]/u,
  /ない|ません|なかった|なくて|なく|じゃない|ではない|無い|禁止|だめ|駄目/u,
  /않|없|못|아니|금지|불가|말라/u,
  /ไม่|ไม่ได้|ไม่เคย|อย่า|ห้าม|ไม่มี/u,
];

const ENTITY_OR_CODE = [
  /\b(?=[A-Za-z0-9_.-]*\d)(?=[A-Za-z0-9_.-]*[A-Za-z])[A-Za-z0-9][A-Za-z0-9_.-]*\b/g,
  /\b[A-Z]{2,}[A-Z0-9&.-]*\b/g,
  /https?:\/\/[^\s<>"'，。；！？、）】》]+/giu,
  /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/giu,
];

export function clampSampleRate(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return DEFAULT_REVIEW_SAMPLE_RATE;
  return Math.min(1, Math.max(0, numeric));
}

/** FNV-1a over UTF-16 code units; deterministic across platforms. */
export function fnv1a32(text) {
  let hash = 0x811c9dc5;
  for (const ch of String(text ?? '')) {
    hash ^= ch.codePointAt(0);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function deriveReviewSeed({ sourceLang, targetLang, cues }) {
  const body = cues.map((cue) => `${cue.startMs}:${cue.endMs}:${cue.text}`).join('\n');
  return fnv1a32(`${sourceLang}|${targetLang}|${body}`);
}

/** 1 = identical; 0 = completely different. Used only to flag review conflicts. */
export function textSimilarity(a, b) {
  const left = [...normalizeForCompare(a)];
  const right = [...normalizeForCompare(b)];
  if (!left.length && !right.length) return 1;
  if (!left.length || !right.length) return 0;
  if (left.join('') === right.join('')) return 1;
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i++) {
    const current = [i];
    for (let j = 1; j <= right.length; j++) {
      const substitution = previous[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1);
      current.push(Math.min(previous[j] + 1, current[j - 1] + 1, substitution));
    }
    previous = current;
  }
  return 1 - previous[right.length] / Math.max(left.length, right.length);
}

/**
 * Cheap, language-agnostic evidence that a cue deserves 100% review coverage.
 * These are conservative hints, not assertions that the translation is wrong.
 */
export function detectRiskReasons({ source = '', target = '', glossary = [] } = {}) {
  const src = String(source ?? '');
  const out = String(target ?? '');
  const reasons = [];
  if (/[\p{N}%‰$€£¥₹￥฿₩]/u.test(src) || /[\p{N}%‰$€£¥₹￥฿₩]/u.test(out)) {
    reasons.push('number_or_unit');
  }
  if (ENTITY_OR_CODE.some((pattern) => {
    pattern.lastIndex = 0;
    return pattern.test(src);
  })) {
    reasons.push('entity_or_code');
  }
  // Check the source only. Common positive phrases in the target (Chinese
  // "不错", Japanese "少なくない" etc.) would otherwise make high-risk
  // coverage explode without adding useful signal. A source negation is what
  // the translation must preserve.
  if (NEGATION_PATTERNS.some((pattern) => pattern.test(src))) {
    reasons.push('negation');
  }
  if (glossary.length) {
    const sourceText = normalizeForCompare(src);
    const targetText = normalizeForCompare(out);
    const hit = glossary.some((entry) => {
      const term = normalizeForCompare(entry?.source);
      const expected = normalizeForCompare(entry?.target);
      return (term && sourceText.includes(term)) || (expected && targetText.includes(expected));
    });
    if (hit) reasons.push('glossary');
  }
  return reasons;
}

function pushReason(map, id, reason) {
  if (!map.has(id)) map.set(id, []);
  const list = map.get(id);
  if (!list.includes(reason)) list.push(reason);
}

/**
 * Select which cues get a second-model candidate.
 *
 * `reviewMode: 'flagged'` is the quality mode (flags + high-risk + stratified
 * random sample). `all` selects every cue, and `off` selects none. The random
 * sample is taken from cues not already selected, stratified by start time,
 * with a reproducible seed. Ties are broken by hash(seed|id).
 */
export function planReviewSelection({
  items = [],
  reviewMode = 'flagged',
  sampleRate = DEFAULT_REVIEW_SAMPLE_RATE,
  seed = 0,
  glossary = [],
  stratumMs = DEFAULT_REVIEW_STRATUM_MS,
} = {}) {
  const rate = clampSampleRate(sampleRate);
  const reasonsById = new Map();
  const riskById = new Map();
  const counts = { total: items.length, flagged: 0, highRisk: 0, sampled: 0, selected: 0 };
  const off = reviewMode === 'off';

  for (const item of items) {
    const flags = Array.isArray(item.flags) ? item.flags : [];
    const risk = detectRiskReasons({
      source: item.sourceText ?? item.protected?.text ?? '',
      target: item.draftText || item.targetText || '',
      glossary,
    });
    if (flags.length) counts.flagged++;
    if (risk.length) {
      counts.highRisk++;
      riskById.set(item.id, risk);
    }
    if (off) continue;
    if (reviewMode === 'all') {
      pushReason(reasonsById, item.id, 'all');
      continue;
    }
    if (flags.length) pushReason(reasonsById, item.id, 'flagged');
    if (risk.length) pushReason(reasonsById, item.id, 'high_risk');
  }

  if (!off && reviewMode !== 'all' && rate > 0) {
    const width = Math.max(1, Number(stratumMs) || DEFAULT_REVIEW_STRATUM_MS);
    const strata = new Map();
    for (const item of items) {
      if (reasonsById.has(item.id)) continue;
      const index = Math.floor(Math.max(0, Number(item.startMs) || 0) / width);
      if (!strata.has(index)) strata.set(index, []);
      strata.get(index).push(item);
    }
    for (const group of strata.values()) {
      const take = Math.min(group.length, Math.max(1, Math.round(group.length * rate)));
      const picked = [...group].sort((a, b) => {
        const diff = fnv1a32(`${seed}|${a.id}`) - fnv1a32(`${seed}|${b.id}`);
        return diff || Number(a.id) - Number(b.id);
      }).slice(0, take);
      for (const item of picked) {
        pushReason(reasonsById, item.id, 'random_sample');
        counts.sampled++;
      }
    }
  }

  counts.selected = reasonsById.size;
  return {
    reasonsById,
    riskById,
    counts,
    sampleRate: rate,
    seed: Number(seed) >>> 0,
    stratumMs: Number(stratumMs) || DEFAULT_REVIEW_STRATUM_MS,
  };
}
