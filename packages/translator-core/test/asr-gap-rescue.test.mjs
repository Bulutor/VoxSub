import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  planCoverageGaps,
  planRescueWindows,
  rescueUncoveredGaps,
  selectRescueCues,
} from '../src/asr-gap-rescue.mjs';
import { parseSrt, serializeSrt } from '../src/srt.mjs';

test('plans long uncovered gaps and overlapping rescue windows', () => {
  const gaps = planCoverageGaps([
    { startMs: 0, endMs: 1000 },
    { startMs: 4000, endMs: 5000 },
    { startMs: 20000, endMs: 21000 },
  ], 30000, { minGapMs: 5000 });
  assert.deepEqual(gaps, [
    { startMs: 5000, endMs: 20000, durationMs: 15000 },
    { startMs: 21000, endMs: 30000, durationMs: 9000 },
  ]);
  const windows = planRescueWindows(gaps, { windowMs: 12000, strideMs: 10000 });
  assert.equal(windows.length, 3);
  assert.deepEqual(windows[0], { gapStartMs: 5000, gapEndMs: 20000, startMs: 5000, endMs: 17000 });
  assert.deepEqual(windows[1], { gapStartMs: 5000, gapEndMs: 20000, startMs: 15000, endMs: 20000 });
  assert.deepEqual(windows[2], { gapStartMs: 21000, gapEndMs: 30000, startMs: 21000, endMs: 30000 });
});

test('keeps the missing lines from the real large-v3 run and rejects music and existing cues', () => {
  const existing = [
    { startMs: 186410, endMs: 187030 },
    { startMs: 246770, endMs: 247900 },
    { startMs: 247900, endMs: 248278 },
    { startMs: 249070, endMs: 250470 },
  ];
  const candidates = [
    { startMs: 194500, endMs: 196960, text: '夜的世界', avgLogprob: -0.626, noSpeechProb: 0.684, compressionRatio: 0.62 },
    { startMs: 196960, endMs: 197500, text: '非常', avgLogprob: -0.626, noSpeechProb: 0.684, compressionRatio: 0.62 },
    { startMs: 196176, endMs: 198736, text: '优优独播剧场——YoYo Television Series Exclusive', avgLogprob: -0.5, noSpeechProb: 0.1, compressionRatio: 0.8 },
    { startMs: 205000, endMs: 208520, text: '少許だけ 走過那邊', avgLogprob: -0.898, noSpeechProb: 0.092, compressionRatio: 0.87 },
    { startMs: 207220, endMs: 208620, text: '喂', avgLogprob: -0.84, noSpeechProb: 0.02, compressionRatio: 0.82 },
    { startMs: 210380, endMs: 212180, text: '再见啦', avgLogprob: -0.84, noSpeechProb: 0.02, compressionRatio: 0.82 },
    { startMs: 210400, endMs: 212160, text: '再见啦', avgLogprob: -0.80, noSpeechProb: 0.01, compressionRatio: 0.82 },
    { startMs: 214840, endMs: 216240, text: '再见', avgLogprob: -0.84, noSpeechProb: 0.02, compressionRatio: 0.82 },
    { startMs: 243680, endMs: 244400, text: '至此', avgLogprob: -0.166, noSpeechProb: 0.029, compressionRatio: 0.88 },
    { startMs: 244400, endMs: 246020, text: '她离开了我的人生', avgLogprob: -0.166, noSpeechProb: 0.029, compressionRatio: 0.88 },
    { startMs: 246480, endMs: 247900, text: '虽然结局不尽人意', avgLogprob: -0.166, noSpeechProb: 0.029, compressionRatio: 0.88 },
  ];
  const result = selectRescueCues({ candidates, existingCues: existing, language: 'zh' });
  assert.deepEqual(result.accepted.map((item) => item.text), ['喂', '再见啦', '再见', '至此她离开了我的人生']);
  assert.equal(result.accepted[1].startMs, 210400);
  assert.equal(result.accepted[1].endMs, 212160);
  assert.equal(result.accepted[3].startMs, 243680);
  assert.equal(result.accepted[3].endMs, 246020);
  const reasonCounts = {};
  for (const item of result.rejected) for (const reason of item.reasons) reasonCounts[reason] = (reasonCounts[reason] ?? 0) + 1;
  assert.equal(reasonCounts.no_speech, 2);
  assert.equal(reasonCounts.language_mismatch, 2);
  assert.equal(reasonCounts.overlaps_cue, 1);
});

test('rescue rewrites the SRT only with confident in-script speech and writes a report', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-gap-rescue-'));
  try {
    const srtPath = path.join(dir, 'original.asr.srt');
    const before = serializeSrt([
      { startMs: 0, endMs: 1000, text: '开头' },
      { startMs: 20000, endMs: 21000, text: '结尾' },
    ]);
    fs.writeFileSync(srtPath, before, 'utf8');
    const windowsByPath = new Map();
    const extractImpl = async ({ startMs, endMs, out }) => {
      windowsByPath.set(out, { startMs, endMs });
      fs.writeFileSync(out, 'fake-wav', 'utf8');
    };
    const transcribeImpl = async ({ input }) => {
      const win = windowsByPath.get(input);
      if (!win) return { segments: [] };
      if (win.startMs === 1000) {
        return {
          segments: [
            {
              start: 1.5, end: 2.0, text: '你好',
              avg_logprob: -0.3, no_speech_prob: 0.01, compression_ratio: 0.8,
            },
            {
              start: 2.5, end: 3.0, text: '夜の世界がとても',
              avg_logprob: -0.4, no_speech_prob: 0.01, compression_ratio: 0.8,
            },
          ],
        };
      }
      if (win.startMs === 21000) {
        return {
          segments: [{
            start: 1.0, end: 1.5, text: '再见',
            avg_logprob: -0.6, no_speech_prob: 0.02, compression_ratio: 0.8,
          }],
        };
      }
      return { segments: [] };
    };
    const workDir = path.join(dir, 'asr-gap-rescue');
    const summary = await rescueUncoveredGaps({
      input: 'unused.mp4', srtPath, workDir, durationMs: 30000, language: 'zh',
      minGapMs: 5000, windowMs: 12000, strideMs: 10000,
      extractImpl, transcribeImpl,
    });
    assert.equal(summary.gaps, 2);
    assert.equal(summary.windows, 3);
    assert.equal(summary.accepted, 2);
    assert.equal(summary.applied, true);
    assert.deepEqual(summary.addedCues.map((item) => item.text), ['你好', '再见']);
    const after = parseSrt(fs.readFileSync(srtPath, 'utf8'));
    assert.deepEqual(after.map((cue) => [cue.startMs, cue.endMs, cue.text]), [
      [0, 1000, '开头'],
      [2500, 3000, '你好'],
      [20000, 21000, '结尾'],
      [22000, 22500, '再见'],
    ]);
    assert.equal(fs.readFileSync(path.join(dir, 'original.asr.pre-gap-rescue.srt'), 'utf8'), before);
    const report = JSON.parse(fs.readFileSync(path.join(workDir, 'report.json'), 'utf8'));
    assert.equal(report.rejected, 1);
    assert.equal(report.rejectionReasons.language_mismatch, 1);
    assert.equal(fs.readdirSync(workDir).filter((name) => /^rescue-.*\.(wav|srt)$/.test(name)).length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
