import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { calibrateAsrBoundaries, refineCueBoundaries } from '../src/asr-boundaries.mjs';
import { scanSpeechSpans } from '../src/asr.mjs';
import { parseSrt, serializeSrt } from '../src/srt.mjs';

const FAKE_WORKER = `
const fs = require('node:fs');
const args = process.argv.slice(2);
const value = (name) => args[args.indexOf(name) + 1];
const spans = JSON.parse(process.env.VOXSUB_TEST_SPANS || '[]');
fs.writeFileSync(value('--output'), JSON.stringify({
  ok: true,
  durationMs: 10000,
  speechMs: 0,
  speech: spans,
  args,
}));
process.stdout.write(JSON.stringify({ ok: true }) + '\\n');
`;

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-boundary-'));
}

test('trims head and tail silence to speech edges while keeping lead and hold padding', () => {
  const cues = [
    { index: 1, startMs: 500, endMs: 4200, text: '第一句' },
    { index: 2, startMs: 5000, endMs: 9000, text: '第二句' },
  ];
  const speech = [
    { startMs: 1000, endMs: 2000 },
    { startMs: 2300, endMs: 2600 },
    { startMs: 5050, endMs: 8900 },
  ];
  const result = refineCueBoundaries(cues, speech);
  assert.equal(result.cues.length, 2);
  assert.deepEqual(result.cues[0], { index: 1, startMs: 920, endMs: 2720, text: '第一句' });
  assert.equal(result.cues[1].startMs, 5000);
  assert.equal(result.cues[1].endMs, 9000);
  // Original objects are not mutated.
  assert.equal(cues[0].startMs, 500);
  assert.equal(cues[0].endMs, 4200);
  assert.equal(result.changes.length, 1);
  assert.equal(result.changes[0].trimmedHeadMs, 420);
  assert.equal(result.changes[0].trimmedTailMs, 1480);
  assert.equal(result.changes[0].text, '第一句');
  assert.equal(result.summary.changed, 1);
  assert.equal(result.summary.headTrimmed, 1);
  assert.equal(result.summary.tailTrimmed, 1);
  assert.equal(result.summary.trimmedMs, 1900);
  assert.equal(result.summary.skipped.tight, 1);
});

test('leaves tight cues untouched and never extends a cue past its original end', () => {
  const tight = [{ startMs: 920, endMs: 2720, text: '已贴合' }];
  const unchanged = refineCueBoundaries(tight, [{ startMs: 1000, endMs: 2600 }]);
  assert.equal(unchanged.changes.length, 0);
  assert.equal(unchanged.summary.skipped.tight, 1);
  assert.deepEqual(unchanged.cues[0], tight[0]);

  const result = refineCueBoundaries(
    [{ startMs: 2000, endMs: 3000, text: '后半句还在说' }],
    [{ startMs: 2500, endMs: 4000 }],
  );
  assert.equal(result.cues[0].startMs, 2420);
  assert.equal(result.cues[0].endMs, 3000);
  assert.equal(result.changes[0].trimmedHeadMs, 420);
  assert.equal(result.changes[0].trimmedTailMs, 0);
});

test('leaves cues without speech and overlapping neighbours untouched', () => {
  const noSpeech = refineCueBoundaries(
    [{ startMs: 2000, endMs: 3000, text: '静音段' }],
    [{ startMs: 1000, endMs: 1500 }],
  );
  assert.equal(noSpeech.changes.length, 0);
  assert.equal(noSpeech.summary.skipped.noSpeech, 1);
  assert.equal(noSpeech.cues[0].startMs, 2000);

  const overlapping = [
    { startMs: 500, endMs: 4200, text: '前一条' },
    { startMs: 4000, endMs: 9000, text: '后一条' },
  ];
  const skipped = refineCueBoundaries(overlapping, [{ startMs: 1000, endMs: 8000 }]);
  assert.equal(skipped.changes.length, 0);
  assert.equal(skipped.summary.skipped.overlap, 2);
  assert.deepEqual(skipped.cues, overlapping);
});

test('does not trim a cue below the minimum duration', () => {
  const result = refineCueBoundaries(
    [{ startMs: 0, endMs: 5000, text: '很短的一声' }],
    [{ startMs: 4800, endMs: 4850 }],
  );
  assert.equal(result.changes.length, 0);
  assert.equal(result.summary.skipped.tooShort, 1);
  assert.equal(result.cues[0].startMs, 0);
  assert.equal(result.cues[0].endMs, 5000);
});

test('ignores a next-sentence VAD chunk that only enters the tail of a contiguous previous cue', () => {
  const cues = [
    { index: 1, startMs: 0, endMs: 4740, text: 'Hello, this is a test of the Vox sub transcription pipeline.' },
    { index: 2, startMs: 4740, endMs: 5980, text: 'The weather is nice today.' },
  ];
  const speech = [
    { startMs: 130, endMs: 574 },
    { startMs: 898, endMs: 3934 },
    { startMs: 4706, endMs: 6046 },
  ];
  const result = refineCueBoundaries(cues, speech);
  assert.equal(result.changes.length, 1);
  assert.equal(result.cues[0].startMs, 0);
  assert.equal(result.cues[0].endMs, 4054);
  assert.equal(result.changes[0].trimmedTailMs, 686);
  assert.equal(result.changes[0].trimmedHeadMs, 0);
  assert.equal(result.cues[1].startMs, 4740);
  assert.equal(result.cues[1].endMs, 5980);
  assert.equal(result.summary.skipped.tight, 1);
});

test('keeps the end when a large crossing chunk is continuous speech, not the next sentence', () => {
  const cues = [
    { startMs: 0, endMs: 3000, text: '前半句' },
    { startMs: 3000, endMs: 9000, text: '后半句' },
  ];
  const speech = [
    { startMs: 200, endMs: 2000 },
    { startMs: 2200, endMs: 9000 },
  ];
  const result = refineCueBoundaries(cues, speech);
  assert.equal(result.changes.length, 0);
  assert.equal(result.summary.skipped.tight, 2);
  assert.equal(result.cues[0].endMs, 3000);
});

test('reports a cue as ambiguous when its only speech belongs to the next cue', () => {
  const result = refineCueBoundaries(
    [
      { startMs: 0, endMs: 1000, text: '只有一点前一句语音' },
      { startMs: 1000, endMs: 5000, text: '下一句' },
    ],
    [{ startMs: 900, endMs: 4000 }],
  );
  assert.equal(result.summary.skipped.ambiguous, 1);
  assert.equal(result.cues[0].startMs, 0);
  assert.equal(result.cues[0].endMs, 1000);
  assert.equal(result.cues[1].endMs, 4120);
  assert.equal(result.changes.length, 1);
});

test('scanSpeechSpans forwards fine VAD options and keeps the coverage-scan defaults', async () => {
  const dir = tempDir();
  try {
    const worker = path.join(dir, 'fake-worker.cjs');
    fs.writeFileSync(worker, FAKE_WORKER, 'utf8');
    const run = (extra = {}) => scanSpeechSpans({
      input: 'fake-video.mp4',
      output: path.join(dir, 'speech.json'),
      python: process.execPath,
      worker,
      timeoutMs: 20_000,
      ...extra,
    });

    const fine = await run({ minSilenceMs: 120, speechPadMs: 30, threshold: 0.35 });
    assert.equal(fine.speech.length, 0);
    assert.ok(fine.args.includes('--vad-min-silence-ms'));
    assert.equal(fine.args[fine.args.indexOf('--vad-min-silence-ms') + 1], '120');
    assert.equal(fine.args[fine.args.indexOf('--vad-speech-pad-ms') + 1], '30');
    assert.equal(fine.args[fine.args.indexOf('--vad-threshold') + 1], '0.35');

    const defaults = await run();
    assert.ok(!defaults.args.includes('--vad-min-silence-ms'));
    assert.ok(!defaults.args.includes('--vad-speech-pad-ms'));
    assert.ok(!defaults.args.includes('--vad-threshold'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('calibrateAsrBoundaries rewrites the SRT, keeps the pre-trim copy and writes a report', async () => {
  const dir = tempDir();
  const previousSpans = process.env.VOXSUB_TEST_SPANS;
  try {
    const worker = path.join(dir, 'fake-worker.cjs');
    fs.writeFileSync(worker, FAKE_WORKER, 'utf8');
    const srtPath = path.join(dir, 'original.asr.srt');
    const before = serializeSrt([
      { startMs: 500, endMs: 4200, text: '第一句' },
      { startMs: 5000, endMs: 9000, text: '第二句' },
    ]);
    fs.writeFileSync(srtPath, before, 'utf8');
    process.env.VOXSUB_TEST_SPANS = JSON.stringify([
      { startMs: 1000, endMs: 2000 },
      { startMs: 2300, endMs: 2600 },
      { startMs: 5050, endMs: 8900 },
    ]);
    const workDir = path.join(dir, 'asr-boundaries');
    const summary = await calibrateAsrBoundaries({
      input: 'fake-video.mp4',
      srtPath,
      workDir,
      python: process.execPath,
      worker,
      vadMinSilenceMs: 100,
      vadSpeechPadMs: 20,
      vadThreshold: 0.4,
    });
    assert.equal(summary.enabled, true);
    assert.equal(summary.method, 'vad-boundary-trim');
    assert.equal(summary.changed, 1);
    assert.equal(summary.headTrimmed, 1);
    assert.equal(summary.tailTrimmed, 1);
    assert.equal(summary.trimmedMs, 1900);
    assert.equal(summary.applied, true);
    assert.equal(summary.settings.vadMinSilenceMs, 100);
    assert.equal(summary.settings.vadSpeechPadMs, 20);
    assert.equal(summary.settings.vadThreshold, 0.4);

    const after = parseSrt(fs.readFileSync(srtPath, 'utf8'));
    assert.equal(after.length, 2);
    assert.equal(after[0].startMs, 920);
    assert.equal(after[0].endMs, 2720);
    assert.equal(after[0].text, '第一句');
    assert.equal(after[1].startMs, 5000);
    assert.equal(after[1].endMs, 9000);
    assert.equal(fs.readFileSync(path.join(dir, 'original.asr.pre-boundary.srt'), 'utf8'), before);

    const report = JSON.parse(fs.readFileSync(path.join(workDir, 'report.json'), 'utf8'));
    assert.equal(report.changes.length, 1);
    assert.equal(report.changes[0].text, '第一句');
    assert.equal(report.changes[0].startMsAfter, 920);
    assert.equal(report.speechSpans, 3);
    assert.ok(fs.existsSync(path.join(workDir, 'speech.json')));
  } finally {
    if (previousSpans === undefined) delete process.env.VOXSUB_TEST_SPANS;
    else process.env.VOXSUB_TEST_SPANS = previousSpans;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
