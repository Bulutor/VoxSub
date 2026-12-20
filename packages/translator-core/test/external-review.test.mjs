import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  applyExternalReview,
  describeExternalReview,
  externalReviewPaths,
  inspectExternalReview,
  prepareExternalReview,
  readExternalReviewState,
  saveTaskGlossary,
  EXTERNAL_REVIEW_PROMPT,
  EXTERNAL_REVIEW_PROMPT_TAIL,
} from '../src/external-review.mjs';
import {
  createTranslationDraft,
  readTranslationDraft,
  saveTranslationDraft,
  sortedCuesForExport,
} from '../src/translation-store.mjs';
import { serializeSrt } from '../src/srt.mjs';

const baseCues = [
  { id: 'c1', startMs: 1000, endMs: 2000, sourceText: 'สวัสดี', targetText: '你好', flags: [] },
  { id: 'c2', startMs: 2000, endMs: 3500, sourceText: 'ขอบคุณ', targetText: '谢谢', flags: [] },
  { id: 'c3', startMs: 500, endMs: 900, sourceText: 'line one\nline two', targetText: '第一行\n第二行', flags: [] },
];

function makeJob(cues = baseCues) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-review-'));
  createTranslationDraft(dir, {
    jobId: 'job-review',
    input: 'D:\\video.mp4',
    sourceLang: 'th',
    targetLang: 'zh',
    durationMs: 4000,
    cues,
  });
  return dir;
}

function code(expected) {
  return (err) => {
    assert.equal(err.code, expected, err.message);
    return true;
  };
}

function thrown(fn) {
  try {
    fn();
  } catch (err) {
    return err;
  }
  assert.fail('expected the call to throw');
}

test('prepare writes a bilingual SRT candidate and a review TXT without touching export', () => {
  const dir = makeJob();
  const now = new Date('2026-12-20T10:00:00.000Z');
  const state = prepareExternalReview(dir, { now });
  const paths = externalReviewPaths(dir);
  assert.equal(state.count, 3);
  assert.equal(state.generatedAt, now.toISOString());
  assert.equal(state.lastApplied, null);
  assert.match(state.fingerprint, /^[0-9a-f]{64}$/);
  assert.equal(readExternalReviewState(dir).fingerprint, state.fingerprint);
  assert.equal(fs.existsSync(path.join(dir, 'export')), false);

  const doc = readTranslationDraft(dir);
  const expectedSrt = serializeSrt(sortedCuesForExport(doc.cues), { bilingual: true });
  const srt = fs.readFileSync(paths.srt, 'utf8');
  const txt = fs.readFileSync(paths.txt, 'utf8');
  assert.equal(srt, expectedSrt);
  assert.ok(txt.includes(srt.trimEnd()));
  assert.ok(txt.includes('只能改译文'));
  assert.ok(txt.includes('字幕条数'));
  assert.ok(txt.includes('生成可下载的srt文件'));
  assert.ok(txt.includes('\n\n生成可下载的srt文件。\n\n========== 双语 SRT 原稿开始'));
  assert.ok(txt.includes(state.fingerprint.slice(0, 16)));
  assert.ok(txt.includes('任务编号：job-review'));
  assert.ok(txt.indexOf('line one\nline two\n第一行\n第二行') > 0);
  assert.ok(txt.indexOf('00:00:00,500 --> 00:00:00,900') < txt.indexOf('00:00:01,000 --> 00:00:02,000'));

  const status = describeExternalReview(dir, doc.cues);
  assert.equal(status.exists, true);
  assert.equal(status.stale, false);
  assert.equal(status.count, 3);
  assert.equal(status.prompt, EXTERNAL_REVIEW_PROMPT);
  assert.equal(status.files.srt, paths.srt);
  assert.equal(EXTERNAL_REVIEW_PROMPT, [
    '请检查我上传的 VoxSub AI chat 检查稿（双语字幕）。',
    '只允许修改译文；原文、时间码、字幕条数和先后顺序全部锁定，不能增删、合并、拆分或移动字幕。',
    '请直接输出修改后的完整双语 SRT，生成可下载的srt文件，不要解释、不要前言，也不要用 Markdown 代码块包裹。没有需要修改的条目就原样输出。',
  ].join('\n'));
  assert.equal(EXTERNAL_REVIEW_PROMPT_TAIL, '生成可下载的srt文件');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('task glossary is attached to the prompt and TXT and is kept in the correction prompt', () => {
  const dir = makeJob();
  fs.writeFileSync(path.join(dir, 'work', 'prepared.json'), JSON.stringify({
    jobId: 'job-review',
    glossary: [{ source: 'สวัสดี', target: '您好' }, { source: 'missing', target: '' }],
  }), 'utf8');
  prepareExternalReview(dir);
  const paths = externalReviewPaths(dir);
  const status = describeExternalReview(dir, readTranslationDraft(dir).cues);
  assert.ok(status.prompt.includes('สวัสดี => 您好'));
  assert.ok(status.prompt.endsWith('没有需要修改的条目就原样输出。'));
  assert.ok(status.prompt.includes('生成可下载的srt文件'));
  assert.deepEqual(status.glossary, [{ source: 'สวัสดี', target: '您好' }]);
  const txt = fs.readFileSync(paths.txt, 'utf8');
  assert.ok(txt.includes('【术语表（必须遵守）'));
  assert.ok(txt.includes('- สวัสดี => 您好'));
  assert.equal(txt.includes('missing =>'), false);
  assert.ok(txt.includes('\n生成可下载的srt文件。\n\n========== 双语 SRT 原稿开始'));
  assert.ok(txt.indexOf('- สวัสดี => 您好') < txt.indexOf('生成可下载的srt文件。'));

  const candidate = fs.readFileSync(paths.srt, 'utf8');
  const err = thrown(() => inspectExternalReview(dir, candidate.replace('你好', '')));
  assert.equal(err.code, 'REVIEW_INVALID');
  assert.ok(err.details.prompt.includes('- สวัสดี => 您好'));
  assert.ok(err.details.prompt.endsWith(EXTERNAL_REVIEW_PROMPT_TAIL));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('editing the task glossary saves it, updates prompts and marks the old review stale', () => {
  const dir = makeJob();
  fs.writeFileSync(path.join(dir, 'work', 'prepared.json'), JSON.stringify({
    jobId: 'job-review',
    glossary: [{ source: 'สวัสดี', target: '您好' }],
    keepMe: 'yes',
  }), 'utf8');
  prepareExternalReview(dir);
  const doc = readTranslationDraft(dir);
  assert.equal(describeExternalReview(dir, doc.cues).stale, false);

  const saved = saveTaskGlossary(dir, [
    { source: 'สวัสดี', target: '您好' },
    { source: '  The Masked Singer  ', target: ' 蒙面歌王 ' },
    { source: '', target: 'ignored' },
  ]);
  assert.deepEqual(saved, [
    { source: 'สวัสดี', target: '您好' },
    { source: 'The Masked Singer', target: '蒙面歌王' },
  ]);
  const prepared = JSON.parse(fs.readFileSync(path.join(dir, 'work', 'prepared.json'), 'utf8'));
  assert.equal(prepared.keepMe, 'yes');
  assert.deepEqual(prepared.glossary, saved);

  const stale = describeExternalReview(dir, doc.cues);
  assert.equal(stale.stale, true);
  assert.deepEqual(stale.glossary, saved);
  assert.ok(stale.prompt.includes('- The Masked Singer => 蒙面歌王'));
  assert.ok(stale.prompt.endsWith('没有需要修改的条目就原样输出。'));
  const txtBefore = fs.readFileSync(externalReviewPaths(dir).txt, 'utf8');
  assert.equal(txtBefore.includes('The Masked Singer'), false);
  const candidate = fs.readFileSync(externalReviewPaths(dir).srt, 'utf8');
  assert.throws(() => inspectExternalReview(dir, candidate), code('REVIEW_STALE'));

  prepareExternalReview(dir);
  const fresh = describeExternalReview(dir, doc.cues);
  assert.equal(fresh.stale, false);
  const txtAfter = fs.readFileSync(externalReviewPaths(dir).txt, 'utf8');
  assert.ok(txtAfter.includes('- The Masked Singer => 蒙面歌王'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a copied-back review TXT with prose around the cues parses as unchanged', () => {
  const dir = makeJob();
  prepareExternalReview(dir);
  const txt = fs.readFileSync(externalReviewPaths(dir).txt, 'utf8');
  const inspection = inspectExternalReview(dir, txt);
  assert.equal(inspection.changedCount, 0);
  assert.equal(inspection.unchangedCount, 3);
  assert.deepEqual(inspection.changes, []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('accepts translation-only edits in fenced output and applies only selected cues', () => {
  const dir = makeJob();
  prepareExternalReview(dir);
  const paths = externalReviewPaths(dir);
  const candidate = fs.readFileSync(paths.srt, 'utf8');
  const revised = candidate.replace('你好', '您好').replace('谢谢', '感谢');
  const fenced = `下面是修改后的双语字幕：\n\n\`\`\`srt\n${revised}\n\`\`\`\n\n请查收。`;

  const inspection = inspectExternalReview(dir, fenced);
  assert.equal(inspection.total, 3);
  assert.equal(inspection.changedCount, 2);
  assert.equal(inspection.unchangedCount, 1);
  assert.deepEqual(inspection.changes.map((item) => [item.id, item.number, item.before, item.proposed]), [
    ['c1', 2, '你好', '您好'],
    ['c2', 3, '谢谢', '感谢'],
  ]);
  const untouched = readTranslationDraft(dir);
  assert.equal(untouched.cues.find((cue) => cue.id === 'c1').targetText, '你好');

  const result = applyExternalReview(dir, fenced, ['c1']);
  assert.equal(result.appliedCount, 1);
  const saved = readTranslationDraft(dir);
  const c1 = saved.cues.find((cue) => cue.id === 'c1');
  const c2 = saved.cues.find((cue) => cue.id === 'c2');
  assert.equal(c1.targetText, '您好');
  assert.equal(c1.edited, true);
  assert.equal(c1.sourceText, 'สวัสดี');
  assert.equal(c1.startMs, 1000);
  assert.equal(c1.endMs, 2000);
  assert.equal(c2.targetText, '谢谢');
  assert.equal(c2.edited, false);
  assert.equal(saved.summary.edited, 1);

  // The imported SRT is not copied to the final output. Rendering from cues
  // produces the corrected bilingual text that exportJob will use.
  const rendered = serializeSrt(sortedCuesForExport(saved.cues), { bilingual: true });
  assert.match(rendered, /สวัสดี\n您好/);
  assert.match(rendered, /ขอบคุณ\n谢谢/);
  assert.ok(fs.readFileSync(paths.srt, 'utf8').includes('你好'));

  assert.equal(result.review.stale, true);
  assert.equal(result.review.lastApplied.count, 1);
  assert.equal(describeExternalReview(dir, saved.cues).lastApplied.totalChanges, 2);
  assert.throws(() => inspectExternalReview(dir, fenced), code('REVIEW_STALE'));
  assert.throws(() => applyExternalReview(dir, fenced, ['c1', 'c2']), code('REVIEW_STALE'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('locked fields: each changed timecode, source, count or emptied translation is reported', () => {
  const dir = makeJob();
  prepareExternalReview(dir);
  const candidate = fs.readFileSync(externalReviewPaths(dir).srt, 'utf8');
  const before = readTranslationDraft(dir).cues;

  const timeChanged = candidate.replace(
    '00:00:01,000 --> 00:00:02,000',
    '00:00:01,000 --> 00:00:01,900',
  );
  const timeError = thrown(() => inspectExternalReview(dir, timeChanged));
  assert.equal(timeError.code, 'REVIEW_INVALID');
  assert.deepEqual(timeError.details.errors.map((item) => item.code), ['REVIEW_TIME']);
  assert.equal(timeError.details.errors[0].index, 2);
  assert.match(timeError.details.errors[0].message, /检查稿为 00:00:01,000 --> 00:00:02,000/);
  assert.match(timeError.details.errors[0].message, /修订稿为 00:00:01,000 --> 00:00:01,900/);

  const sourceChanged = candidate.replace('ขอบคุณ\n谢谢', 'ขอบคุณมาก\n谢谢');
  const sourceError = thrown(() => inspectExternalReview(dir, sourceChanged));
  assert.equal(sourceError.code, 'REVIEW_INVALID');
  assert.deepEqual(sourceError.details.errors.map((item) => item.code), ['REVIEW_SOURCE']);
  assert.equal(sourceError.details.errors[0].index, 3);

  const blocks = candidate.trimEnd().split('\n\n');
  const oneFewer = `${blocks.slice(0, -1).join('\n\n')}\n`;
  const countError = thrown(() => inspectExternalReview(dir, oneFewer));
  assert.equal(countError.code, 'REVIEW_INVALID');
  assert.deepEqual(countError.details.errors.map((item) => item.code), ['REVIEW_COUNT', 'REVIEW_MISSING']);
  assert.equal(countError.details.errors[0].expected, 3);
  assert.equal(countError.details.errors[0].actual, 2);
  assert.equal(countError.details.errors[1].index, 3);
  assert.match(countError.details.errors[1].message, /缺少检查稿第 3 条字幕/);

  const emptied = candidate.replace('你好', '');
  const emptyTargetError = thrown(() => inspectExternalReview(dir, emptied));
  assert.equal(emptyTargetError.code, 'REVIEW_INVALID');
  assert.deepEqual(emptyTargetError.details.errors.map((item) => item.code), ['REVIEW_TARGET_EMPTY']);
  assert.equal(emptyTargetError.details.errors[0].index, 2);

  const proseError = thrown(() => inspectExternalReview(dir, 'just some prose'));
  assert.equal(proseError.code, 'REVIEW_INVALID');
  assert.deepEqual(proseError.details.errors.map((item) => item.code), ['REVIEW_PARSE', 'REVIEW_COUNT']);

  const emptyError = thrown(() => inspectExternalReview(dir, '   '));
  assert.equal(emptyError.code, 'REVIEW_INVALID');
  assert.deepEqual(emptyError.details.errors.map((item) => item.code), ['REVIEW_EMPTY_TEXT']);
  assert.equal(emptyError.details.errorCount, 1);

  assert.deepEqual(readTranslationDraft(dir).cues, before);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('inspect reports every error across the whole revision and builds one complete correction prompt', () => {
  const dir = makeJob();
  prepareExternalReview(dir);
  const candidate = fs.readFileSync(externalReviewPaths(dir).srt, 'utf8');
  const before = readTranslationDraft(dir).cues;
  const wrong = candidate
    .replace('00:00:00,500 --> 00:00:00,900', '00:00:00,500 --> 00:00:00,800')
    .replace('你好', '')
    .replace('ขอบคุณ\n谢谢', 'ขอบคุณมาก\n谢谢');

  const err = thrown(() => inspectExternalReview(dir, wrong));
  assert.equal(err.code, 'REVIEW_INVALID');
  assert.equal(err.details.errorCount, 3);
  assert.deepEqual(err.details.errors.map((item) => item.code), [
    'REVIEW_TIME',
    'REVIEW_TARGET_EMPTY',
    'REVIEW_SOURCE',
  ]);
  assert.deepEqual(err.details.errors.map((item) => item.index), [1, 2, 3]);
  const prompt = err.details.prompt;
  assert.ok(prompt.includes('【修订稿的全部错误（共 3 项）】'));
  for (const issue of err.details.errors) assert.ok(prompt.includes(issue.message));
  assert.ok(prompt.includes('00:00:00,500 --> 00:00:00,900'));
  assert.ok(prompt.includes('ขอบคุณ\n谢谢'));
  assert.ok(prompt.endsWith(EXTERNAL_REVIEW_PROMPT_TAIL));
  assert.equal(err.details.errors.some((item) => item.code === 'REVIEW_COUNT'), false);
  assert.deepEqual(readTranslationDraft(dir).cues, before);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a missing cue is not turned into a cascade of false source or time errors', () => {
  const dir = makeJob();
  prepareExternalReview(dir);
  const candidate = fs.readFileSync(externalReviewPaths(dir).srt, 'utf8');
  const blocks = candidate.trimEnd().split('\n\n');
  const withoutMiddle = `${blocks[0]}\n\n${blocks[2]}\n`;
  const err = thrown(() => inspectExternalReview(dir, withoutMiddle));
  assert.equal(err.code, 'REVIEW_INVALID');
  assert.deepEqual(err.details.errors.map((item) => item.code), ['REVIEW_COUNT', 'REVIEW_MISSING']);
  assert.equal(err.details.errors[1].index, 2);
  assert.equal(err.details.errors.some((item) => ['REVIEW_SOURCE', 'REVIEW_TIME', 'REVIEW_ORDER'].includes(item.code)), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('reordered cues are reported as an order error', () => {
  const dir = makeJob();
  prepareExternalReview(dir);
  const candidate = fs.readFileSync(externalReviewPaths(dir).srt, 'utf8');
  const blocks = candidate.trimEnd().split('\n\n');
  const reordered = `${blocks[0]}\n\n${blocks[2]}\n\n${blocks[1]}\n`;
  const err = thrown(() => inspectExternalReview(dir, reordered));
  assert.equal(err.code, 'REVIEW_INVALID');
  assert.deepEqual(err.details.errors.map((item) => item.code), ['REVIEW_ORDER']);
  assert.match(err.details.errors[0].message, /先后顺序被改动了/);
  assert.ok(err.details.prompt.includes('先后顺序被改动了'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a malformed cue block does not stop the other cues from being checked', () => {
  const dir = makeJob();
  prepareExternalReview(dir);
  const candidate = fs.readFileSync(externalReviewPaths(dir).srt, 'utf8');
  const wrong = candidate
    .replace('00:00:01,000 --> 00:00:02,000', '00:00:02,500 --> 00:00:02,000')
    .replace('ขอบคุณ\n谢谢', 'ขอบคุณมาก\n谢谢');
  const err = thrown(() => inspectExternalReview(dir, wrong));
  assert.equal(err.code, 'REVIEW_INVALID');
  const codes = err.details.errors.map((item) => item.code);
  assert.ok(codes.includes('REVIEW_PARSE'));
  assert.ok(codes.includes('REVIEW_SOURCE'));
  assert.ok(codes.includes('REVIEW_MISSING'));
  const parseIssue = err.details.errors.find((item) => item.code === 'REVIEW_PARSE');
  assert.equal(parseIssue.segment, 2);
  assert.match(parseIssue.message, /结束时间早于开始时间/);
  assert.equal(err.details.errors.find((item) => item.code === 'REVIEW_SOURCE').index, 3);
  for (const issue of err.details.errors) assert.ok(err.details.prompt.includes(issue.message));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a draft edit after preparing makes the package stale and imports are refused', () => {
  const dir = makeJob();
  assert.throws(() => inspectExternalReview(dir, '1\n00:00:00,000 --> 00:00:01,000\nx'), code('REVIEW_NOT_PREPARED'));
  prepareExternalReview(dir);
  const candidate = fs.readFileSync(externalReviewPaths(dir).srt, 'utf8');
  const doc = readTranslationDraft(dir);
  saveTranslationDraft(dir, doc.cues.map((cue) => (
    cue.id === 'c2' ? { ...cue, targetText: '多谢', edited: true } : cue
  )));
  assert.equal(describeExternalReview(dir, readTranslationDraft(dir).cues).stale, true);
  assert.throws(() => inspectExternalReview(dir, candidate), code('REVIEW_STALE'));
  assert.throws(() => applyExternalReview(dir, candidate, ['c2']), code('REVIEW_STALE'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('apply requires a selected change and accepts a newly filled empty translation', () => {
  const dir = makeJob([
    { id: 'a', startMs: 0, endMs: 1000, sourceText: 'สวัสดี', targetText: '' },
  ]);
  prepareExternalReview(dir);
  const candidate = fs.readFileSync(externalReviewPaths(dir).srt, 'utf8');
  assert.match(candidate, /\nสวัสดี\n*$/);
  const filled = candidate.replace('สวัสดี\n', 'สวัสดี\n您好\n');
  const inspection = inspectExternalReview(dir, filled);
  assert.equal(inspection.changedCount, 1);
  assert.equal(inspection.changes[0].proposed, '您好');
  assert.throws(() => applyExternalReview(dir, filled, []), code('REVIEW_NO_SELECTION'));
  const result = applyExternalReview(dir, filled, ['a']);
  assert.equal(result.doc.cues[0].targetText, '您好');
  assert.equal(result.doc.cues[0].edited, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('prepare refuses cue text with a blank line instead of writing an ambiguous SRT', () => {
  const dir = makeJob([
    { id: 'a', startMs: 0, endMs: 1000, sourceText: 'hello', targetText: '第一段\n\n第二段' },
  ]);
  assert.throws(() => prepareExternalReview(dir), (err) => {
    code('REVIEW_TEXT_UNSUPPORTED')(err);
    assert.equal(err.details.index, 1);
    return true;
  });
  assert.equal(fs.existsSync(externalReviewPaths(dir).dir), false);
  fs.rmSync(dir, { recursive: true, force: true });
});
