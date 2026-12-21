import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PLAYBACK_RATE,
  DEFAULT_SEEK_STEP_MS,
  PLAYBACK_RATES,
  SEEK_STEP_OPTIONS_MS,
  formatPlaybackRate,
  seekTargetMs,
} from '../../../apps/desktop/src/renderer/playbackControls.js';

test('playback speed offers the seven requested steps and defaults to 1X', () => {
  assert.deepEqual(PLAYBACK_RATES, [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]);
  assert.deepEqual(PLAYBACK_RATES.map(formatPlaybackRate), ['0.5X', '0.75X', '1X', '1.25X', '1.5X', '1.75X', '2X']);
  assert.equal(DEFAULT_PLAYBACK_RATE, 1);
});

test('seek steps offer 1s, 5s and 10s and default to 5s', () => {
  assert.deepEqual(SEEK_STEP_OPTIONS_MS, [1000, 5000, 10_000]);
  assert.equal(DEFAULT_SEEK_STEP_MS, 5000);
});

test('relative seeks are clamped to the video bounds for every step', () => {
  for (const step of SEEK_STEP_OPTIONS_MS) {
    assert.equal(seekTargetMs(20_000, step, 40_000), 20_000 + step);
    assert.equal(seekTargetMs(20_000, -step, 40_000), 20_000 - step);
  }
  assert.equal(seekTargetMs(1000, 5000, 9000), 6000);
  assert.equal(seekTargetMs(7000, 5000, 9000), 9000);
  assert.equal(seekTargetMs(3000, -5000, 9000), 0);
  assert.equal(seekTargetMs(3000, -10_000, 9000), 0);
  assert.equal(seekTargetMs(7000, 10_000, 0), 17_000, 'unknown duration only clamps at zero');
  assert.equal(seekTargetMs(1000, 5000, 9000.4), 6000);
  assert.equal(seekTargetMs(Number.NaN, 1000, 9000), 1000);
  assert.equal(seekTargetMs(1000, Number.NaN, 9000), 1000);
});
