import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyTailPadding, padAsrTails } from '../src/asr-tail-pad.mjs';
import { parseSrt, serializeSrt } from '../src/srt.mjs';

test('adds a baseline hold and follows the VAD tail with a 300ms cap', () => {
  const result = applyTailPadding([
    { index: 1, startMs: 0, endMs: 1000, text: '第一句' },
    { index: 2, startMs: 5000, endMs: 6000, text: '第二句' },
    { index: 3, startMs: 12000, endMs: 13000, text: '第三句' },
  ], [
    { startMs: 100, endMs: 1300 },
    { startMs: 5100, endMs: 7000 },
    { startMs: 12100, endMs: 13500 },
  ]);
  assert.deepEqual(result.cues.map((cue) => [cue.startMs, cue.endMs]), [
    [0, 1300],
    [5000, 6300],
    [12000, 13300],
  ]);
  assert.equal(result.changes.length, 3);
  assert.equal(result.changes[0].reason, 'word-plus-vad');
  assert.equal(result.changes[0].addedMs, 300);
  assert.equal(result.changes[1].addedMs, 300);
  assert.equal(result.summary.vadExtended, 3);
  assert.equal(result.summary.addedMs, 900);
});

test('does not add a second hold when the cue already ends after the VAD tail', () => {
  const result = applyTailPadding([
    { startMs: 0, endMs: 1420, text: '已经裁到VAD尾沿+120' },
    { startMs: 5000, endMs: 6000, text: '无VAD' },
  ], [{ startMs: 100, endMs: 1300 }]);
  assert.equal(result.cues[0].endMs, 1420);
  assert.equal(result.cues[1].endMs, 6120);
  assert.equal(result.changes.length, 1);
  assert.equal(result.changes[0].reason, 'word-only');
  assert.equal(result.cues[1].endMs - result.cues[1].startMs, 1120);
});

test('never crosses the next cue and leaves contiguous short cues untouched', () => {
  const limited = applyTailPadding([
    { startMs: 0, endMs: 1000, text: '有空间' },
    { startMs: 1200, endMs: 2000, text: '下一条' },
  ], [{ startMs: 100, endMs: 2000 }]);
  assert.equal(limited.cues[0].endMs, 1150);
  assert.equal(limited.cues[1].endMs, 2120);
  assert.ok(limited.cues[0].endMs <= limited.cues[1].startMs - 50);

  const tight = applyTailPadding([
    { startMs: 0, endMs: 1000, text: '紧邻' },
    { startMs: 1050, endMs: 2000, text: '太近' },
  ], [{ startMs: 100, endMs: 2000 }]);
  assert.equal(tight.cues[0].endMs, 1000);
  assert.equal(tight.summary.skippedNoRoom, 1);

  const contiguous = applyTailPadding([
    { startMs: 0, endMs: 500, text: '短句' },
    { startMs: 500, endMs: 1800, text: '下一条' },
  ], [{ startMs: 100, endMs: 1700 }]);
  assert.equal(contiguous.cues[0].endMs, 500);
  assert.equal(contiguous.cues[1].endMs, 1800);
});

test('padAsrTails writes the SRT, keeps the pre-tail backup and reports every change', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-tail-pad-'));
  try {
    const srtPath = path.join(dir, 'original.asr.srt');
    const before = serializeSrt([
      { startMs: 0, endMs: 1000, text: '第一句' },
      { startMs: 5000, endMs: 6000, text: '第二句' },
    ]);
    fs.writeFileSync(srtPath, before, 'utf8');
    const workDir = path.join(dir, 'asr-tail-pad');
    const summary = padAsrTails({
      srtPath,
      workDir,
      speechSpans: [{ startMs: 100, endMs: 1300 }, { startMs: 5100, endMs: 6500 }],
    });
    assert.equal(summary.enabled, true);
    assert.equal(summary.adjusted, 2);
    assert.equal(summary.applied, true);
    assert.equal(summary.addedMs, 300 + 300);
    const after = parseSrt(fs.readFileSync(srtPath, 'utf8'));
    assert.equal(after[0].endMs, 1300);
    assert.equal(after[1].endMs, 6300);
    assert.equal(after[0].text, '第一句');
    assert.equal(fs.readFileSync(path.join(dir, 'original.asr.pre-tail-pad.srt'), 'utf8'), before);
    const report = JSON.parse(fs.readFileSync(path.join(workDir, 'report.json'), 'utf8'));
    assert.equal(report.changes.length, 2);
    assert.equal(report.changes[0].endMsBefore, 1000);
    assert.equal(report.changes[0].endMsAfter, 1300);
    assert.equal(report.changes[1].endMsAfter, 6300);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
