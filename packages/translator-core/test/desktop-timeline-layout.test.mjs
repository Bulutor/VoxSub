import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TIMELINE_CUE_HEIGHT,
  TIMELINE_MAX_GROUPS,
  assignTimelineLanes,
  timelineContentHeight,
  timelineGroupsHeight,
  timelineLaneCount,
} from '../../../apps/desktop/src/renderer/timelineLayout.js';
import { EDITOR_LAYOUT_DEFAULTS, EDITOR_LAYOUT_LIMITS } from '../../../apps/desktop/src/renderer/editorLayout.js';

const cue = (id, startMs, endMs) => ({ id, startMs, endMs });

test('subtitle bars are compact and the timeline height limit fits two full bilingual groups', () => {
  assert.ok(TIMELINE_CUE_HEIGHT <= 30);
  assert.equal(TIMELINE_MAX_GROUPS, 2);
  assert.equal(timelineGroupsHeight(1), 61);
  assert.equal(timelineGroupsHeight(2), 132);
  assert.equal(timelineContentHeight(1), 147);
  assert.equal(timelineContentHeight(2), 218);
  // 44px covers the timeline toolbar, bottom padding and horizontal scrollbar.
  assert.ok(timelineContentHeight(2) + 44 <= EDITOR_LAYOUT_LIMITS.maxTimelineHeight);
  assert.ok(timelineContentHeight(1) + 44 <= EDITOR_LAYOUT_DEFAULTS.timelineHeight);
});

test('non-overlapping cues stay on the first group and do not create extra rows', () => {
  const cues = [cue('a', 0, 1000), cue('b', 1000, 2000), cue('c', 2000, 3000), cue('d', 5000, 6000)];
  const lanes = assignTimelineLanes(cues);
  assert.deepEqual([...lanes.entries()], [['a', 0], ['b', 0], ['c', 0], ['d', 0]]);
  assert.equal(timelineLaneCount(lanes), 1);
});

test('only overlapping cues use the second group, then return to the first group after the overlap ends', () => {
  const cues = [
    cue('late', 5000, 6000),
    cue('b', 1500, 3500),
    cue('a', 1000, 2500),
    cue('c', 3500, 4500),
  ];
  const lanes = assignTimelineLanes(cues);
  assert.equal(lanes.get('a'), 0);
  assert.equal(lanes.get('b'), 1);
  assert.equal(lanes.get('c'), 0);
  assert.equal(lanes.get('late'), 0);
  assert.equal(timelineLaneCount(lanes), 2);
});

test('a single boundary-sharing cue pair is not treated as overlap', () => {
  const lanes = assignTimelineLanes([cue('a', 1000, 2000), cue('b', 2000, 3000)]);
  assert.equal(lanes.get('a'), 0);
  assert.equal(lanes.get('b'), 0);
});

test('more than two simultaneous cues remain deterministic within the two visible groups', () => {
  const cues = [cue('a', 0, 3000), cue('b', 500, 2500), cue('c', 1000, 2000), cue('d', 1200, 1800)];
  const first = assignTimelineLanes(cues);
  const second = assignTimelineLanes([...cues].reverse());
  for (const id of ['a', 'b', 'c', 'd']) {
    assert.ok(first.get(id) === 0 || first.get(id) === 1);
    assert.equal(first.get(id), second.get(id));
  }
  assert.equal(timelineLaneCount(first), 2);
});
