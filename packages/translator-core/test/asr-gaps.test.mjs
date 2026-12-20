import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  findUncoveredSpeech,
  groupUncoveredSpeech,
  planRepairWindows,
  selectRecoveredCues,
  subtractSpans,
} from '../src/asr-coverage.mjs';
import { parseGlossary } from '../src/pipeline.mjs';

test('coverage subtracts cues from speech with a boundary tolerance', () => {
  const speech = [
    { startMs: 0, endMs: 5000 },
    { startMs: 7000, endMs: 12000 },
  ];
  const cues = [
    { startMs: 500, endMs: 3000 },
    { startMs: 9000, endMs: 11000 },
  ];
  assert.deepEqual(findUncoveredSpeech(speech, cues, { toleranceMs: 300 }), [
    { startMs: 0, endMs: 200 },
    { startMs: 3300, endMs: 5000 },
    { startMs: 7000, endMs: 8700 },
    { startMs: 11300, endMs: 12000 },
  ]);
});

test('subtractSpans merges overlapping cuts and keeps the remaining order', () => {
  assert.deepEqual(subtractSpans(
    [{ startMs: 0, endMs: 10000 }],
    [{ startMs: 5000, endMs: 7000 }, { startMs: 6000, endMs: 8000 }, { startMs: 1000, endMs: 2000 }],
  ), [
    { startMs: 0, endMs: 1000 },
    { startMs: 2000, endMs: 5000 },
    { startMs: 8000, endMs: 10000 },
  ]);
});

test('short uncovered speech pieces merge into one qualifying repair region', () => {
  const pieces = [
    { startMs: 1500, endMs: 5000 },
    { startMs: 5300, endMs: 8000 },
    { startMs: 8200, endMs: 10600 },
    { startMs: 12300, endMs: 14000 },
  ];
  const clusters = groupUncoveredSpeech(pieces, { joinGapMs: 1000 });
  assert.equal(clusters.length, 2);
  assert.equal(clusters[0].startMs, 1500);
  assert.equal(clusters[0].endMs, 10600);
  assert.equal(clusters[0].missingMs, 8600);
  assert.equal(clusters[1].missingMs, 1700);
});

test('repair windows follow VAD speech chunks, not the whole 30s gap', () => {
  const speech = [
    { startMs: 1000, endMs: 5000 },
    { startMs: 5000, endMs: 8000 },
    { startMs: 8000, endMs: 11000 },
    { startMs: 12000, endMs: 14000 },
  ];
  const cues = [
    { startMs: 600, endMs: 1200 },
    { startMs: 10900, endMs: 12000 },
  ];
  const plan = planRepairWindows({
    speech,
    cues,
    durationMs: 15000,
    toleranceMs: 300,
    minMissingMs: 2000,
    joinGapMs: 1000,
    padMs: 150,
    maxUnitMs: 12000,
    overlapMs: 400,
  });
  assert.equal(plan.gaps.length, 1);
  assert.equal(plan.gaps[0].startMs, 1500);
  assert.equal(plan.gaps[0].endMs, 10600);
  assert.equal(plan.gaps[0].missingMs, 9100);
  assert.deepEqual(plan.units.map((unit) => [unit.startMs, unit.endMs, unit.gapIndex]), [
    [850, 5150, 0],
    [4850, 8150, 0],
    [7850, 11150, 0],
  ]);
});

test('a VAD speech chunk longer than maxUnitMs is split into overlapping windows', () => {
  const plan = planRepairWindows({
    speech: [{ startMs: 0, endMs: 30000 }],
    cues: [{ startMs: 0, endMs: 1000 }],
    durationMs: 30000,
    toleranceMs: 0,
    minMissingMs: 2000,
    padMs: 0,
    maxUnitMs: 12000,
    overlapMs: 400,
  });
  assert.equal(plan.gaps.length, 1);
  assert.deepEqual(plan.units.map((unit) => [unit.startMs, unit.endMs]), [
    [0, 12000],
    [11600, 23600],
    [23200, 30000],
  ]);
});

test('recovered cues reject existing-cue overlap, silence hallucinations and reuse', () => {
  const baseCues = [{ startMs: 56790, endMs: 58790, text: 'existing' }];
  const uncovered = [{ startMs: 26740, endMs: 56790 }];
  const window = { startMs: 50510, endMs: 56940 };
  const good = { startMs: 50520, endMs: 56200, text: 'recovered speech' };
  const hallucination = { startMs: 56440, endMs: 58440, text: 'ขอบคุณครับ' };
  const tail = { startMs: 56700, endMs: 56840, text: 'too small' };

  const first = selectRecoveredCues([hallucination, tail, good], { baseCues, uncovered, window });
  assert.deepEqual(first.accepted, [{ startMs: 50520, endMs: 56200, text: 'recovered speech' }]);
  assert.deepEqual(first.rejected.map((item) => item.reason), ['overlaps-existing-cue', 'fragment-too-short']);

  const second = selectRecoveredCues([good, good], { baseCues, uncovered, window });
  assert.equal(second.accepted.length, 1);
  assert.equal(second.rejected.length, 1);
  assert.equal(second.rejected[0].reason, 'not-on-uncovered-speech');
});

test('parses glossary lines and ignores comments', () => {
  assert.deepEqual(parseGlossary('# comment\nหน้ากาก=面具\nface => 脸\nbad line\n'), [
    { source: 'หน้ากาก', target: '面具' },
    { source: 'face', target: '脸' },
  ]);
});
