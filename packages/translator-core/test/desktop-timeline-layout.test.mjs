import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TIMELINE_CUE_HEIGHT,
  TIMELINE_MAX_GROUPS,
  timelineContentHeight,
  timelineGroupsHeight,
  timelineTrackGroups,
} from '../../../apps/desktop/src/renderer/timelineLayout.js';
import { EDITOR_LAYOUT_DEFAULTS, EDITOR_LAYOUT_LIMITS } from '../../../apps/desktop/src/renderer/editorLayout.js';

const cue = (id, startMs, endMs, layer = 0) => ({ id, startMs, endMs, layer });

test('subtitle bars are compact and the timeline height limit fits three full bilingual track pairs', () => {
  assert.ok(TIMELINE_CUE_HEIGHT <= 30);
  assert.equal(TIMELINE_MAX_GROUPS, 3);
  assert.equal(timelineGroupsHeight(1), 61);
  assert.equal(timelineGroupsHeight(2), 132);
  assert.equal(timelineGroupsHeight(3), 203);
  assert.equal(timelineContentHeight(1), 147);
  assert.equal(timelineContentHeight(2), 218);
  assert.equal(timelineContentHeight(3), 289);
  // 44px covers the timeline toolbar, bottom padding and horizontal scrollbar.
  assert.ok(timelineContentHeight(3) + 44 <= EDITOR_LAYOUT_LIMITS.maxTimelineHeight);
  assert.ok(timelineContentHeight(1) + 44 <= EDITOR_LAYOUT_DEFAULTS.timelineHeight);
  assert.ok(timelineContentHeight(2) + 44 > EDITOR_LAYOUT_DEFAULTS.timelineHeight);
});

test('explicit tracks are shown top-to-bottom and empty tracks are omitted', () => {
  const cues = [
    cue('bottom', 0, 1000, 0),
    cue('top', 0, 1000, 2),
    cue('middle', 2000, 3000, 1),
    cue('top-late', 5000, 6000, 2),
    cue('bottom-late', 7000, 8000, 0),
  ];
  const groups = timelineTrackGroups(cues);
  assert.deepEqual(groups.map((group) => group.layer), [2, 1, 0]);
  assert.deepEqual(groups[0].items.map(({ cue: item }) => item.id), ['top', 'top-late']);
  assert.deepEqual(groups[1].items.map(({ cue: item }) => item.id), ['middle']);
  assert.deepEqual(groups[2].items.map(({ cue: item }) => item.id), ['bottom', 'bottom-late']);
});

test('a single occupied track stays one pair, whichever layer it uses', () => {
  assert.deepEqual(timelineTrackGroups([cue('a', 0, 1000, 0)]).map((group) => group.layer), [0]);
  assert.deepEqual(timelineTrackGroups([cue('a', 0, 1000, 1)]).map((group) => group.layer), [1]);
  assert.deepEqual(timelineTrackGroups([cue('a', 0, 1000, 2)]).map((group) => group.layer), [2]);
  assert.deepEqual(timelineTrackGroups([]), []);
});

test('cues on one track keep chronological order regardless of input order', () => {
  const groups = timelineTrackGroups([
    cue('late', 5000, 6000, 1),
    cue('early', 1000, 2000, 1),
    cue('second', 2000, 3000, 1),
  ]);
  assert.deepEqual(groups.map((group) => group.layer), [1]);
  assert.deepEqual(groups[0].items.map(({ cue: item }) => item.id), ['early', 'second', 'late']);
});
