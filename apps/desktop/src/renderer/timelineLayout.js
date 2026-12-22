/**
 * Vertical sizing and lane allocation for the bilingual subtitle timeline.
 *
 * Each cue draws a source/translation pair on one of three explicit tracks
 * (layer 0 = bottom, 1 = middle, 2 = top). Empty tracks are not rendered.
 */

import { normalizeCueLayer } from '../../../../packages/translator-core/src/subtitle-style.mjs';

export const TIMELINE_CUE_HEIGHT = 28;
export const TIMELINE_ROW_GAP = 5;
export const TIMELINE_GROUP_GAP = 10;
export const TIMELINE_MAX_GROUPS = 3;
export const TIMELINE_RULER_HEIGHT = 24;
export const TIMELINE_VIDEO_GAP = 10;
export const TIMELINE_VIDEO_HEIGHT = 52;

export function timelineGroupsHeight(groupCount) {
  const count = Math.max(0, Math.round(Number(groupCount) || 0));
  if (!count) return 0;
  return count * (TIMELINE_CUE_HEIGHT * 2 + TIMELINE_ROW_GAP)
    + (count - 1) * TIMELINE_GROUP_GAP;
}

/**
 * Natural height inside `.ed-timeline-scroll` for the given number of groups.
 * The video strip is included when present, matching the on-screen order:
 * ruler -> cue groups -> gap -> video film strip.
 */
export function timelineContentHeight(groupCount, { hasVideoTrack = true } = {}) {
  return TIMELINE_RULER_HEIGHT
    + timelineGroupsHeight(groupCount)
    + (hasVideoTrack ? TIMELINE_VIDEO_GAP + TIMELINE_VIDEO_HEIGHT : 0);
}

/**
 * Group cues by their explicit track layer. Only non-empty tracks are shown,
 * ordered top-to-bottom (highest layer first). Cues inside a track stay in
 * chronological order; an explicit layer is not rebalanced automatically.
 */
export function timelineTrackGroups(cues) {
  const buckets = new Map();
  (cues ?? []).forEach((cue, index) => {
    const layer = normalizeCueLayer(cue?.layer);
    if (!buckets.has(layer)) buckets.set(layer, []);
    buckets.get(layer).push({ cue, index });
  });
  return [...buckets.entries()]
    .sort(([a], [b]) => b - a)
    .map(([layer, items]) => ({
      layer,
      items: items.sort((a, b) => (
        Number(a.cue.startMs) - Number(b.cue.startMs)
        || Number(a.cue.endMs) - Number(b.cue.endMs)
        || a.index - b.index
      )),
    }));
}
