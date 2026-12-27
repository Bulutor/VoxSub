import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wrapText, layoutCues, countUnits } from '../src/layout.mjs';

test('wraps Chinese into at most two lines', () => {
  const text = '这是一个很长的中文字幕句子需要被拆成两行并且不能超过每行的字符限制';
  const { lines, overflow } = wrapText(text, 'zh', 16, 2);
  assert.ok(lines.length <= 2);
  assert.equal(overflow, true); // deliberately long input
  assert.ok(lines.every((line) => countUnits(line, 'zh') > 0));
});

test('wraps English into two lines', () => {
  const text = 'This is a fairly long subtitle line that should be wrapped into two readable lines';
  const { lines } = wrapText(text, 'en', 42, 2);
  assert.ok(lines.length <= 2);
  assert.ok(lines.every((line) => countUnits(line, 'en') <= 42));
});

test('Thai wrapping does not lose text', () => {
  const text = 'ฉันเห็นด้วยกับเธอนะขอบคุณมากที่พูดความรู้สึกนี้ออกมาตรงๆ';
  const { lines } = wrapText(text, 'th', 20, 2);
  assert.ok(lines.length >= 1 && lines.length <= 2);
  assert.equal(lines.join(''), text);
});

test('avoids a one-word orphan on the second line', () => {
  const text = 'ขอบคุณที่ช่วยขนสัมภาระให้ครับ';
  const { lines } = wrapText(text, 'th', 20, 2);
  assert.equal(lines.length, 2);
  assert.ok(countUnits(lines[1], 'th') > 3, lines.join(' | '));
});

test('flags a too-short cue without extending it into the pause', () => {
  const { cues, summary } = layoutCues([
    { startMs: 0, endMs: 300, targetText: '你好' },
    { startMs: 3000, endMs: 5000, targetText: '再见' },
  ], { targetLang: 'zh' });
  assert.equal(cues[0].startMs, 0);
  assert.equal(cues[0].endMs, 300);
  assert.ok(cues[0].endMs <= cues[1].startMs);
  assert.ok(cues[0].flags.some((f) => f.code === 'min_duration'));
  assert.ok(cues[0].layoutFlags.some((f) => f.code === 'min_duration'));
  assert.equal(cues[1].startMs, 3000);
  assert.equal(cues[1].endMs, 5000);
  assert.equal(summary.flags.min_duration, 1);
  assert.equal('extended' in summary, false);
});

test('flags high CPS without stretching the cue into a long pause or to the old 7s limit', () => {
  const text = '这是一段非常长的字幕文本用来测试每秒字符数是否超过限制';
  const { cues, summary } = layoutCues([
    { startMs: 0, endMs: 1000, targetText: text },
    { startMs: 3000, endMs: 4000, targetText: '好' },
  ], { targetLang: 'zh' });
  assert.ok(cues[0].flags.some((f) => f.code === 'cps_high'));
  assert.equal(cues[0].endMs, 1000);
  assert.equal(cues[0].startMs, 0);
  assert.equal(cues[1].startMs, 3000);
  assert.equal(summary.flags.cps_high, 1);
});

test('never changes the end of the last cue for readability', () => {
  const text = 'กระบวนการนี้สวยงามพอควร';
  const { cues } = layoutCues([
    { startMs: 249150, endMs: 250550, targetText: text },
  ], { targetLang: 'th' });
  assert.equal(cues[0].startMs, 249150);
  assert.equal(cues[0].endMs, 250550);
  assert.ok(cues[0].flags.some((f) => f.code === 'cps_high'));
});
