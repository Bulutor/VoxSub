import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createTranslationDraft,
  readTranslationDraft,
  saveTranslationDraft,
  summarizeTranslation,
  diffAgainstMachine,
  validateForExport,
  sortedCuesForExport,
} from '../src/translation-store.mjs';

function tempJob() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-store-'));
  return dir;
}

const cues = [
  { id: 'c1', startMs: 0, endMs: 1000, sourceText: 'สวัสดี', targetText: '你好', draftText: '你好', flags: [] },
  { id: 'c2', startMs: 1000, endMs: 2000, sourceText: 'ขอบคุณ', targetText: '', draftText: '', flags: [{ code: 'empty', detail: 'empty output' }] },
];

test('creates a draft and an immutable machine draft', () => {
  const dir = tempJob();
  createTranslationDraft(dir, {
    jobId: 'job-1',
    input: 'D:\\video.mp4',
    sourceLang: 'th',
    targetLang: 'zh',
    durationMs: 2000,
    cues,
  });
  const doc = readTranslationDraft(dir);
  assert.equal(doc.cues.length, 2);
  assert.equal(doc.summary.empty, 1);
  assert.equal(doc.cues[0].targetText, '你好');

  const machine = JSON.parse(fs.readFileSync(path.join(dir, 'work', 'translation.machine.json'), 'utf8'));
  assert.equal(machine.machine, true);
  assert.equal(machine.cues[0].edited, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('saves edits, resequences duplicate ids and recalculates the summary', () => {
  const dir = tempJob();
  createTranslationDraft(dir, { jobId: 'job-2', cues });
  const next = saveTranslationDraft(dir, [
    { ...cues[0], targetText: '你好呀', edited: true },
    { ...cues[1], targetText: '谢谢', edited: true },
    { ...cues[1], id: 'c2', targetText: '再次', edited: true },
  ]);
  assert.equal(next.cues.length, 3);
  assert.equal(next.cues[2].id, 'c2-2');
  assert.equal(next.summary.edited, 3);
  assert.equal(next.summary.empty, 0);
  assert.ok(next.updatedAt);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('diffs the current draft against the machine draft', () => {
  const machine = [{ id: 'c1', startMs: 0, endMs: 1000, sourceText: 'a', targetText: 'A' }];
  const current = [
    { id: 'c1', startMs: 100, endMs: 1200, sourceText: 'a', targetText: 'A2' },
    { id: 'c9', startMs: 1200, endMs: 1600, sourceText: 'b', targetText: 'B' },
  ];
  assert.deepEqual(diffAgainstMachine(current, machine), {
    edited: 1,
    timeAdjusted: 1,
    added: 1,
    removed: 0,
  });
});

test('validates export rules', () => {
  assert.deepEqual(validateForExport(cues, { allowEmpty: false }), ['第 2 条译文为空']);
  assert.deepEqual(validateForExport(cues, { allowEmpty: true }), []);
  assert.match(validateForExport([{ id: 'x', startMs: 900, endMs: 800, targetText: 'a' }])[0], /结束时间/);
});

test('sorts by start time for export and summarizes flags', () => {
  const sorted = sortedCuesForExport([
    { id: 'b', startMs: 3000, endMs: 4000 },
    { id: 'a', startMs: 1000, endMs: 2000 },
  ]);
  assert.deepEqual(sorted.map((item) => item.id), ['a', 'b']);
  assert.equal(summarizeTranslation(cues).flagged, 1);
  assert.equal(summarizeTranslation(cues).flagCounts.empty, 1);
});

test('persists the review decision and candidate for audit', () => {
  const dir = tempJob();
  createTranslationDraft(dir, {
    jobId: 'job-review',
    cues: [{
      ...cues[0],
      riskReasons: ['number_or_unit'],
      review: {
        selected: true,
        reasons: ['flagged', 'high_risk'],
        riskReasons: ['number_or_unit'],
        model: 'hy-mt-7b',
        draftFlags: [{ code: 'number_missing', detail: '8' }],
        candidateText: '价格8泰铢',
        candidateFlags: [],
        similarity: 0.45,
        outcome: 'accepted',
        judge: { model: 'qwen3.5-4b', verdict: 'candidate_ok', reason: 'paraphrase' },
        ignored: 'must not be persisted',
      },
    }],
  });
  const current = readTranslationDraft(dir);
  const machine = JSON.parse(fs.readFileSync(path.join(dir, 'work', 'translation.machine.json'), 'utf8'));
  assert.deepEqual(current.cues[0].review, {
    selected: true,
    reasons: ['flagged', 'high_risk'],
    riskReasons: ['number_or_unit'],
    model: 'hy-mt-7b',
    draftFlags: [{ code: 'number_missing', detail: '8' }],
    candidateText: '价格8泰铢',
    candidateFlags: [],
    similarity: 0.45,
    outcome: 'accepted',
    judge: { model: 'qwen3.5-4b', verdict: 'candidate_ok', reason: 'paraphrase' },
  });
  assert.deepEqual(current.cues[0].riskReasons, ['number_or_unit']);
  assert.equal(machine.cues[0].review.outcome, 'accepted');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('draft style round-trips, survives cue-only saves and legacy drafts get defaults', () => {
  const dir = tempJob();
  createTranslationDraft(dir, {
    jobId: 'job-style',
    targetLang: 'zh',
    options: { stylePreset: 'landscape' },
    cues,
  });
  let doc = readTranslationDraft(dir);
  assert.equal(doc.schemaVersion, 3);
  assert.equal(doc.style.fontFamily, 'Microsoft YaHei');
  assert.equal(doc.style.positionX, 50);

  const changed = {
    ...doc.style,
    fontFamily: 'DengXian',
    fontSize: 28,
    bold: true,
    color: '#fde68a',
    letterSpacing: 1.5,
    positionX: 23.5,
    positionY: 42.5,
  };
  saveTranslationDraft(dir, doc.cues, changed);
  doc = readTranslationDraft(dir);
  assert.equal(doc.style.fontFamily, 'DengXian');
  assert.equal(doc.style.fontSize, 28);
  assert.equal(doc.style.bold, true);
  assert.equal(doc.style.color, '#FDE68A');
  assert.equal(doc.style.letterSpacing, 1.5);
  assert.equal(doc.style.positionX, 23.5);
  assert.equal(doc.style.positionY, 42.5);

  saveTranslationDraft(dir, doc.cues);
  assert.deepEqual(readTranslationDraft(dir).style, doc.style);

  // Existing tasks created before schema v2 have no style field at all.
  const file = path.join(dir, 'work', 'translation.json');
  const legacy = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete legacy.style;
  legacy.schemaVersion = 1;
  fs.writeFileSync(file, JSON.stringify(legacy), 'utf8');
  const migrated = readTranslationDraft(dir);
  assert.equal(migrated.schemaVersion, 3);
  assert.equal(migrated.style.fontFamily, 'Microsoft YaHei');
  assert.equal(migrated.style.fontSize, 20);
  assert.equal(migrated.style.positionX, 50);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('legacy cues hydrate per-cue positions, and position/layer survive a cue-only save', () => {
  const dir = tempJob();
  try {
    createTranslationDraft(dir, {
      jobId: 'job-placement',
      targetLang: 'zh',
      style: {
        showSourceSubtitle: true,
        positionX: 37,
        positionY: 41,
        sourceStyle: { positionX: 33, positionY: 21 },
      },
      cues: [{ id: 'c1', startMs: 0, endMs: 1000, sourceText: 'Hi', targetText: '嗨' }],
    });
    let doc = readTranslationDraft(dir);
    assert.deepEqual(doc.cues[0].position, { x: 37, y: 41, sourceX: 33, sourceY: 21 });
    assert.equal(doc.cues[0].layer, 0);
    saveTranslationDraft(dir, [{
      ...doc.cues[0],
      position: { x: 55.5, y: 12.3, sourceX: 44.4, sourceY: 9.9 },
      layer: 2,
    }]);
    doc = readTranslationDraft(dir);
    assert.deepEqual(doc.cues[0].position, { x: 55.5, y: 12.3, sourceX: 44.4, sourceY: 9.9 });
    assert.equal(doc.cues[0].layer, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('schema v2 drafts spread overlapping cues across three tracks once, then layer overrides persist', () => {
  const dir = tempJob();
  try {
    createTranslationDraft(dir, {
      jobId: 'job-tracks',
      targetLang: 'zh',
      cues: [
        { id: 'a', startMs: 0, endMs: 2000, layer: 0, sourceText: 'A', targetText: '甲' },
        { id: 'b', startMs: 500, endMs: 1500, layer: 0, sourceText: 'B', targetText: '乙' },
        { id: 'c', startMs: 1000, endMs: 3000, layer: 0, sourceText: 'C', targetText: '丙' },
        { id: 'd', startMs: 4000, endMs: 5000, layer: 0, sourceText: 'D', targetText: '丁' },
      ],
    });
    const file = path.join(dir, 'work', 'translation.json');
    const legacy = JSON.parse(fs.readFileSync(file, 'utf8'));
    legacy.schemaVersion = 2;
    legacy.cues.forEach((cue) => { cue.layer = 0; });
    fs.writeFileSync(file, JSON.stringify(legacy, null, 2), 'utf8');
    let doc = readTranslationDraft(dir);
    assert.equal(doc.schemaVersion, 3);
    assert.deepEqual(doc.cues.map((cue) => cue.layer), [0, 1, 2, 0]);

    saveTranslationDraft(dir, doc.cues.map((cue) => (
      cue.id === 'a' ? { ...cue, layer: 2 } : cue
    )));
    doc = readTranslationDraft(dir);
    assert.equal(doc.schemaVersion, 3);
    assert.deepEqual(doc.cues.map((cue) => cue.layer), [2, 1, 2, 0]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
