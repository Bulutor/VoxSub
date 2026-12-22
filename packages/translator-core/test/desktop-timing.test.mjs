import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  alignCueEdgeToPlayhead,
  clampDragTiming,
  findAvailableCueTrack,
  findInsertionSlot,
  nudgeCueTiming,
  pickNeighborAfterDelete,
  snapDragTiming,
  snapTimingValue,
  timingGaps,
  validateCueTrackChange,
  validateCueTiming,
} from '../../../apps/desktop/src/renderer/subtitleTiming.js';

function cues() {
  return [
    { id: 'a', startMs: 0, endMs: 1000 },
    { id: 'b', startMs: 1000, endMs: 2000 },
    { id: 'c', startMs: 2000, endMs: 3000 },
  ];
}

test('editing one cue can create a gap on both sides without moving neighbours', () => {
  const input = cues();
  assert.equal(validateCueTiming(input, 'b', 1150, 1850).ok, true);
  const trimStart = clampDragTiming(input, 'b', { startMs: 1300, endMs: 2000 }, { mode: 'start', durationMs: 3000 });
  assert.deepEqual(trimStart, { startMs: 1300, endMs: 2000 });
  const trimEnd = clampDragTiming(input, 'b', { startMs: 1300, endMs: 1700 }, { mode: 'end', durationMs: 3000 });
  assert.deepEqual(trimEnd, { startMs: 1300, endMs: 1700 });
  assert.deepEqual(input, cues());
});

test('deleting picks the nearest previous-end or next-start boundary, preferring next on ties', () => {
  const list = [
    { id: 'p', startMs: 1000, endMs: 2000 },
    { id: 'x', startMs: 3000, endMs: 4000 },
    { id: 'n', startMs: 5000, endMs: 6000 },
  ];
  assert.deepEqual(pickNeighborAfterDelete(list, 'x', 2200), { id: 'p', atMs: 2000 });
  assert.deepEqual(pickNeighborAfterDelete(list, 'x', 4800), { id: 'n', atMs: 5000 });
  assert.deepEqual(pickNeighborAfterDelete(list, 'x', 3500), { id: 'n', atMs: 5000 });
  assert.deepEqual(pickNeighborAfterDelete(list, 'p', 0), { id: 'x', atMs: 3000 });
  assert.deepEqual(pickNeighborAfterDelete(list, 'n', 9999), { id: 'x', atMs: 4000 });
  assert.equal(pickNeighborAfterDelete([{ id: 'only', startMs: 0, endMs: 1000 }], 'only', 500), null);
  assert.equal(pickNeighborAfterDelete(list, 'missing', 500), null);
});

test('overlap checks reject both previous and next cue collisions', () => {
  const input = cues();
  assert.deepEqual(validateCueTiming(input, 'b', 900, 1900), {
    ok: false,
    reason: 'overlap',
    conflictId: 'a',
  });
  assert.deepEqual(validateCueTiming(input, 'b', 1100, 2100), {
    ok: false,
    reason: 'overlap',
    conflictId: 'c',
  });
  assert.equal(validateCueTiming(input, 'b', 1000, 2000).ok, true);
  assert.equal(validateCueTiming(input, 'b', 1100, 1199).reason, 'tooShort');
  assert.equal(validateCueTiming(input, 'b', 1100, 1200).ok, true);
});

test('drag handles clamp at neighbours while the move mode preserves duration inside a gap', () => {
  const input = cues();
  assert.deepEqual(
    clampDragTiming(input, 'b', { startMs: 400, endMs: 1900 }, { mode: 'start', durationMs: 3000 }),
    { startMs: 1000, endMs: 1900 },
  );
  assert.deepEqual(
    clampDragTiming(input, 'b', { startMs: 1100, endMs: 2600 }, { mode: 'end', durationMs: 3000 }),
    { startMs: 1100, endMs: 2000 },
  );
  assert.deepEqual(
    clampDragTiming(input, 'b', { startMs: 1700, endMs: 2700 }, { mode: 'move', durationMs: 3000 }),
    { startMs: 1000, endMs: 2000 },
  );
  assert.deepEqual(
    clampDragTiming(input, 'b', { startMs: 0, endMs: 500 }, { mode: 'move', durationMs: 3000 }),
    { startMs: 1000, endMs: 2000 },
  );

  const spaced = [
    { id: 'a', startMs: 0, endMs: 1000 },
    { id: 'b', startMs: 1500, endMs: 2500 },
    { id: 'c', startMs: 4000, endMs: 5000 },
  ];
  assert.deepEqual(
    clampDragTiming(spaced, 'b', { startMs: 1300, endMs: 2300 }, { mode: 'move', durationMs: 5000 }),
    { startMs: 1300, endMs: 2300 },
  );
});

test('keyboard nudges trim or move by 100ms and stop at a neighbour', () => {
  const input = cues();
  assert.deepEqual(nudgeCueTiming(input, 'b', 'move', 100, 3000), {
    startMs: 1000, endMs: 2000, changed: false,
  });
  assert.deepEqual(nudgeCueTiming(input, 'b', 'end', -100, 3000), {
    startMs: 1000, endMs: 1900, changed: true,
  });
  assert.deepEqual(nudgeCueTiming(input, 'b', 'start', 100, 3000), {
    startMs: 1100, endMs: 2000, changed: true,
  });
  assert.equal(nudgeCueTiming(input, 'b', 'end', -100, 3000).endMs - nudgeCueTiming(input, 'b', 'end', -100, 3000).startMs, 900);
});

test('alignment shortcuts move only in the arrow direction and can trim either edge', () => {
  const cue = { id: 'b', startMs: 2000, endMs: 4000 };
  const unchanged = { startMs: 2000, endMs: 4000, changed: false };
  // Start edge: → moves it forward, ← moves it backward.
  assert.deepEqual(alignCueEdgeToPlayhead(cue, 'start', 3000, 1), { startMs: 3000, endMs: 4000, changed: true });
  assert.deepEqual(alignCueEdgeToPlayhead(cue, 'start', 1500, -1), { startMs: 1500, endMs: 4000, changed: true });
  assert.deepEqual(alignCueEdgeToPlayhead(cue, 'start', 1500, 1), unchanged, '→ ignores a playhead left of the start');
  assert.deepEqual(alignCueEdgeToPlayhead(cue, 'start', 3000, -1), unchanged, '← ignores a playhead right of the start');
  assert.deepEqual(alignCueEdgeToPlayhead(cue, 'start', 2000, 1), unchanged, 'an already aligned edge is a no-op');
  assert.deepEqual(alignCueEdgeToPlayhead(cue, 'start', 2000, -1), unchanged);
  // End edge: → extends it, ← trims it.
  assert.deepEqual(alignCueEdgeToPlayhead(cue, 'end', 4500, 1), { startMs: 2000, endMs: 4500, changed: true });
  assert.deepEqual(alignCueEdgeToPlayhead(cue, 'end', 3500, -1), { startMs: 2000, endMs: 3500, changed: true });
  assert.deepEqual(alignCueEdgeToPlayhead(cue, 'end', 4500, -1), unchanged, '← ignores a playhead right of the end');
  assert.deepEqual(alignCueEdgeToPlayhead(cue, 'end', 3500, 1), unchanged, '→ ignores a playhead left of the end');
  assert.deepEqual(alignCueEdgeToPlayhead(cue, 'end', 4000, -1), unchanged);
  // The playhead becomes an integer millisecond, and bad input never moves a cue.
  assert.deepEqual(alignCueEdgeToPlayhead(cue, 'start', 3000.6, 1), { startMs: 3001, endMs: 4000, changed: true });
  assert.deepEqual(alignCueEdgeToPlayhead(cue, 'move', 3000, 1), unchanged);
  assert.deepEqual(alignCueEdgeToPlayhead(cue, 'start', Number.NaN, 1), unchanged);
  assert.deepEqual(alignCueEdgeToPlayhead(null, 'start', 3000, 1), { startMs: 0, endMs: 0, changed: false });
});

test('aligned edge candidates still go through the normal duration and overlap checks', () => {
  const input = [
    { id: 'a', startMs: 0, endMs: 2000 },
    { id: 'b', startMs: 3000, endMs: 4000 },
    { id: 'c', startMs: 5000, endMs: 6000 },
  ];
  const b = input[1];
  const overlap = alignCueEdgeToPlayhead(b, 'start', 1500, -1);
  assert.deepEqual(overlap, { startMs: 1500, endMs: 4000, changed: true });
  assert.deepEqual(validateCueTiming(input, 'b', overlap.startMs, overlap.endMs), {
    ok: false, reason: 'overlap', conflictId: 'a',
  });
  const tooShort = alignCueEdgeToPlayhead(b, 'start', 3950, 1);
  assert.deepEqual(tooShort, { startMs: 3950, endMs: 4000, changed: true });
  assert.equal(validateCueTiming(input, 'b', tooShort.startMs, tooShort.endMs).reason, 'tooShort');
  const endOverlap = alignCueEdgeToPlayhead(b, 'end', 5500, 1);
  assert.equal(validateCueTiming(input, 'b', endOverlap.startMs, endOverlap.endMs).reason, 'overlap');
  const valid = alignCueEdgeToPlayhead(b, 'end', 4500, 1);
  assert.equal(validateCueTiming(input, 'b', valid.startMs, valid.endMs).ok, true);
  // Neighbours stay untouched even when a valid candidate is produced.
  assert.deepEqual(input.map(({ id, startMs, endMs }) => ({ id, startMs, endMs })), [
    { id: 'a', startMs: 0, endMs: 2000 },
    { id: 'b', startMs: 3000, endMs: 4000 },
    { id: 'c', startMs: 5000, endMs: 6000 },
  ]);
});

test('snap targets only win inside tolerance, and moving clips can align either edge', () => {
  assert.deepEqual(snapTimingValue(965, [1000, 1500], 40), { value: 1000, target: 1000 });
  assert.deepEqual(snapTimingValue(900, [1000, 1500], 40), { value: 900, target: null });

  const spaced = [
    { id: 'a', startMs: 0, endMs: 1000 },
    { id: 'b', startMs: 1500, endMs: 2500 },
    { id: 'c', startMs: 4000, endMs: 5000 },
  ];
  const endSnap = snapDragTiming(spaced, 'b', { startMs: 1500, endMs: 2680 }, {
    mode: 'end', durationMs: 5000, targets: [2700], toleranceMs: 50,
  });
  assert.deepEqual(endSnap, { startMs: 1500, endMs: 2700, snapMs: 2700 });
  const moveSnap = snapDragTiming(spaced, 'b', { startMs: 2680, endMs: 3680 }, {
    mode: 'move', durationMs: 5000, targets: [2700], toleranceMs: 50,
  });
  assert.deepEqual(moveSnap, { startMs: 2700, endMs: 3700, snapMs: 2700 });
  const missed = snapDragTiming(spaced, 'b', { startMs: 1500, endMs: 2500 }, {
    mode: 'move', durationMs: 5000, targets: [1000], toleranceMs: 20,
  });
  assert.equal(missed.snapMs, null);
});

test('gap readout follows chronological order even when cues are unsorted', () => {
  const gaps = timingGaps([
    { id: 'c', startMs: 3500, endMs: 4000 },
    { id: 'b', startMs: 1500, endMs: 2000 },
    { id: 'a', startMs: 0, endMs: 1000 },
  ], 'b');
  assert.deepEqual(gaps, { beforeMs: 500, afterMs: 1500 });
  assert.deepEqual(timingGaps(cues(), 'a'), { beforeMs: null, afterMs: 0 });
});

test('time conflicts are limited to the same track; other-track overlaps are allowed through edits', () => {
  const list = [
    { id: 'bottom-a', startMs: 0, endMs: 2000, layer: 0 },
    { id: 'top', startMs: 1000, endMs: 3000, layer: 1 },
    { id: 'bottom-b', startMs: 4000, endMs: 5000, layer: 0 },
  ];
  assert.equal(validateCueTiming(list, 'top', 0, 4000).ok, true);
  assert.deepEqual(validateCueTiming(list, 'bottom-a', 1500, 4500), {
    ok: false, reason: 'overlap', conflictId: 'bottom-b',
  });
  assert.equal(validateCueTiming(list, 'bottom-a', 1500, 4000).ok, true);
  assert.deepEqual(
    clampDragTiming(list, 'bottom-a', { startMs: 0, endMs: 4500 }, { mode: 'end', durationMs: 6000 }),
    { startMs: 0, endMs: 4000 },
  );
  assert.deepEqual(
    clampDragTiming(list, 'bottom-a', { startMs: 1500, endMs: 3500 }, { mode: 'move', durationMs: 6000 }),
    { startMs: 1500, endMs: 3500 },
  );
  assert.deepEqual(
    clampDragTiming(list, 'bottom-a', { startMs: 3000, endMs: 5000 }, { mode: 'move', durationMs: 6000 }),
    { startMs: 2000, endMs: 4000 },
  );
  assert.deepEqual(
    clampDragTiming(list, 'top', { startMs: 3500, endMs: 5500 }, { mode: 'move', durationMs: 6000 }),
    { startMs: 3500, endMs: 5500 },
  );
  assert.deepEqual(nudgeCueTiming(list, 'bottom-a', 'end', 2500, 6000), {
    startMs: 0, endMs: 4000, changed: true,
  });
  assert.deepEqual(timingGaps([
    { id: 'p', startMs: 0, endMs: 1000, layer: 0 },
    { id: 'other', startMs: 1500, endMs: 2000, layer: 1 },
    { id: 'x', startMs: 3000, endMs: 4000, layer: 0 },
    { id: 'n', startMs: 4500, endMs: 5000, layer: 0 },
  ], 'x'), { beforeMs: 2000, afterMs: 500 });
});

test('track changes and insertion skip occupied tracks and report when three tracks are full', () => {
  const full = [
    { id: 'a', startMs: 0, endMs: 1000, layer: 0 },
    { id: 'mid', startMs: 0, endMs: 1000, layer: 1 },
    { id: 'top', startMs: 0, endMs: 1000, layer: 2 },
  ];
  assert.deepEqual(validateCueTrackChange(full, 'a', 1), {
    ok: false, reason: 'overlap', conflictId: 'mid',
  });
  assert.equal(findAvailableCueTrack(full, 'a', 1), null);
  assert.equal(findAvailableCueTrack(full, 'a', -1), null);
  const skipUp = [
    { id: 'a', startMs: 0, endMs: 1000, layer: 0 },
    { id: 'mid', startMs: 0, endMs: 1000, layer: 1 },
    { id: 'top', startMs: 2000, endMs: 3000, layer: 2 },
  ];
  assert.equal(findAvailableCueTrack(skipUp, 'a', 1), 2);
  const skipDown = [
    { id: 'a', startMs: 0, endMs: 1000, layer: 0 },
    { id: 'mid', startMs: 2000, endMs: 3000, layer: 1 },
    { id: 'top', startMs: 0, endMs: 1000, layer: 2 },
  ];
  assert.equal(findAvailableCueTrack(skipDown, 'a', -1), 1);

  const insertion = [
    { id: 'anchor', startMs: 0, endMs: 1000, layer: 1 },
    { id: 'top-next', startMs: 2000, endMs: 3000, layer: 1 },
    { id: 'bottom-block', startMs: 1100, endMs: 1200, layer: 0 },
  ];
  assert.deepEqual(findInsertionSlot(insertion, 'anchor'), { layer: 1, startMs: 1000, endMs: 2000 });
  const tight = [insertion[0], { ...insertion[1], startMs: 1060, endMs: 2000 }, insertion[2]];
  assert.deepEqual(findInsertionSlot(tight, 'anchor'), { layer: 2, startMs: 1000, endMs: 2000 });
  const allBlocked = [insertion[0], tight[1], { ...insertion[2], startMs: 1050, endMs: 1500 }, { id: 'top-block', startMs: 1080, endMs: 1500, layer: 2 }];
  assert.equal(findInsertionSlot(allBlocked, 'anchor'), null);
  const occupiedStart = [insertion[0], { id: 'occupied', startMs: 900, endMs: 1500, layer: 1 }];
  assert.deepEqual(findInsertionSlot(occupiedStart, 'anchor'), { layer: 2, startMs: 1000, endMs: 2000 });
  const anchorTop = [
    { id: 'anchor', startMs: 0, endMs: 1000, layer: 2 },
    { id: 'bottom', startMs: 0, endMs: 1000, layer: 0 },
    { id: 'middle-late', startMs: 1000, endMs: 2000, layer: 1 },
  ];
  assert.deepEqual(findInsertionSlot(anchorTop, 'anchor'), { layer: 2, startMs: 1000, endMs: 2000 });
});
