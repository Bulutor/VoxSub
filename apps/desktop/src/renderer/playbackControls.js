/** Video playback helpers shared by the editor controls and their tests. */

export const PLAYBACK_RATES = Object.freeze([0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]);
export const SEEK_STEP_OPTIONS_MS = Object.freeze([1000, 5000, 10_000]);
export const DEFAULT_SEEK_STEP_MS = 5000;
export const DEFAULT_PLAYBACK_RATE = 1;

export function formatPlaybackRate(rate) {
  return `${rate}X`;
}

/** Keep a relative seek inside [0, duration]; an unknown duration only clamps at zero. */
export function seekTargetMs(currentMs, deltaMs, durationMs) {
  const current = Number.isFinite(Number(currentMs)) ? Math.round(Number(currentMs)) : 0;
  const delta = Number.isFinite(Number(deltaMs)) ? Number(deltaMs) : 0;
  const upper = Number.isFinite(Number(durationMs)) && Number(durationMs) > 0
    ? Math.round(Number(durationMs))
    : Number.POSITIVE_INFINITY;
  return Math.max(0, Math.min(upper, current + delta));
}
