import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyWordTimestamps, calibrateWordTimings } from '../src/asr-words.mjs';
import { parseSrt, serializeSrt } from '../src/srt.mjs';

test('uses the first word start and last word end for each matching cue', () => {
  const cues = [
    { index: 1, startMs: 1000, endMs: 5000, text: 'ฉันรักเธอ' },
    { index: 2, startMs: 5000, endMs: 9000, text: '再见' },
  ];
  const segments = [
    {
      start: 0.9,
      end: 5.2,
      text: 'ฉันรักเธอ',
      words: [
        { start: 1.234, end: 1.4, word: 'ฉัน' },
        { start: 1.45, end: 2.0, word: 'รัก' },
        { start: 2.1, end: 2.35, word: 'เธอ' },
      ],
    },
    {
      start: 5.1,
      end: 8.8,
      text: '再见',
      words: [
        { start: 5.25, end: 5.6, word: '再' },
        { start: 5.7, end: 6.04, word: '见' },
      ],
    },
  ];
  const result = applyWordTimestamps(cues, segments);
  assert.equal(result.cues.length, 2);
  assert.equal(result.cues[0].startMs, 1234);
  assert.equal(result.cues[0].endMs, 2350);
  assert.equal(result.cues[0].text, 'ฉันรักเธอ');
  assert.equal(result.cues[1].startMs, 5250);
  assert.equal(result.cues[1].endMs, 6040);
  assert.equal(result.cues[1].text, '再见');
  // Original cues are not mutated.
  assert.equal(cues[0].startMs, 1000);
  assert.equal(cues[0].endMs, 5000);
  assert.equal(result.changes.length, 2);
  assert.equal(result.changes[0].firstWord.word, 'ฉัน');
  assert.equal(result.changes[0].lastWord.word, 'เธอ');
  assert.equal(result.changes[0].startDeltaMs, 234);
  assert.equal(result.changes[0].endDeltaMs, -2650);
  assert.equal(result.summary.total, 2);
  assert.equal(result.summary.withWords, 2);
  assert.equal(result.summary.adjusted, 2);
  assert.equal(result.summary.startChanged, 2);
  assert.equal(result.summary.endChanged, 2);
});

test('skips a mismatched text or a segment without usable words but keeps the other cues', () => {
  const cues = [
    { index: 1, startMs: 0, endMs: 1000, text: '甲 乙' },
    { index: 2, startMs: 1100, endMs: 2000, text: '原文' },
    { index: 3, startMs: 2100, endMs: 3000, text: '没有词' },
  ];
  const segments = [
    { text: '甲  乙', words: [{ start: 0.1, end: 0.4, word: '甲' }, { start: 0.5, end: 0.9, word: '乙' }] },
    { text: '换过的文字', words: [{ start: 1.2, end: 1.8, word: '换' }] },
    { text: '没有词', words: [] },
  ];
  const result = applyWordTimestamps(cues, segments);
  assert.equal(result.cues[0].startMs, 100);
  assert.equal(result.cues[0].endMs, 900);
  assert.equal(result.cues[1].startMs, 1100);
  assert.equal(result.cues[1].endMs, 2000);
  assert.equal(result.cues[2].startMs, 2100);
  assert.equal(result.cues[2].endMs, 3000);
  assert.equal(result.changes.length, 1);
  assert.equal(result.summary.withWords, 1);
  assert.equal(result.summary.skipped.mismatch, 1);
  assert.equal(result.summary.skipped.noWords, 1);
});

test('clamps word edges to neighbouring cues and never creates an overlap', () => {
  const cues = [
    { index: 1, startMs: 0, endMs: 1000, text: '甲' },
    { index: 2, startMs: 1000, endMs: 2000, text: '乙' },
  ];
  const segments = [
    {
      text: '甲',
      words: [{ start: 0.05, end: 0.4, word: '甲' }, { start: 0.5, end: 1.2, word: '甲' }],
    },
    {
      text: '乙',
      words: [{ start: 0.92, end: 1.1, word: '乙' }, { start: 1.15, end: 1.6, word: '乙' }],
    },
  ];
  const result = applyWordTimestamps(cues, segments);
  assert.equal(result.cues[0].startMs, 50);
  assert.equal(result.cues[0].endMs, 1000);
  assert.equal(result.cues[1].startMs, 1000);
  assert.equal(result.cues[1].endMs, 1600);
  assert.ok(result.cues[0].endMs <= result.cues[1].startMs);
  assert.equal(result.summary.skipped.clamped, 2);
  assert.equal(result.summary.adjusted, 2);
});

test('returns untouched copies when the SRT and segment counts differ or word times are invalid', () => {
  const cues = [{ startMs: 0, endMs: 1000, text: '甲' }, { startMs: 1200, endMs: 2000, text: '乙' }];
  const mismatch = applyWordTimestamps(cues, [{ text: '甲', words: [{ start: 0.1, end: 0.5, word: '甲' }] }]);
  assert.equal(mismatch.changes.length, 0);
  assert.deepEqual(mismatch.cues, cues);
  assert.notEqual(mismatch.cues, cues);
  assert.equal(mismatch.summary.skipped.mismatch, 2);

  const invalid = applyWordTimestamps(
    [{ startMs: 0, endMs: 1000, text: '零长度' }],
    [{ text: '零长度', words: [{ start: 0.0001, end: 0.0004, word: '零' }] }],
  );
  assert.equal(invalid.changes.length, 0);
  assert.equal(invalid.cues[0].endMs, 1000);
  assert.equal(invalid.summary.skipped.invalid, 1);
});

test('calibrateWordTimings saves words, updates the SRT once and writes a traceable report', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-words-'));
  try {
    const srtPath = path.join(dir, 'original.asr.srt');
    const before = serializeSrt([
      { startMs: 1000, endMs: 5000, text: 'ฉันรักเธอ' },
      { startMs: 5000, endMs: 9000, text: '再见' },
    ]);
    fs.writeFileSync(srtPath, before, 'utf8');
    const workDir = path.join(dir, 'asr-words');
    const summary = calibrateWordTimings({
      srtPath,
      workDir,
      backend: 'faster-whisper',
      model: 'large-v3',
      language: 'zh',
      duration: 12.5,
      segments: [
        {
          id: 1,
          start: 0.9,
          end: 5.2,
          text: '  ฉันรักเธอ ',
          words: [
            { start: 1.234, end: 1.4, word: 'ฉัน' },
            { start: 1.45, end: 2.0, word: 'รัก' },
            { start: 2.1, end: 2.35, word: 'เธอ' },
          ],
        },
        {
          id: 2,
          start: 5.1,
          end: 8.8,
          text: '再见',
          words: [{ start: 5.25, end: 5.6, word: '再' }, { start: 5.7, end: 6.04, word: '见' }],
        },
      ],
    });
    assert.equal(summary.enabled, true);
    assert.equal(summary.method, 'whisper-word-dtw');
    assert.equal(summary.backend, 'faster-whisper');
    assert.equal(summary.model, 'large-v3');
    assert.equal(summary.segments, 2);
    assert.equal(summary.segmentsWithWords, 2);
    assert.equal(summary.words, 5);
    assert.equal(summary.withWords, 2);
    assert.equal(summary.adjusted, 2);
    assert.equal(summary.applied, true);

    const after = parseSrt(fs.readFileSync(srtPath, 'utf8'));
    assert.equal(after[0].startMs, 1234);
    assert.equal(after[0].endMs, 2350);
    assert.equal(after[0].text, 'ฉันรักเธอ');
    assert.equal(after[1].startMs, 5250);
    assert.equal(after[1].endMs, 6040);
    assert.equal(fs.readFileSync(path.join(dir, 'original.asr.pre-word.srt'), 'utf8'), before);

    const words = JSON.parse(fs.readFileSync(path.join(workDir, 'words.json'), 'utf8'));
    assert.equal(words.backend, 'faster-whisper');
    assert.equal(words.language, 'zh');
    assert.equal(words.duration, 12.5);
    assert.equal(words.segments.length, 2);
    assert.deepEqual(words.segments[0].words[0], { start: 1.234, end: 1.4, word: 'ฉัน' });
    assert.equal(words.segments[0].text, 'ฉันรักเธอ');

    const report = JSON.parse(fs.readFileSync(path.join(workDir, 'report.json'), 'utf8'));
    assert.equal(report.changes.length, 2);
    assert.equal(report.changes[0].startMsBefore, 1000);
    assert.equal(report.changes[0].startMsAfter, 1234);
    assert.equal(report.changes[1].endMsAfter, 6040);
    assert.equal(report.changes[1].lastWord.word, '见');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
