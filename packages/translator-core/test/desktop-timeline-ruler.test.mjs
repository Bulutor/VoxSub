import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN_MINOR_TICK_PX,
  minorTickStep,
  tickStep,
} from '../../../apps/desktop/src/renderer/timelineRuler.js';

test('minor ruler ticks subdivide the labelled ticks like the reference editor', () => {
  assert.equal(tickStep(30), 1000);
  assert.equal(tickStep(24), 1000);
  assert.equal(tickStep(23.9), 2000);
  assert.equal(tickStep(12), 2000);
  assert.equal(tickStep(6), 5000);
  assert.equal(tickStep(3), 10_000);
  assert.equal(tickStep(1), 30_000);

  // 2s labels with 0.2s marks: ten equal divisions, matching the screenshot.
  assert.equal(minorTickStep(2000, 24), 200);
  assert.equal(minorTickStep(2000, 30), 200);
  assert.equal(minorTickStep(1000, 24), 200);
  assert.equal(minorTickStep(1000, 30), 200);
  assert.equal(minorTickStep(1000, 60), 100);
  assert.equal(minorTickStep(2000, 12), 500);
  assert.equal(minorTickStep(5000, 6), 1000);
  assert.equal(minorTickStep(10_000, 3), 2000);
  assert.equal(minorTickStep(30_000, 1), 5000);
});

test('every minor tick divides its major tick, stays within ten parts and keeps the minimum spacing', () => {
  for (const zoom of [1, 2, 2.9, 3, 4, 5.9, 6, 8, 11.9, 12, 18, 23.9, 24, 36, 47, 48, 60, 96, 120, 180, 240]) {
    const major = tickStep(zoom);
    const minor = minorTickStep(major, zoom);
    assert.ok(minor > 0 && minor <= major, `zoom ${zoom}: ${minor}/${major}`);
    if (minor < major) {
      assert.equal(major % minor, 0, `zoom ${zoom}: ${minor} does not divide ${major}`);
      assert.ok(major / minor <= 10, `zoom ${zoom}: too many subdivisions`);
      assert.ok(minor * zoom / 1000 >= MIN_MINOR_TICK_PX, `zoom ${zoom}: minor ticks too dense`);
    }
  }
  assert.equal(minorTickStep(1000, 30, 100), 1000, 'no fitting subdivision falls back to labelled ticks only');
  assert.equal(minorTickStep(1000, 0), 1000);
  assert.equal(minorTickStep(0, 30), 0);
});
