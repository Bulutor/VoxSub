/**
 * Timeline ruler scale rules.
 *
 * Labels stay readable at every zoom level. Between labelled ticks the ruler
 * adds the finest subdivision that still leaves enough pixels between lines
 * (and never more than ten subdivisions per labelled tick).
 */

const MINOR_STEP_CANDIDATES_MS = [50, 100, 200, 500, 1000, 2000, 5000, 10_000];
const MAX_SUBDIVISIONS = 10;
export const MIN_MINOR_TICK_PX = 4;

/** `zoom` is the number of CSS pixels per second. */
export function tickStep(zoom) {
  if (zoom >= 24) return 1000;
  if (zoom >= 12) return 2000;
  if (zoom >= 6) return 5000;
  if (zoom >= 3) return 10_000;
  return 30_000;
}

export function minorTickStep(majorMs, zoom, minPx = MIN_MINOR_TICK_PX) {
  if (!(zoom > 0) || !(majorMs > 0)) return majorMs;
  const fitting = MINOR_STEP_CANDIDATES_MS.find((step) => (
    step < majorMs
    && majorMs % step === 0
    && majorMs / step <= MAX_SUBDIVISIONS
    && step * zoom / 1000 >= minPx
  ));
  return fitting ?? majorMs;
}
