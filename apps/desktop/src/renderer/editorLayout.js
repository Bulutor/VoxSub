/**
 * Editor pane sizing rules.
 *
 * The user's preferred layout is stored globally as a left-column ratio and a
 * timeline height in CSS pixels. Effective sizes are always re-derived from
 * the current workspace so smaller windows, error banners or display changes
 * clamp the panes instead of squeezing their content out of view.
 */

export const EDITOR_LAYOUT_STORAGE_KEY = 'voxsub.editor-layout.v1';
export const EDITOR_LAYOUT_DIVIDER = 7;
export const EDITOR_LAYOUT_DEFAULTS = Object.freeze({
  leftRatio: 0.58,
  timelineHeight: 208,
});

export const EDITOR_LAYOUT_LIMITS = Object.freeze({
  minLeftWidth: 480,
  minRightWidth: 380,
  minTimelineHeight: 192,
  minMainHeight: 250,
  maxTimelineHeight: 520,
  minRatio: 0.1,
  maxRatio: 0.9,
  minPreferredTimeline: 100,
  maxPreferredTimeline: 1600,
});

function numeric(value, fallback) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function rounded(value, decimals = 0) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/** Fill missing fields and reject corrupt persisted values. */
export function sanitizeEditorLayout(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return {
    leftRatio: rounded(clamp(
      numeric(source.leftRatio, EDITOR_LAYOUT_DEFAULTS.leftRatio),
      EDITOR_LAYOUT_LIMITS.minRatio,
      EDITOR_LAYOUT_LIMITS.maxRatio,
    ), 5),
    timelineHeight: Math.round(clamp(
      numeric(source.timelineHeight, EDITOR_LAYOUT_DEFAULTS.timelineHeight),
      EDITOR_LAYOUT_LIMITS.minPreferredTimeline,
      EDITOR_LAYOUT_LIMITS.maxPreferredTimeline,
    )),
  };
}

/** Turn preferences into pixel sizes that are safe for the current workspace. */
export function computeEditorLayout(preferred, { mainWidth = 0, workspaceHeight = 0 } = {}) {
  const layout = sanitizeEditorLayout(preferred);
  const availableWidth = Math.max(0, Math.floor(numeric(mainWidth, 0)) - EDITOR_LAYOUT_DIVIDER);
  const availableHeight = Math.max(0, Math.floor(numeric(workspaceHeight, 0)) - EDITOR_LAYOUT_DIVIDER);

  let leftMin = EDITOR_LAYOUT_LIMITS.minLeftWidth;
  let leftMax = 0;
  let rightMin = EDITOR_LAYOUT_LIMITS.minRightWidth;
  let leftWidth = 0;
  let rightWidth = 0;
  if (availableWidth > 0) {
    if (availableWidth >= leftMin + rightMin) {
      leftMax = availableWidth - rightMin;
    } else {
      // Even below the normal minimum window size, divide space proportionally
      // rather than letting one pane collapse or both overflow the viewport.
      const ratio = leftMin / (leftMin + rightMin);
      leftMin = Math.floor(availableWidth * ratio);
      leftMax = leftMin;
      rightMin = availableWidth - leftMin;
    }
    leftWidth = clamp(Math.round(layout.leftRatio * availableWidth), leftMin, leftMax);
    rightWidth = availableWidth - leftWidth;
  }

  const safeMainMin = Math.min(EDITOR_LAYOUT_LIMITS.minMainHeight, availableHeight);
  const timelineMax = Math.max(0, Math.min(
    EDITOR_LAYOUT_LIMITS.maxTimelineHeight,
    availableHeight - safeMainMin,
  ));
  const timelineMin = Math.min(EDITOR_LAYOUT_LIMITS.minTimelineHeight, timelineMax);
  const timelineHeight = availableHeight > 0
    ? clamp(Math.round(layout.timelineHeight), timelineMin, timelineMax)
    : 0;
  const mainHeight = Math.max(0, availableHeight - timelineHeight);

  return {
    ...layout,
    availableWidth,
    availableHeight,
    leftWidth,
    rightWidth,
    leftMin,
    leftMax,
    rightMin,
    timelineHeight,
    mainHeight,
    timelineMin,
    timelineMax,
  };
}

export function withEditorLeftWidth(preferred, effective, leftWidth) {
  if (!(effective.availableWidth > 0)) return sanitizeEditorLayout(preferred);
  const next = clamp(Math.round(numeric(leftWidth, effective.leftWidth)), effective.leftMin, effective.leftMax);
  return {
    ...sanitizeEditorLayout(preferred),
    leftRatio: rounded(next / effective.availableWidth, 5),
  };
}

export function withEditorTimelineHeight(preferred, effective, timelineHeight) {
  if (!(effective.availableHeight > 0)) return sanitizeEditorLayout(preferred);
  return {
    ...sanitizeEditorLayout(preferred),
    timelineHeight: Math.round(clamp(
      numeric(timelineHeight, effective.timelineHeight),
      effective.timelineMin,
      effective.timelineMax,
    )),
  };
}

export function resetEditorColumns(preferred) {
  return { ...sanitizeEditorLayout(preferred), leftRatio: EDITOR_LAYOUT_DEFAULTS.leftRatio };
}

export function resetEditorTimeline(preferred) {
  return { ...sanitizeEditorLayout(preferred), timelineHeight: EDITOR_LAYOUT_DEFAULTS.timelineHeight };
}

export function loadEditorLayout(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem(EDITOR_LAYOUT_STORAGE_KEY);
    if (!raw) return { ...EDITOR_LAYOUT_DEFAULTS };
    return sanitizeEditorLayout(JSON.parse(raw));
  } catch {
    return { ...EDITOR_LAYOUT_DEFAULTS };
  }
}

export function saveEditorLayout(layout, storage = globalThis.localStorage) {
  try {
    storage?.setItem(EDITOR_LAYOUT_STORAGE_KEY, JSON.stringify(sanitizeEditorLayout(layout)));
    return true;
  } catch {
    return false;
  }
}
