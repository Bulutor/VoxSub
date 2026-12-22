/**
 * Subtitle timing rules shared by the timecode inputs, timeline drags and
 * keyboard nudges. Intervals are half-open: a cue may start exactly when the
 * previous cue ends, and shrinking one boundary never moves a neighbour.
 */

import { CUE_TRACK_COUNT, normalizeCueLayer } from '../../../../packages/translator-core/src/subtitle-style.mjs';

export const MIN_CUE_MS = 100;
export const NUDGE_STEP_MS = 100;

function finiteNumber(value, fallback) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function sameTrackOthers(cues, id) {
  const list = Array.isArray(cues) ? cues : [];
  const cue = list.find((item) => item.id === id);
  if (!cue) return [];
  const layer = normalizeCueLayer(cue.layer);
  return list.filter((item) => item.id !== id && normalizeCueLayer(item.layer) === layer);
}

/** Validate a proposed start/end pair against the minimum duration and every other cue. */
export function validateCueTiming(cues, id, startMs, endMs) {
  const list = Array.isArray(cues) ? cues : [];
  const cue = list.find((item) => item.id === id);
  if (!cue) return { ok: false, reason: 'invalid' };
  const start = finiteNumber(startMs, Number.NaN);
  const end = finiteNumber(endMs, Number.NaN);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0) {
    return { ok: false, reason: 'invalid' };
  }
  if (end - start < MIN_CUE_MS) return { ok: false, reason: 'tooShort' };
  for (const other of sameTrackOthers(list, id)) {
    const otherStart = finiteNumber(other.startMs, 0);
    const otherEnd = finiteNumber(other.endMs, 0);
    if (otherEnd > start && otherStart < end) {
      return { ok: false, reason: 'overlap', conflictId: other.id };
    }
  }
  return { ok: true };
}

/** Can this cue move to another track without overlapping a cue already there? */
export function validateCueTrackChange(cues, id, targetLayer) {
  const list = Array.isArray(cues) ? cues : [];
  const cue = list.find((item) => item.id === id);
  if (!cue) return { ok: false, reason: 'invalid' };
  const layer = normalizeCueLayer(targetLayer);
  const start = finiteNumber(cue.startMs, 0);
  const end = finiteNumber(cue.endMs, 0);
  for (const other of list) {
    if (other.id === id || normalizeCueLayer(other.layer) !== layer) continue;
    const otherStart = finiteNumber(other.startMs, 0);
    const otherEnd = finiteNumber(other.endMs, 0);
    if (otherEnd > start && otherStart < end) {
      return { ok: false, reason: 'overlap', conflictId: other.id };
    }
  }
  return { ok: true };
}

/**
 * Find the first free track in the requested cycle direction. "浮" always
 * checks all three tracks (the old +1 direction), "沉" the reverse, so an
 * occupied intermediate track is skipped rather than blocking a free one.
 */
export function findAvailableCueTrack(cues, id, direction) {
  const list = Array.isArray(cues) ? cues : [];
  const cue = list.find((item) => item.id === id);
  if (!cue) return null;
  const current = normalizeCueLayer(cue.layer);
  const step = Number(direction) < 0 ? -1 : 1;
  for (let distance = 1; distance < CUE_TRACK_COUNT; distance += 1) {
    const target = normalizeCueLayer(current + step * distance);
    if (validateCueTrackChange(list, id, target).ok) return target;
  }
  return null;
}

/**
 * Pick a track and interval for a new empty cue inserted after `afterId`.
 * Prefer the anchor cue's track; try the other tracks when there is no 100ms
 * room. Only same-track cues restrict the interval; snaps to other tracks are
 * allowed. Returns null when no track has enough room.
 */
export function findInsertionSlot(cues, afterId, {
  maxDurationMs = 1000,
  minDurationMs = MIN_CUE_MS,
} = {}) {
  const list = Array.isArray(cues) ? cues : [];
  if (!list.length) return null;
  const anchorIndex = list.findIndex((cue) => cue.id === afterId);
  const anchor = anchorIndex >= 0 ? list[anchorIndex] : list[list.length - 1];
  const start = finiteNumber(anchor?.endMs, 0);
  const anchorLayer = normalizeCueLayer(anchor?.layer);
  const maxDuration = Math.max(MIN_CUE_MS, Math.round(finiteNumber(maxDurationMs, 1000)));
  const minDuration = Math.max(1, Math.round(finiteNumber(minDurationMs, MIN_CUE_MS)));
  for (let step = 0; step < CUE_TRACK_COUNT; step += 1) {
    const layer = normalizeCueLayer(anchorLayer + step);
    const same = list.filter((cue) => cue.id !== anchor.id && normalizeCueLayer(cue.layer) === layer);
    const overlapsStart = same.some((cue) => (
      finiteNumber(cue.endMs, 0) > start && finiteNumber(cue.startMs, 0) <= start
    ));
    if (overlapsStart) continue;
    const upcoming = same
      .map((cue) => finiteNumber(cue.startMs, 0))
      .filter((value) => value > start);
    const nextStart = upcoming.length ? Math.min(...upcoming) : Number.POSITIVE_INFINITY;
    const end = Math.min(start + maxDuration, nextStart);
    if (end - start >= minDuration) {
      return { layer, startMs: start, endMs: Math.round(end) };
    }
  }
  return null;
}

function allowedMoveRanges(cues, id, duration, maxEnd) {
  const sorted = sameTrackOthers(cues, id)
    .map((cue) => ({
      startMs: Math.max(0, finiteNumber(cue.startMs, 0)),
      endMs: Math.max(0, finiteNumber(cue.endMs, 0)),
    }))
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const upper = Number.isFinite(maxEnd) ? maxEnd : Number.MAX_SAFE_INTEGER;
  const ranges = [];
  let cursor = 0;
  for (const other of sorted) {
    if (other.startMs - cursor >= duration) ranges.push([cursor, other.startMs - duration]);
    cursor = Math.max(cursor, other.endMs);
    if (cursor > upper) break;
  }
  if (upper - cursor >= duration) ranges.push([cursor, upper - duration]);
  return ranges;
}

function nearestInRanges(value, ranges) {
  let best = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const [min, max] of ranges) {
    const candidate = clamp(value, min, max);
    const distance = Math.abs(candidate - value);
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * Clamp a timeline drag. `start`/`end` trim one boundary and hold the other;
 * `move` keeps the cue duration and chooses the nearest gap where it fits.
 * Existing overlapping drafts stay untouched until a valid trim/move exists.
 */
export function clampDragTiming(cues, id, desired, { mode = 'move', durationMs = 0 } = {}) {
  const list = Array.isArray(cues) ? cues : [];
  const cue = list.find((item) => item.id === id);
  if (!cue) return { startMs: finiteNumber(desired?.startMs, 0), endMs: finiteNumber(desired?.endMs, 0) };
  const others = sameTrackOthers(list, id);
  const limit = Number(durationMs) > 0 ? Math.round(Number(durationMs)) : Number.POSITIVE_INFINITY;

  if (mode === 'start') {
    const end = finiteNumber(desired?.endMs, cue.endMs);
    let minStart = 0;
    for (const other of others) {
      if (finiteNumber(other.startMs, 0) < end) minStart = Math.max(minStart, finiteNumber(other.endMs, 0));
    }
    const maxStart = end - MIN_CUE_MS;
    if (maxStart < minStart) return { startMs: cue.startMs, endMs: end };
    const start = clamp(Math.round(finiteNumber(desired?.startMs, cue.startMs)), minStart, maxStart);
    return { startMs: start, endMs: end };
  }

  if (mode === 'end') {
    const start = finiteNumber(desired?.startMs, cue.startMs);
    let maxEnd = limit;
    for (const other of others) {
      if (finiteNumber(other.endMs, 0) > start) maxEnd = Math.min(maxEnd, finiteNumber(other.startMs, 0));
    }
    const minEnd = start + MIN_CUE_MS;
    if (maxEnd < minEnd) return { startMs: start, endMs: cue.endMs };
    const end = clamp(Math.round(finiteNumber(desired?.endMs, cue.endMs)), minEnd, maxEnd);
    return { startMs: start, endMs: end };
  }

  const duration = Math.max(MIN_CUE_MS, Math.round(finiteNumber(cue.endMs, 0) - finiteNumber(cue.startMs, 0)));
  const maxEnd = Number.isFinite(limit) ? Math.max(limit, cue.endMs) : Number.POSITIVE_INFINITY;
  const ranges = allowedMoveRanges(list, id, duration, maxEnd);
  if (!ranges.length) return { startMs: cue.startMs, endMs: cue.endMs };
  const start = nearestInRanges(finiteNumber(desired?.startMs, cue.startMs), ranges);
  return { startMs: Math.round(start), endMs: Math.round(start + duration) };
}

/** Nearest snap target within the tolerance; returns `target: null` on a miss. */
export function snapTimingValue(value, targets = [], toleranceMs = 0) {
  let target = null;
  let distance = Number.POSITIVE_INFINITY;
  for (const candidate of targets) {
    const numeric = Number(candidate);
    if (!Number.isFinite(numeric)) continue;
    const currentDistance = Math.abs(numeric - value);
    if (currentDistance <= toleranceMs && currentDistance < distance) {
      target = numeric;
      distance = currentDistance;
    }
  }
  return { value: target === null ? value : target, target };
}

/** Clamp a drag, then magnetically align its moving edge(s) to playhead/tick targets. */
export function snapDragTiming(cues, id, desired, {
  mode = 'move',
  durationMs = 0,
  targets = [],
  toleranceMs = 0,
} = {}) {
  const bounded = clampDragTiming(cues, id, desired, { mode, durationMs });
  if (!(toleranceMs > 0) || !targets.length) return { ...bounded, snapMs: null };

  if (mode === 'start' || mode === 'end') {
    const edge = mode === 'start' ? bounded.startMs : bounded.endMs;
    const hit = snapTimingValue(edge, targets, toleranceMs);
    if (hit.target === null) return { ...bounded, snapMs: null };
    const candidate = mode === 'start'
      ? { ...bounded, startMs: hit.value }
      : { ...bounded, endMs: hit.value };
    const rechecked = clampDragTiming(cues, id, candidate, { mode, durationMs });
    const actual = mode === 'start' ? rechecked.startMs : rechecked.endMs;
    return actual === hit.value ? { ...rechecked, snapMs: hit.value } : { ...bounded, snapMs: null };
  }

  const duration = bounded.endMs - bounded.startMs;
  const startHit = snapTimingValue(bounded.startMs, targets, toleranceMs);
  const endHit = snapTimingValue(bounded.endMs, targets, toleranceMs);
  let delta = null;
  let snapMs = null;
  const startDistance = startHit.target === null ? Infinity : Math.abs(startHit.value - bounded.startMs);
  const endDistance = endHit.target === null ? Infinity : Math.abs(endHit.value - bounded.endMs);
  if (startDistance <= endDistance && startHit.target !== null) {
    delta = startHit.value - bounded.startMs;
    snapMs = startHit.value;
  } else if (endHit.target !== null) {
    delta = endHit.value - bounded.endMs;
    snapMs = endHit.value;
  }
  if (delta === null) return { ...bounded, snapMs: null };
  const candidate = { startMs: bounded.startMs + delta, endMs: bounded.startMs + delta + duration };
  const rechecked = clampDragTiming(cues, id, candidate, { mode: 'move', durationMs });
  const landed = rechecked.startMs === snapMs || rechecked.endMs === snapMs;
  return landed ? { ...rechecked, snapMs } : { ...bounded, snapMs: null };
}

/** Keyboard nudge: `move` shifts both boundaries, `start`/`end` trim one. */
export function nudgeCueTiming(cues, id, mode, deltaMs, durationMs = 0) {
  const list = Array.isArray(cues) ? cues : [];
  const cue = list.find((item) => item.id === id);
  if (!cue) return { startMs: 0, endMs: 0, changed: false };
  const delta = Math.round(Number(deltaMs) || 0);
  const desired = mode === 'move'
    ? { startMs: cue.startMs + delta, endMs: cue.endMs + delta }
    : mode === 'start'
      ? { startMs: cue.startMs + delta, endMs: cue.endMs }
      : { startMs: cue.startMs, endMs: cue.endMs + delta };
  const next = clampDragTiming(list, id, desired, { mode, durationMs });
  return {
    ...next,
    changed: next.startMs !== cue.startMs || next.endMs !== cue.endMs,
  };
}

/**
 * Move one cue edge onto the playhead, but only when the arrow points toward
 * the playhead: → needs the playhead to the right of the edge and ← needs it
 * to the left. The returned pair is a candidate; callers still run the normal
 * validateCueTiming rules before saving it.
 */
export function alignCueEdgeToPlayhead(cue, mode, playheadMs, direction) {
  const startMs = finiteNumber(cue?.startMs, 0);
  const endMs = finiteNumber(cue?.endMs, 0);
  const playhead = Math.round(finiteNumber(playheadMs, Number.NaN));
  const unchanged = { startMs, endMs, changed: false };
  if (!cue || !Number.isFinite(playhead) || (mode !== 'start' && mode !== 'end')
    || (direction !== 1 && direction !== -1)) return unchanged;
  const edge = mode === 'start' ? startMs : endMs;
  if (direction > 0 ? playhead <= edge : playhead >= edge) return unchanged;
  return mode === 'start'
    ? { startMs: playhead, endMs, changed: true }
    : { startMs, endMs: playhead, changed: true };
}

/** Visible breathing room before/after a cue on its own track. */
export function timingGaps(cues, id) {
  const list = Array.isArray(cues) ? cues : [];
  const cue = list.find((item) => item.id === id);
  if (!cue) return { beforeMs: null, afterMs: null };
  const layer = normalizeCueLayer(cue.layer);
  const sorted = list.filter((item) => normalizeCueLayer(item.layer) === layer).sort((a, b) => (
    a.startMs - b.startMs || a.endMs - b.endMs || String(a.id).localeCompare(String(b.id))
  ));
  const index = sorted.findIndex((cue) => cue.id === id);
  if (index < 0) return { beforeMs: null, afterMs: null };
  return {
    beforeMs: index > 0 ? Math.max(0, cue.startMs - sorted[index - 1].endMs) : null,
    afterMs: index < sorted.length - 1 ? Math.max(0, sorted[index + 1].startMs - cue.endMs) : null,
  };
}

/**
 * After deleting the selected cue, choose the nearest surviving boundary:
 * the previous cue's end or the next cue's start. Ties go to the next cue.
 * Returns the cue to select and the playhead position, or null at the edges.
 */
export function pickNeighborAfterDelete(cues, id, playheadMs) {
  const list = Array.isArray(cues) ? cues : [];
  const index = list.findIndex((cue) => cue.id === id);
  if (index < 0) return null;
  const previous = index > 0 ? list[index - 1] : null;
  const next = index < list.length - 1 ? list[index + 1] : null;
  if (!previous && !next) return null;
  if (previous && next) {
    const distanceToPrevious = Math.abs(Number(playheadMs) - previous.endMs);
    const distanceToNext = Math.abs(next.startMs - Number(playheadMs));
    if (distanceToNext <= distanceToPrevious) return { id: next.id, atMs: next.startMs };
    return { id: previous.id, atMs: previous.endMs };
  }
  if (previous) return { id: previous.id, atMs: previous.endMs };
  return { id: next.id, atMs: next.startMs };
}
