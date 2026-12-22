import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EDITOR_LAYOUT_DEFAULTS,
  EDITOR_LAYOUT_LIMITS,
  EDITOR_LAYOUT_STORAGE_KEY,
  computeEditorLayout,
  loadEditorLayout,
  resetEditorColumns,
  resetEditorTimeline,
  sanitizeEditorLayout,
  saveEditorLayout,
  withEditorLeftWidth,
  withEditorTimelineHeight,
} from '../../../apps/desktop/src/renderer/editorLayout.js';

test('invalid or partial persisted layouts fall back safely', () => {
  assert.deepEqual(sanitizeEditorLayout(null), EDITOR_LAYOUT_DEFAULTS);
  assert.deepEqual(sanitizeEditorLayout({ leftRatio: 'bad', timelineHeight: null }), EDITOR_LAYOUT_DEFAULTS);
  assert.deepEqual(sanitizeEditorLayout({ leftRatio: 99, timelineHeight: -5 }), {
    leftRatio: EDITOR_LAYOUT_LIMITS.maxRatio,
    timelineHeight: EDITOR_LAYOUT_LIMITS.minPreferredTimeline,
  });
  assert.deepEqual(sanitizeEditorLayout({ leftRatio: 0.3 }), {
    leftRatio: 0.3,
    timelineHeight: EDITOR_LAYOUT_DEFAULTS.timelineHeight,
  });
});

test('wide and minimum windows keep both columns inside their width limits', () => {
  const wide = computeEditorLayout(EDITOR_LAYOUT_DEFAULTS, { mainWidth: 1722, workspaceHeight: 950 });
  assert.equal(wide.availableWidth, 1715);
  assert.equal(wide.leftWidth, 995);
  assert.equal(wide.rightWidth, 720);
  assert.equal(wide.leftWidth + wide.rightWidth, wide.availableWidth);

  const minimum = computeEditorLayout(EDITOR_LAYOUT_DEFAULTS, { mainWidth: 940, workspaceHeight: 560 });
  assert.equal(minimum.availableWidth, 933);
  assert.equal(minimum.leftWidth, 541);
  assert.equal(minimum.rightWidth, 392);
  assert.ok(minimum.leftWidth >= EDITOR_LAYOUT_LIMITS.minLeftWidth);
  assert.ok(minimum.rightWidth >= EDITOR_LAYOUT_LIMITS.minRightWidth);

  const extreme = computeEditorLayout({ leftRatio: 0.9, timelineHeight: 228 }, { mainWidth: 1180, workspaceHeight: 700 });
  assert.equal(extreme.leftWidth, extreme.leftMax);
  assert.ok(extreme.rightWidth >= EDITOR_LAYOUT_LIMITS.minRightWidth);
  assert.equal(extreme.leftWidth + extreme.rightWidth, extreme.availableWidth);
});

test('even below the normal minimum width the panes share space proportionally', () => {
  const narrow = computeEditorLayout(EDITOR_LAYOUT_DEFAULTS, { mainWidth: 500, workspaceHeight: 300 });
  assert.equal(narrow.leftWidth, 275);
  assert.equal(narrow.rightWidth, 218);
  assert.equal(narrow.leftWidth + narrow.rightWidth, narrow.availableWidth);
  assert.equal(narrow.leftMin, narrow.leftMax);
});

test('dragging columns persists a ratio and clamps to both pane minima', () => {
  const viewport = { mainWidth: 1172, workspaceHeight: 700 };
  const start = computeEditorLayout(EDITOR_LAYOUT_DEFAULTS, viewport);
  const dragged = withEditorLeftWidth(EDITOR_LAYOUT_DEFAULTS, start, start.leftWidth + 100);
  assert.equal(Math.round(dragged.leftRatio * start.availableWidth), start.leftWidth + 100);
  const clampedLow = withEditorLeftWidth(EDITOR_LAYOUT_DEFAULTS, start, -1000);
  assert.equal(computeEditorLayout(clampedLow, viewport).leftWidth, start.leftMin);
  const clampedHigh = withEditorLeftWidth(EDITOR_LAYOUT_DEFAULTS, start, 99999);
  assert.equal(computeEditorLayout(clampedHigh, viewport).leftWidth, start.leftMax);
});

test('timeline dragging respects its lower/upper bounds and keeps the main pane usable', () => {
  const workspaceHeight = 700;
  const start = computeEditorLayout(EDITOR_LAYOUT_DEFAULTS, { mainWidth: 1200, workspaceHeight });
  assert.equal(start.timelineHeight, EDITOR_LAYOUT_DEFAULTS.timelineHeight);
  assert.equal(start.mainHeight, start.availableHeight - start.timelineHeight);

  const grown = withEditorTimelineHeight(EDITOR_LAYOUT_DEFAULTS, start, 290);
  assert.equal(computeEditorLayout(grown, { mainWidth: 1200, workspaceHeight }).timelineHeight, 290);
  const max = withEditorTimelineHeight(EDITOR_LAYOUT_DEFAULTS, start, 5000);
  const maxEffective = computeEditorLayout(max, { mainWidth: 1200, workspaceHeight });
  const expectedMax = Math.min(
    EDITOR_LAYOUT_LIMITS.maxTimelineHeight,
    start.availableHeight - EDITOR_LAYOUT_LIMITS.minMainHeight,
  );
  assert.equal(expectedMax, 443);
  assert.equal(maxEffective.timelineHeight, expectedMax);
  assert.equal(maxEffective.timelineHeight, start.timelineMax);
  assert.equal(maxEffective.mainHeight, start.availableHeight - expectedMax);
  const min = withEditorTimelineHeight(EDITOR_LAYOUT_DEFAULTS, start, -1000);
  const minEffective = computeEditorLayout(min, { mainWidth: 1200, workspaceHeight });
  assert.equal(minEffective.timelineHeight, EDITOR_LAYOUT_LIMITS.minTimelineHeight);
  const tall = computeEditorLayout(EDITOR_LAYOUT_DEFAULTS, { mainWidth: 1200, workspaceHeight: 900 });
  const tallMax = computeEditorLayout(
    withEditorTimelineHeight(EDITOR_LAYOUT_DEFAULTS, tall, 5000),
    { mainWidth: 1200, workspaceHeight: 900 },
  );
  assert.equal(tallMax.timelineHeight, EDITOR_LAYOUT_LIMITS.maxTimelineHeight);
  assert.equal(tallMax.timelineHeight, 520);

  // A short workspace clamps the effective height without destroying the
  // user's preferred value for when the window becomes taller again.
  const short = computeEditorLayout(grown, { mainWidth: 1200, workspaceHeight: 450 });
  assert.ok(short.timelineHeight <= short.timelineMax);
  assert.equal(short.mainHeight, EDITOR_LAYOUT_LIMITS.minMainHeight);
  assert.equal(short.timelineHeight, 193);
  assert.equal(computeEditorLayout(grown, { mainWidth: 1200, workspaceHeight }).timelineHeight, 290);
  assert.equal(resetEditorTimeline(grown).timelineHeight, EDITOR_LAYOUT_DEFAULTS.timelineHeight);
});

test('reset helpers only reset their own dimension', () => {
  const custom = { leftRatio: 0.34, timelineHeight: 430 };
  assert.deepEqual(resetEditorColumns(custom), {
    leftRatio: EDITOR_LAYOUT_DEFAULTS.leftRatio,
    timelineHeight: 430,
  });
  assert.deepEqual(resetEditorTimeline(custom), {
    leftRatio: 0.34,
    timelineHeight: EDITOR_LAYOUT_DEFAULTS.timelineHeight,
  });
});

test('layout preference round-trips through localStorage and survives errors', () => {
  const map = new Map();
  const storage = {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, value); },
  };
  const custom = { leftRatio: 0.42, timelineHeight: 336 };
  assert.equal(saveEditorLayout(custom, storage), true);
  assert.equal(JSON.parse(map.get(EDITOR_LAYOUT_STORAGE_KEY)).timelineHeight, 336);
  assert.deepEqual(loadEditorLayout(storage), custom);

  map.set(EDITOR_LAYOUT_STORAGE_KEY, '{not json');
  assert.deepEqual(loadEditorLayout(storage), EDITOR_LAYOUT_DEFAULTS);
  const broken = {
    getItem: () => { throw new Error('blocked'); },
    setItem: () => { throw new Error('quota'); },
  };
  assert.deepEqual(loadEditorLayout(broken), EDITOR_LAYOUT_DEFAULTS);
  assert.equal(saveEditorLayout(custom, broken), false);
});
