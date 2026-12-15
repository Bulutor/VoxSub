import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectGaps, mergeCues, offsetCues } from '../src/asr-gaps.mjs';
import { parseGlossary } from '../src/pipeline.mjs';

test('detects interior gaps above the threshold and ignores long ones', () => {
  const cues = [
    { startMs: 0, endMs: 1000, text: 'a' },
    { startMs: 5000, endMs: 6000, text: 'b' },
    { startMs: 20000, endMs: 21000, text: 'c' },
    { startMs: 300000, endMs: 301000, text: 'd' },
  ];
  assert.deepEqual(detectGaps(cues, { thresholdMs: 3000, maxGapMs: 60000 }), [
    { startMs: 1000, endMs: 5000, durationMs: 4000 },
    { startMs: 6000, endMs: 20000, durationMs: 14000 },
  ]);
});

test('parses glossary lines and ignores comments', () => {
  assert.deepEqual(parseGlossary('# comment\nหน้ากาก=面具\nface => 脸\nbad line\n'), [
    { source: 'หน้ากาก', target: '面具' },
    { source: 'face', target: '脸' },
  ]);
});

test('offsets and merges recovered cues in timeline order', () => {
  const base = [
    { startMs: 0, endMs: 1000, text: 'a' },
    { startMs: 10000, endMs: 11000, text: 'c' },
  ];
  const recovered = offsetCues([
    { startMs: 1000, endMs: 3000, text: 'b1' },
    { startMs: 3000, endMs: 5000, text: 'b2' },
  ], 2000);
  const merged = mergeCues(base, recovered);
  assert.deepEqual(merged.map((cue) => cue.text), ['a', 'b1', 'b2', 'c']);
  assert.deepEqual(merged.map((cue) => cue.index), [1, 2, 3, 4]);
  assert.equal(merged[1].startMs, 3000);
});
