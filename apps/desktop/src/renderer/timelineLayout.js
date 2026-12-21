/**
 * Vertical sizing and lane allocation for the bilingual subtitle timeline.
 *
 * A cue draws two bars (source above translation), so the agreed maximum of
 * four vertical bars means at most two overlapping cue groups. Non-overlapping
 * cues stay on the first group; extra groups appear only for real time overlap.
 */

export const TIMELINE_CUE_HEIGHT = 28;
export const TIMELINE_ROW_GAP = 5;
export const TIMELINE_GROUP_GAP = 10;
export const TIMELINE_MAX_GROUPS = 2;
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
 * Greedy interval partitioning: a later cue can share the earliest lane whose
 * previous cue has already ended. Overlap beyond the two-group limit wraps
 * deterministically; the scrollbar still keeps every cue reachable.
 */
export function assignTimelineLanes(cues, { maxGroups = TIMELINE_MAX_GROUPS } = {}) {
  const limit = Math.max(1, Math.round(Number(maxGroups) || TIMELINE_MAX_GROUPS));
  const sorted = [...(cues ?? [])].sort((a, b) => (
    Number(a.startMs) - Number(b.startMs)
    || Number(a.endMs) - Number(b.endMs)
    || String(a.id).localeCompare(String(b.id))
  ));
  const laneEnds = [];
  const lanes = new Map();
  for (const cue of sorted) {
    const start = Number(cue.startMs) || 0;
    const end = Number(cue.endMs) || 0;
    let lane = laneEnds.findIndex((laneEnd) => laneEnd <= start + 1);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(end);
    } else {
      laneEnds[lane] = end;
    }
    lanes.set(cue.id, lane % limit);
  }
  return lanes;
}

export function timelineLaneCount(lanes, maxGroups = TIMELINE_MAX_GROUPS) {
  let highest = -1;
  for (const lane of lanes.values()) highest = Math.max(highest, lane);
  return Math.max(1, Math.min(maxGroups, highest + 1));
}
