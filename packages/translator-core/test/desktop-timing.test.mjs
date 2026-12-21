import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  clampDragTiming,
  nudgeCueTiming,
  snapDragTiming,
  snapTimingValue,
  timingGaps,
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
