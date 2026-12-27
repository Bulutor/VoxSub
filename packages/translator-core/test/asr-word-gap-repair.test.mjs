import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  findWordGapCandidates,
  pickRecoveredRange,
  repairWordGapCues,
  textSimilarity,
} from '../src/asr-word-gap-repair.mjs';
import { parseSrt, serializeSrt } from '../src/srt.mjs';

const segments = [
  {
    text: '我们分手吧',
    words: [
      { start: 16.1, end: 16.74, word: '我们' },
      { start: 16.74, end: 17.86, word: '分' },
      { start: 38.11, end: 38.35, word: '手' },
      { start: 38.35, end: 38.49, word: '吧' },
    ],
  },
  {
    text: '原来',
    words: [
      { start: 131.04, end: 131.48, word: '原' },
      { start: 132.82, end: 133.26, word: '来' },
    ],
  },
  {
    text: '普通句子',
    words: [
      { start: 150.0, end: 150.4, word: '普通' },
      { start: 150.45, end: 151.0, word: '句子' },
    ],
  },
];

test('detects cues whose word timestamps contain a large internal gap', () => {
  const candidates = findWordGapCandidates([
    { index: 1, startMs: 16100, endMs: 38490, text: '我们分手吧' },
    { index: 2, startMs: 131040, endMs: 133260, text: '原来' },
    { index: 3, startMs: 150000, endMs: 151000, text: '普通句子' },
  ], segments);
  assert.equal(candidates.length, 2);
  assert.equal(candidates[0].gapMs, 20250);
  assert.equal(candidates[0].trailingStartMs, 38110);
  assert.equal(candidates[1].gapMs, 1340);
  assert.equal(candidates[1].trailingStartMs, 132820);
});

test('matches whole-cue text against recovered segments within an edit-distance tolerance', () => {
  assert.ok(textSimilarity('你说的对', '你说得对') >= 0.75);
  assert.ok(textSimilarity('干嘛非要留在最不开心的这一天呢', '干嘛非要留在最不开心的这一天') >= 0.75);
  assert.ok(textSimilarity('原来', '来') < 0.75);

  const recovered = [
    { text: '至此', startMs: 243680, endMs: 244400 },
    { text: '她离开了我的人生', startMs: 244400, endMs: 246020 },
  ];
  const best = pickRecoveredRange('至此她离开了我的人生', recovered);
  assert.equal(best.similarity, 1);
  assert.equal(best.startMs, 243680);
  assert.equal(best.endMs, 246020);
  assert.equal(best.startIndex, 0);
  assert.equal(best.endIndex, 1);
});

test('word-gap repair re-anchors the cue from a short VAD-off window and keeps low-similarity cues', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-word-repair-'));
  try {
    const srtPath = path.join(dir, 'original.asr.srt');
    const before = serializeSrt([
      { startMs: 16100, endMs: 38490, text: '我们分手吧' },
      { startMs: 131040, endMs: 133260, text: '原来' },
      { startMs: 140000, endMs: 141000, text: '下一句' },
    ]);
    fs.writeFileSync(srtPath, before, 'utf8');
    const windows = new Map();
    const extractImpl = async ({ startMs, endMs, out }) => {
      windows.set(out, { startMs, endMs });
      fs.writeFileSync(out, 'fake-wav', 'utf8');
    };
    const transcribeImpl = async ({ input }) => {
      const win = windows.get(input);
      if (win?.startMs === 37310) {
        return {
          segments: [{
            text: '我们分手吧',
            start: 0.19,
            end: 1.43,
            words: [
              { start: 0.19, end: 0.72, word: '我们' },
              { start: 0.72, end: 0.9, word: '分' },
              { start: 0.9, end: 1.08, word: '手' },
              { start: 1.08, end: 1.43, word: '吧' },
            ],
          }],
        };
      }
      if (win?.startMs === 132020) {
        return {
          segments: [{
            text: '来',
            start: 0.8,
            end: 1.24,
            words: [{ start: 0.8, end: 1.24, word: '来' }],
          }],
        };
      }
      return { segments: [] };
    };
    const workDir = path.join(dir, 'asr-word-gap-repair');
    const summary = await repairWordGapCues({
      input: 'unused.mp4', srtPath, workDir, segments, language: 'zh', durationMs: 200000,
      speechSpans: [
        { startMs: 37700, endMs: 38600 },
        { startMs: 132900, endMs: 133200 },
      ],
      extractImpl, transcribeImpl,
    });
    assert.equal(summary.suspicious, 2);
    assert.equal(summary.repaired, 1);
    assert.equal(summary.vadShifted, 1);
    assert.equal(summary.skipped, 1);
    assert.equal(summary.statusCounts.low_similarity, 1);
    assert.equal(summary.applied, true);
    const after = parseSrt(fs.readFileSync(srtPath, 'utf8'));
    assert.equal(after[0].startMs, 37620);
    assert.equal(after[0].endMs, 38740);
    assert.equal(after[0].text, '我们分手吧');
    assert.equal(after[1].startMs, 131040);
    assert.equal(after[1].endMs, 133260);
    assert.equal(fs.readFileSync(path.join(dir, 'original.asr.pre-word-repair.srt'), 'utf8'), before);
    const report = JSON.parse(fs.readFileSync(path.join(workDir, 'report.json'), 'utf8'));
    assert.equal(report.changes.length, 1);
    assert.equal(report.changes[0].startMsBefore, 16100);
    assert.equal(report.changes[0].startMsAfter, 37620);
    assert.equal(report.changes[0].vadStartMs, 37700);
    assert.equal(report.changes[0].headShiftedByVadMs, 120);
    assert.equal(report.changes[0].recoveredText, '我们分手吧');
    assert.equal(report.skippedDetails[0].status, 'low_similarity');
    assert.equal(fs.readdirSync(workDir).filter((name) => /^repair-.*\.(wav|srt)$/.test(name)).length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('skips a word-gap cue when the re-alignment window contains no VAD speech', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-word-repair-novad-'));
  try {
    const srtPath = path.join(dir, 'original.asr.srt');
    const before = serializeSrt([{ startMs: 16100, endMs: 38490, text: '我们分手吧' }]);
    fs.writeFileSync(srtPath, before, 'utf8');
    const workDir = path.join(dir, 'asr-word-gap-repair');
    const summary = await repairWordGapCues({
      input: 'unused.mp4', srtPath, workDir, segments, language: 'zh', durationMs: 200000,
      speechSpans: [],
      extractImpl: async () => { throw new Error('must not extract without VAD speech'); },
      transcribeImpl: async () => { throw new Error('must not transcribe without VAD speech'); },
    });
    assert.equal(summary.suspicious, 1);
    assert.equal(summary.repaired, 0);
    assert.equal(summary.statusCounts.no_vad_speech, 1);
    assert.equal(fs.readFileSync(srtPath, 'utf8'), before);
    const report = JSON.parse(fs.readFileSync(path.join(workDir, 'report.json'), 'utf8'));
    assert.equal(report.skippedDetails[0].status, 'no_vad_speech');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
