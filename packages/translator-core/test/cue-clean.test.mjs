import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trimOverlappingCues } from '../src/cue-clean.mjs';

test('trims a repeated prefix from the next cue', () => {
  const { cues, trimmed } = trimOverlappingCues([
    { text: 'แวะมาค้าขาย', startMs: 32000, endMs: 33000 },
    { text: 'แวะมาค้าขาย เคยมีราชินีปกครอง', startMs: 33000, endMs: 36720 },
  ]);
  assert.equal(trimmed, 1);
  assert.equal(cues.length, 2);
  assert.equal(cues[0].text, 'แวะมาค้าขาย');
  assert.equal(cues[1].text, 'เคยมีราชินีปกครอง');
});

test('keeps normal repeated lines and reindexes cues', () => {
  const { cues, trimmed } = trimOverlappingCues([
    { text: 'yes', startMs: 0, endMs: 1000 },
    { text: 'yes', startMs: 5000, endMs: 6000 },
  ]);
  assert.equal(trimmed, 0);
  assert.deepEqual(cues.map((item) => item.text), ['yes', 'yes']);
  assert.deepEqual(cues.map((item) => item.index), [1, 2]);
});

test('does not trim when the rest would be too short', () => {
  const { cues, trimmed } = trimOverlappingCues([
    { text: 'สวัสดีครับ', startMs: 0, endMs: 1000 },
    { text: 'สวัสดีครับ', startMs: 1000, endMs: 1500 },
  ]);
  assert.equal(trimmed, 0);
  assert.equal(cues[1].text, 'สวัสดีครับ');
});
