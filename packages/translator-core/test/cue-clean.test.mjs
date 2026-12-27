import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeShortCues, trimOverlappingCues } from '../src/cue-clean.mjs';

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

test('merges a short Chinese cue with the following phrase across a brief pause', () => {
  const result = mergeShortCues([
    { index: 1, text: '所幸', startMs: 247900, endMs: 248278 },
    { index: 2, text: '过程足够美好', startMs: 249070, endMs: 250470 },
  ], { sourceLang: 'zh' });
  assert.equal(result.cues.length, 1);
  assert.equal(result.cues[0].text, '所幸过程足够美好');
  assert.equal(result.cues[0].startMs, 247900);
  assert.equal(result.cues[0].endMs, 250470);
  assert.equal(result.cues[0].index, 1);
  assert.equal(result.summary.mergedGroups, 1);
  assert.equal(result.summary.inputCues, 2);
  assert.equal(result.summary.outputCues, 1);
  assert.equal(result.changes[0].texts[0], '所幸');
});

test('merges several real short-cue pairs without chaining long runs', () => {
  const result = mergeShortCues([
    { index: 1, text: '那你亲我一下', startMs: 39510, endMs: 40180 },
    { index: 2, text: '当做我的青春损失费', startMs: 40180, endMs: 41760 },
    { index: 3, text: '我很认真的', startMs: 47250, endMs: 47950 },
    { index: 4, text: '我很认真啊', startMs: 48630, endMs: 49330 },
    { index: 5, text: '我们才刚到这', startMs: 52210, endMs: 53120 },
  ], { sourceLang: 'zh' });
  assert.deepEqual(result.cues.map((cue) => cue.text), [
    '那你亲我一下当做我的青春损失费',
    '我很认真的我很认真啊',
    '我们才刚到这',
  ]);
  assert.equal(result.summary.mergedGroups, 2);
  assert.equal(result.summary.outputCues, 3);
});

test('does not merge when the gap is too long, the combined cue is too long, or the text is too long', () => {
  const longGap = mergeShortCues([
    { index: 1, text: '你好', startMs: 0, endMs: 500 },
    { index: 2, text: '再见', startMs: 3000, endMs: 4000 },
  ], { sourceLang: 'zh' });
  assert.equal(longGap.cues.length, 2);

  const longCombined = mergeShortCues([
    { index: 1, text: '我们分手', startMs: 98390, endMs: 98824 },
    { index: 2, text: '你包里装了什么', startMs: 98824, endMs: 102160 },
  ], { sourceLang: 'zh' });
  assert.equal(longCombined.cues.length, 2);

  const longText = mergeShortCues([
    { index: 1, text: '短', startMs: 0, endMs: 500 },
    { index: 2, text: '这是一段非常非常长的后续文字用来超过字符上限', startMs: 500, endMs: 2000 },
  ], { sourceLang: 'zh', maxChars: 10 });
  assert.equal(longText.cues.length, 2);
  assert.equal(longText.summary.mergedGroups, 0);
});

test('joins English merged text with a space', () => {
  const result = mergeShortCues([
    { index: 1, text: 'Okay', startMs: 0, endMs: 500 },
    { index: 2, text: "let's go", startMs: 600, endMs: 1800 },
  ], { sourceLang: 'en' });
  assert.equal(result.cues[0].text, "Okay let's go");
});
